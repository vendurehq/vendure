import { LS_KEY_SELECTED_CHANNEL_TOKEN, LS_KEY_SESSION_TOKEN } from '@/vdb/constants.js';
import { forgetRememberedNavEntries } from '@/vdb/framework/nav-menu/remembered-nav-menu.js';
import { forgetRememberedTerms } from '@/vdb/framework/page/remembered-search-terms.js';
import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { graphql, ResultOf } from '@/vdb/graphql/graphql.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { chooseLoginScope, getSavedScopes, getScopeCoverage, writeStoredScope } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

/**
 * @description
 * Provides information about the current user & their authentication & authorization
 * status.
 *
 * @docsCategory hooks
 * @docsPage useAuth
 * @since 3.3.0
 */
export interface AuthContext {
    /**
     * @description
     * The status of the authentication.
     */
    status: 'initial' | 'authenticated' | 'verifying' | 'unauthenticated';
    /**
     * @description
     * The error message if the authentication fails.
     */
    authenticationError?: string;
    /**
     * @description
     * Whether the user can use the Dashboard: they have an active session with access to
     * at least one scope (globally, in a Store, or for a Seller).
     */
    isAuthenticated: boolean;
    /**
     * @description
     * The function to login the user.
     */
    login: (username: string, password: string, onSuccess?: () => void) => void;
    /**
     * @description
     * The function to logout the user.
     */
    logout: (onSuccess?: () => void) => Promise<void>;
    /**
     * @description
     * The user object.
     */
    user:
        | (NonNullable<ResultOf<typeof CurrentUserQuery>['activeAdministrator']> & {
              avatar: AdministratorAvatar | null;
          })
        | undefined;
    /**
     * @description
     * The permissions the user holds globally, per Store and per Seller, as the server checks
     * them.
     *
     * @since 4.0.0
     */
    scopes: NonNullable<ResultOf<typeof CurrentUserQuery>['me']>['scopes'] | undefined;
    /**
     * @description
     * The function to refresh the current user.
     */
    refreshCurrentUser: () => void;
}

export interface AdministratorAvatar {
    preview: string;
    mimeType: string;
    width: number;
    height: number;
}

/** The query of the signed-in administrator. Removing or invalidating it also covers the avatar. */
export const CURRENT_USER_QUERY_KEY = ['currentUser'] as const;
export const CURRENT_ADMINISTRATOR_AVATAR_QUERY_KEY = [...CURRENT_USER_QUERY_KEY, 'avatar'] as const;

const LoginMutation = graphql(`
    mutation Login($username: String!, $password: String!) {
        login(username: $username, password: $password) {
            __typename
            ... on CurrentUser {
                id
                identifier
            }
            ... on ErrorResult {
                message
                errorCode
            }
        }
    }
`);

const LogOutMutation = graphql(`
    mutation LogOut {
        logout {
            success
        }
    }
`);

const CurrentUserQuery = graphql(`
    query CurrentUserInformation {
        me {
            id
            identifier
            scopes {
                global
                stores {
                    storeId
                    permissions
                }
                sellers {
                    sellerId
                    permissions
                }
            }
        }
        activeAdministrator {
            id
            firstName
            lastName
            emailAddress
            user {
                id
                identifier
                roleAssignments {
                    scope {
                        kind
                        storeId
                        sellerId
                    }
                    role {
                        id
                        code
                        description
                    }
                }
            }
        }
    }
`);

/**
 * An Administrator needs a role assignment with a permission, globally, in a Store or for a Seller,
 * to use the Dashboard. Without one, every scoped query is forbidden, including the server config
 * which the Dashboard waits for before it renders. See #5617. A Seller's admins have no Store,
 * so the Stores of `me` don't tell.
 */
function hasDashboardAccess(currentUser: ResultOf<typeof CurrentUserQuery> | undefined): boolean {
    const coverage = getScopeCoverage(currentUser?.me?.scopes);
    return coverage.global || coverage.storeIds.length > 0 || coverage.sellerIds.length > 0;
}

/**
 * Stores the answer of a signed-out session after the current user was evicted from the cache. The
 * current user query is still mounted. Without an answer it would fetch again by itself, and while
 * that request runs it would keep the previous administrator as placeholder data.
 */
function setSignedOutUser(queryClient: QueryClient) {
    queryClient.setQueryData<ResultOf<typeof CurrentUserQuery>>(CURRENT_USER_QUERY_KEY, {
        me: null,
        activeAdministrator: null,
    });
}

const CurrentAdministratorAvatarQuery = `
    query CurrentAdministratorAvatar {
        activeAdministrator {
            avatar {
                preview
                mimeType
                width
                height
            }
        }
    }
`;

export const AuthContext = React.createContext<AuthContext | null>(null);

export function AuthProvider({ children }: Readonly<{ children: React.ReactNode }>) {
    const [status, setStatus] = React.useState<AuthContext['status']>('initial');
    const [authenticationError, setAuthenticationError] = React.useState<string | undefined>();
    const [isLoginLogoutInProgress, setIsLoginLogoutInProgress] = React.useState(false);
    const { settings, resetServerSettings } = useUserSettings();
    const queryClient = useQueryClient();
    const { t } = useLingui();
    const noStoreAccessError = t`You do not have access to any Store`;

    // Query for current user
    const {
        data: currentUserData,
        isLoading,
        error: currentUserError,
        refetch: refetchCurrentUser,
    } = useQuery({
        queryKey: CURRENT_USER_QUERY_KEY,
        // Without the scope headers: a saved scope which the administrator no longer covers would
        // have the server refuse the request.
        queryFn: () => {
            return api.query(CurrentUserQuery, undefined, WITHOUT_SCOPE_HEADERS);
        },
        // login() and logout() wait for this query, so it must answer after one attempt
        retry: false,
        // Auth state is invalidated explicitly on login/logout, so don't let
        // background refetches re-verify on every focus / re-mount.
        staleTime: Infinity,
    });

    // Determine isAuthenticated from currentUserData
    const isAuthenticated = hasDashboardAccess(currentUserData);
    const { data: avatarData } = useQuery<{
        activeAdministrator: { avatar: AdministratorAvatar | null } | null;
    }>({
        queryKey: CURRENT_ADMINISTRATOR_AVATAR_QUERY_KEY,
        queryFn: () => api.query(CurrentAdministratorAvatarQuery),
        enabled: isAuthenticated,
        staleTime: Infinity,
    });

    // A session without access to any Store cannot be used, so end it. This also
    // removes the cached user, so that `user` is not set while `isAuthenticated` is false.
    const endSessionWithoutStoreAccess = React.useCallback(async () => {
        setIsLoginLogoutInProgress(true);
        // The saved scope is no longer covered, and the server would refuse the logout with it
        writeStoredScope(undefined);
        try {
            await api.mutate(LogOutMutation)({});
        } catch {
            // The session has no access anyway, so the local state is cleared regardless
        }
        localStorage.removeItem(LS_KEY_SESSION_TOKEN);
        queryClient.removeQueries({ queryKey: CURRENT_USER_QUERY_KEY });
        setSignedOutUser(queryClient);
        setAuthenticationError(noStoreAccessError);
        setStatus('unauthenticated');
        setIsLoginLogoutInProgress(false);
    }, [queryClient, noStoreAccessError]);

    // Auth actions
    const login = React.useCallback(
        (username: string, password: string, onLoginSuccess?: () => void) => {
            setIsLoginLogoutInProgress(true);
            setStatus('verifying');
            api.mutate(LoginMutation)({ username, password })
                .then(async data => {
                    if (data.login.__typename === 'CurrentUser') {
                        setAuthenticationError(undefined);
                        const { data: refetchedData, error: refetchError } = await refetchCurrentUser();
                        if (!refetchError && !hasDashboardAccess(refetchedData)) {
                            await endSessionWithoutStoreAccess();
                            return;
                        }
                        // Write the scope to localStorage before the queries are invalidated, so
                        // that they are sent with its headers. An admin whose assignments are only in
                        // Stores or for Sellers is refused without a Store or Seller header. The
                        // ScopeProvider then adopts it, and saves it in the user settings.
                        writeStoredScope(
                            chooseLoginScope(refetchedData?.me?.scopes, getSavedScopes(settings)),
                        );
                        // Queries enabled by the refetched user may still be running with the
                        // previous session's scope headers. invalidateQueries() would wait for them
                        // instead of refetching, so cancel them first. See #5623
                        await queryClient.cancelQueries();
                        // Invalidate all queries to ensure fresh data after login
                        await queryClient.invalidateQueries();
                        // The refetch above can fail, so check the access again with the reloaded
                        // user. Without access, the Dashboard would wait for the server config forever.
                        const currentUserState =
                            queryClient.getQueryState<ResultOf<typeof CurrentUserQuery>>(
                                CURRENT_USER_QUERY_KEY,
                            );
                        if (
                            currentUserState?.status === 'success' &&
                            !hasDashboardAccess(currentUserState.data)
                        ) {
                            await endSessionWithoutStoreAccess();
                            return;
                        }
                        if (!hasDashboardAccess(currentUserState?.data)) {
                            setAuthenticationError(currentUserState?.error?.message);
                            setStatus('unauthenticated');
                            setIsLoginLogoutInProgress(false);
                            return;
                        }
                        setStatus('authenticated');
                        setIsLoginLogoutInProgress(false);
                        onLoginSuccess?.();
                    } else {
                        setAuthenticationError(data?.login.message);
                        setStatus('unauthenticated');
                        setIsLoginLogoutInProgress(false);
                    }
                })
                .catch(error => {
                    setAuthenticationError(error.message);
                    setStatus('unauthenticated');
                    setIsLoginLogoutInProgress(false);
                });
        },
        [refetchCurrentUser, queryClient, settings, endSessionWithoutStoreAccess],
    );

    const logout = React.useCallback(
        async (onLogoutSuccess?: () => void) => {
            // Clear any stale error from a previous logout attempt. Matches the
            // login() pattern (line 149 below clears it on the success path)
            // and ensures UI doesn't keep rendering a previous failure's
            // message during a retry.
            setAuthenticationError(undefined);
            setIsLoginLogoutInProgress(true);
            setStatus('verifying');
            // Try block scoped to the mutation call only. Exceptions thrown
            // by the success-branch side-effects below (queryClient.clear,
            // localStorage.removeItem, onLogoutSuccess) propagate naturally
            // rather than being misclassified as transport failures.
            let data;
            try {
                data = await api.mutate(LogOutMutation)({});
            } catch (error) {
                // Network/server failure. Transport failure doesn't tell us
                // whether the server applied the logout, so refetch the
                // current user to determine actual state rather than trusting
                // the cached isAuthenticated snapshot (staleTime: Infinity
                // means react-query won't auto-refetch this query).
                setAuthenticationError(error instanceof Error ? error.message : String(error));
                const { data: refreshedData, error: refreshedError } = await refetchCurrentUser();
                if (refreshedError || !hasDashboardAccess(refreshedData)) {
                    setStatus('unauthenticated');
                } else {
                    setStatus('authenticated');
                }
                setIsLoginLogoutInProgress(false);
                return;
            }

            if (data?.logout.success) {
                // Clear all cached queries to prevent stale data
                queryClient.clear();
                setSignedOutUser(queryClient);
                resetServerSettings();
                try {
                    // localStorage can throw (quota exceeded, Safari private
                    // mode, security errors, storage disabled). The server-side
                    // logout already succeeded — don't let storage cleanup
                    // failure block the UI state transition below.
                    localStorage.removeItem(LS_KEY_SESSION_TOKEN);
                    localStorage.removeItem(LS_KEY_SELECTED_CHANNEL_TOKEN);
                    writeStoredScope(undefined);
                } catch {
                    // intentionally swallowed — see comment above
                }
                // The next administrator must not see this one's navigation.
                forgetRememberedNavEntries();
                setStatus('unauthenticated');
                setIsLoginLogoutInProgress(false);
                onLogoutSuccess?.();
            } else {
                // Server responded but reported success=false. Restore the
                // pre-logout authenticated status so the UI is interactive again.
                setStatus(isAuthenticated ? 'authenticated' : 'unauthenticated');
                setIsLoginLogoutInProgress(false);
            }
        },
        [queryClient, isAuthenticated, refetchCurrentUser, resetServerSettings],
    );

    // The search terms of a session end with it, also when no list is open to forget them
    const administratorId = currentUserData?.activeAdministrator?.id;
    const assignments = currentUserData?.me?.scopes;
    React.useEffect(() => forgetRememberedTerms, [administratorId, assignments]);

    // Handle status transitions based on query state
    React.useEffect(() => {
        // Don't change status if we're in the middle of login/logout
        if (isLoginLogoutInProgress) {
            return;
        }

        // If query is loading and we haven't started verifying yet, set to verifying
        if (isLoading && status === 'initial') {
            setStatus('verifying');
            return;
        }

        // If query has completed (not loading) and we're in verifying state, determine final status
        if (!isLoading && status === 'verifying') {
            if (!currentUserError && currentUserData?.me?.id && !isAuthenticated) {
                // Signed in, but without access to any Store, e.g. after it was removed
                void endSessionWithoutStoreAccess();
            } else if (currentUserError || !isAuthenticated) {
                setStatus('unauthenticated');
            } else {
                setStatus('authenticated');
            }
        }
    }, [
        isLoading,
        currentUserData,
        currentUserError,
        isAuthenticated,
        status,
        isLoginLogoutInProgress,
        endSessionWithoutStoreAccess,
    ]);

    const refreshCurrentUser = () => {
        queryClient.invalidateQueries({
            queryKey: CURRENT_USER_QUERY_KEY,
        });
    };

    return (
        <AuthContext.Provider
            value={{
                isAuthenticated,
                authenticationError,
                status,
                user: currentUserData?.activeAdministrator
                    ? {
                          ...currentUserData.activeAdministrator,
                          avatar: avatarData?.activeAdministrator?.avatar ?? null,
                      }
                    : undefined,
                scopes: currentUserData?.me?.scopes,
                login,
                logout,
                refreshCurrentUser,
            }}
        >
            {children}
        </AuthContext.Provider>
    );
}

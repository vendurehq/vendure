import { Trans, useLingui } from '@lingui/react/macro';
import {
    Alert,
    AlertDescription,
    Badge,
    Button,
    Card,
    CardContent,
    CardDescription,
    CardFooter,
    CardHeader,
    CardTitle,
    StoreCodeLabel,
    CopyableText,
    DashboardRouteDefinition,
    type DashboardScope,
    LocalScopeProvider,
    PermissionGuard,
    ScopeStorePicker,
    Separator,
    Skeleton,
    useAuth,
    useLocalScope,
    useMutation,
    useQuery,
    useScope,
    useScopedApi,
    z,
} from '@vendure/dashboard';
import { AlertTriangleIcon, ArrowRightIcon, ShieldCheckIcon } from 'lucide-react';
import { useState } from 'react';

import { OAUTH_ENDPOINT_PATHS } from '../shared/endpoint-paths';
import { isLoopbackHostname } from '../shared/loopback';

import { TooltipButton } from './components/tooltip-button';
import { authorizeMcpClientMutation } from './mcp.graphql';

// Mirrors `AuthorizationRequestInfo` from the OAuth service.
interface AuthRequestInfo {
    client_id: string;
    client_id_source: 'cimd' | 'dcr';
    client_name: string;
    client_uri?: string;
    logo_uri?: string;
    redirect_uri: string;
    resource: string;
    toolset: string;
}

function hostnameOf(uri: string): string | null {
    try {
        return new URL(uri).hostname || null;
    } catch {
        return null;
    }
}

// One shell for loading, failed and real-request states, so the page doesn't jump around.
function ConsentShell({
    title,
    description,
    children,
    footer,
}: {
    title: React.ReactNode;
    description?: React.ReactNode;
    children?: React.ReactNode;
    footer?: React.ReactNode;
}) {
    return (
        <Card className="w-full max-w-lg">
            <CardHeader>
                <CardTitle>{title}</CardTitle>
                {description ? <CardDescription className="pt-2">{description}</CardDescription> : null}
            </CardHeader>
            {children ? <CardContent className="space-y-4">{children}</CardContent> : null}
            {footer}
        </Card>
    );
}

// Sits by the domain, not the name, because the display name is always chosen by the client itself.
function HostnameTrustBadge({ verified, metadataUrl }: { verified: boolean; metadataUrl?: string }) {
    return (
        <TooltipButton
            className="inline-flex h-auto p-0"
            tooltipClassName="max-w-sm space-y-1"
            tooltip={
                verified ? (
                    <>
                        <p>
                            <Trans>
                                The client's details were fetched from this address, so the hostname is
                                verified. The name above is still chosen by the client itself.
                            </Trans>
                        </p>
                        {metadataUrl ? <p className="font-mono break-all">{metadataUrl}</p> : null}
                    </>
                ) : (
                    <p>
                        <Trans>
                            This name and address are reported by the application itself and are not verified.
                        </Trans>
                    </p>
                )
            }
        >
            {verified ? (
                <Badge variant="success">
                    <ShieldCheckIcon className="h-3 w-3" />
                    <Trans>Hostname verified</Trans>
                </Badge>
            ) : (
                <Badge variant="warning">
                    <Trans>Unverified</Trans>
                </Badge>
            )}
        </TooltipButton>
    );
}

// `account`, the signed-in administrator, lets the sentence name whose access is handed over.
function scopePresentation(toolset: string, account?: { name: string; emailAddress: string }) {
    if (toolset === 'shop') {
        return {
            request: <Trans>wants to access the Shop API of your Vendure server</Trans>,
            grant: <Trans>Access to the Shop API as a customer.</Trans>,
        };
    }
    const request = <Trans>wants to access the Admin API of your Vendure server</Trans>;
    if (!account) {
        return {
            request,
            grant: <Trans>Full access to the Admin API as your administrator account.</Trans>,
        };
    }
    const { name, emailAddress } = account;
    return {
        request,
        grant: (
            <Trans>
                Full access to the Admin API as {name} ({emailAddress}).
            </Trans>
        ),
    };
}

function ConsentDetails({
    info,
    onApprove,
    onDeny,
    isPending,
    error,
}: {
    info: AuthRequestInfo;
    onApprove: () => void;
    onDeny: () => void;
    isPending: boolean;
    error: Error | null;
}) {
    const { t } = useLingui();
    const { user } = useAuth();
    // Only used to name the account in the scope sentence.
    const signedInAccount = user
        ? { name: `${user.firstName} ${user.lastName}`.trim(), emailAddress: user.emailAddress }
        : undefined;
    // The grant is bound to the Store picked on this page, or to the one the administrator works in.
    const { scope: pageScope, store, stores } = useScope();
    // An administrator of all Stores says how far the access goes: it must not cover all Stores by default
    const isPickedOnPage = useLocalScope()?.isCovered ?? false;
    const mustPickStore =
        info.toolset === 'admin' &&
        !isPickedOnPage &&
        pageScope?.kind === 'GLOBAL' &&
        (stores.isLoading || stores.totalItems > 1);

    const redirectHost = hostnameOf(info.redirect_uri);
    const isCimdClient = info.client_id_source === 'cimd';
    // A CIMD client's address is the client_id URL its metadata came from; others just report a URI.
    const clientAddress = isCimdClient ? info.client_id : info.client_uri;
    const clientDomain = clientAddress ? (hostnameOf(clientAddress) ?? clientAddress) : null;
    const scope = scopePresentation(info.toolset, signedInAccount);
    // Amber flags a redirect worth a second look: unverified, plain-http, local, or off the client's host.
    const isLoopbackRedirect = redirectHost != null && isLoopbackHostname(redirectHost);
    const clientHost = isCimdClient ? hostnameOf(info.client_id) : null;
    const redirectLeavesClientHost = clientHost != null && redirectHost !== clientHost;
    const redirectNeedsWarning =
        !isCimdClient ||
        isLoopbackRedirect ||
        redirectLeavesClientHost ||
        !info.redirect_uri.startsWith('https://');

    return (
        <ConsentShell
            title={info.client_name?.trim() || t`Unnamed application`}
            description={
                <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        {clientDomain ? <span className="break-all">{clientDomain}</span> : null}
                        <HostnameTrustBadge
                            verified={isCimdClient}
                            metadataUrl={isCimdClient ? info.client_id : undefined}
                        />
                    </div>
                    <div>{scope.request}</div>
                </div>
            }
            footer={
                <>
                    {error != null ? (
                        <CardContent className="w-full pt-0">
                            <Alert variant="destructive">
                                <AlertTriangleIcon className="h-4 w-4" />
                                <AlertDescription>
                                    <div>
                                        <Trans>The request could not be completed</Trans>
                                    </div>
                                    <div className="break-all">{error.message}</div>
                                </AlertDescription>
                            </Alert>
                        </CardContent>
                    ) : null}
                    <CardFooter className="justify-end gap-2">
                        <Button variant="outline" disabled={isPending} onClick={onDeny}>
                            <Trans>Deny</Trans>
                        </Button>
                        <Button disabled={isPending || mustPickStore} onClick={onApprove}>
                            <Trans>Approve</Trans>
                        </Button>
                    </CardFooter>
                </>
            }
        >
            {/* Only flagged amber when there is something to be wary of, so the warning keeps its meaning. */}
            <div
                className={
                    redirectNeedsWarning
                        ? 'space-y-2 rounded-md border border-warning/40 bg-warning/5 p-3'
                        : 'space-y-2 rounded-md border border-border p-3'
                }
            >
                <div className="flex items-start gap-2">
                    {redirectNeedsWarning ? (
                        <AlertTriangleIcon className="h-4 w-4 shrink-0 text-warning" />
                    ) : (
                        <ArrowRightIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                    <CopyableText value={info.redirect_uri}>
                        <code className="font-mono text-xs break-all">{info.redirect_uri}</code>
                    </CopyableText>
                </div>
                <p className="text-xs text-muted-foreground">
                    <Trans>
                        After approval, the authorization code is sent here. Only approve if you recognise
                        this destination.
                    </Trans>
                </p>
                {isLoopbackRedirect ? (
                    <p className="text-xs font-medium text-warning">
                        <Trans>
                            This destination is on the local machine. Any application running on that machine
                            could receive the authorization code.
                        </Trans>
                    </p>
                ) : null}
                {redirectLeavesClientHost ? (
                    <p className="text-xs font-medium text-warning">
                        <Trans>
                            This destination is not on the application's own host ({clientHost}). Only approve
                            if you expect the code to be sent there.
                        </Trans>
                    </p>
                ) : null}
            </div>

            <Separator />

            <div className="flex flex-wrap items-center gap-2">
                <Badge
                    // @ts-expect-error `secondary` is not a Badge variant in @vendure-io/ui v2. Not changed here, so the rendering stays the same.
                    variant="secondary"
                >
                    {info.toolset}
                </Badge>
                <span className="text-sm text-muted-foreground">{scope.grant}</span>
            </div>
            {info.toolset === 'admin' ? (
                <div className="space-y-2">
                    <ScopeStorePicker isPicked={!mustPickStore} />
                    <p className="text-sm text-muted-foreground">
                        <AccessScope store={store} mustPickStore={mustPickStore} />
                    </p>
                </div>
            ) : null}
        </ConsentShell>
    );
}

function AccessScope({ store, mustPickStore }: { store?: { code: string }; mustPickStore: boolean }) {
    if (mustPickStore) {
        return <Trans>Choose the Store the client may act on, or all Stores.</Trans>;
    }
    if (!store) {
        return <Trans>The client will act across all stores (global scope).</Trans>;
    }
    return (
        <>
            <Trans>The client will act on this store:</Trans>{' '}
            <span className="font-medium text-foreground">
                <StoreCodeLabel code={store.code} />
            </span>
        </>
    );
}

/** Runs the request in the Store picked on the page, which the server binds the grant to. */
function ConsentPage({ requestToken }: { requestToken: string }) {
    const [scope, setScope] = useState<DashboardScope>();
    return (
        <LocalScopeProvider scope={scope} onScopeChange={setScope}>
            <PermissionGuard requires={['UpdateMcpServer']}>
                <div className="flex justify-center p-8">
                    <ConsentCard requestToken={requestToken} />
                </div>
            </PermissionGuard>
        </LocalScopeProvider>
    );
}

function ConsentCard({ requestToken }: { requestToken: string }) {
    const { t } = useLingui();
    const scopedApi = useScopedApi();

    const {
        data: info,
        error,
        isLoading,
    } = useQuery({
        queryKey: ['mcp-authorization-request', requestToken],
        queryFn: async (): Promise<AuthRequestInfo> => {
            const res = await fetch(
                `/${OAUTH_ENDPOINT_PATHS.authorizationRequest}?request_token=${encodeURIComponent(requestToken)}`,
                { credentials: 'include' },
            );
            if (!res.ok) {
                throw new Error(t`Request failed (${res.status})`);
            }
            return res.json() as Promise<AuthRequestInfo>;
        },
        // Don't retry: expired/used requests will always fail
        retry: false,
        // Clear previous data to avoid showing the wrong app while loading
        placeholderData: undefined,
    });

    const authorize = useMutation({
        mutationFn: (approved: boolean) =>
            scopedApi.mutate(authorizeMcpClientMutation, { requestToken, approved }),
        onSuccess: data => {
            window.location.href = data.authorizeMcpClient.redirectUrl;
        },
    });

    if (isLoading) {
        return (
            <ConsentShell
                title={<Trans>Authorize MCP access</Trans>}
                description={<Trans>Loading authorization request…</Trans>}
            >
                <Skeleton className="h-20 w-full" />
                <Skeleton className="h-5 w-2/3" />
            </ConsentShell>
        );
    }

    if (error || !info) {
        return (
            <ConsentShell title={<Trans>Authorization request could not be loaded</Trans>}>
                <p className="text-sm">
                    <Trans>
                        The link may have expired or already been used. Start the connection again from your
                        MCP client.
                    </Trans>
                </p>
                {/* Shown as a detail, not the reason, since the response doesn't say why it failed. */}
                {error?.message ? (
                    <p className="text-xs text-muted-foreground break-all">{error.message}</p>
                ) : null}
            </ConsentShell>
        );
    }

    return (
        <ConsentDetails
            info={info}
            onApprove={() => authorize.mutate(true)}
            onDeny={() => authorize.mutate(false)}
            isPending={authorize.isPending}
            error={authorize.error}
        />
    );
}

export const mcpAuthorizeRoute: DashboardRouteDefinition = {
    path: '/mcp/authorize',
    loader: () => ({ breadcrumb: () => <Trans>Authorize MCP Client</Trans> }),
    validateSearch: search => z.object({ request_token: z.string() }).parse(search),
    component: route => {
        const { request_token: requestToken } = route.useSearch();
        return <ConsentPage requestToken={requestToken} />;
    },
};

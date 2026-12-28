import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { CURRENT_USER_QUERY_KEY } from '@/vdb/providers/auth.js';
import { type QueryClient, queryOptions, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { forgetRememberedTerms } from './remembered-search-terms.js';

const sessionCheckDocument = graphql(`
    query SessionCheck {
        me {
            id
        }
    }
`);

const sessionCheck = queryOptions({
    queryKey: ['listSessionCheck'],
    queryFn: async ({ client }) => {
        const cached = client.getQueryData<{ me: { id: string } | null }>(CURRENT_USER_QUERY_KEY);
        const { me } = await api.query(sessionCheckDocument, undefined, WITHOUT_SCOPE_HEADERS);
        // Another user can have signed in meanwhile, such as in another tab
        if (!me || me.id !== cached?.me?.id) {
            throw new Error('The session of the signed-in user has ended');
        }
        return me;
    },
    staleTime: 0,
    // The number of failed checks must outlive the lists
    gcTime: Infinity,
});

/**
 * Finds out whether the user whose rows are cached still has a session, after the server refused a
 * list. The server replies FORBIDDEN both for a missing permission and for an expired session. Calls
 * `onUnconfirmed` when there is no session, one of another user, or no answer. Refusals at the same
 * time share one check.
 */
export function checkSession(queryClient: QueryClient, onUnconfirmed: () => void) {
    queryClient.fetchQuery(sessionCheck).catch(() => {
        forgetRememberedTerms();
        onUnconfirmed();
    });
}

/**
 * `isWaiting` is true in a list that opens during a check, until the check has an answer: the list must
 * neither show nor send what it restores. A later check does not pause the list again, because its own
 * refused request can start one. `failedChecks` changes when a session could not be confirmed.
 */
export function useSessionCheck() {
    const { isFetching, errorUpdateCount } = useQuery({ ...sessionCheck, enabled: false });
    const [isWaiting, setIsWaiting] = useState(isFetching);
    if (isWaiting && !isFetching) {
        setIsWaiting(false);
    }
    return { isWaiting: isWaiting && isFetching, failedChecks: errorUpdateCount };
}

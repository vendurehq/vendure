import { WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { getScopeCoverage, getStoreListHeaders } from '@/vdb/utils/scope.js';
import { useMemo } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

/**
 * The request headers of a query of the Stores the administrator covers. A global admin sends it
 * without scope headers, as a refused scope would fail it. Any other admin sends it in the first
 * Store they cover, see `getStoreListHeaders()`.
 */
export function useStoreListHeaders(): Record<string, string> {
    const { scopes } = useAuth();
    return useMemo(
        () =>
            getStoreListHeaders(getScopeCoverage(scopes), uiConfig.api.storeHeaderKey) ??
            WITHOUT_SCOPE_HEADERS,
        [scopes],
    );
}

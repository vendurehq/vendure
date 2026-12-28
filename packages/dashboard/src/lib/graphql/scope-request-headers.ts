import { WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { type DashboardScope, getScopeHeaders } from '@/vdb/utils/scope.js';
import { uiConfig } from 'virtual:vendure-ui-config';

/**
 * The request headers of a scope: its Store, Seller and Market headers, or none of them for the
 * global scope and without a scope, also when the saved scope is a Store.
 */
export function getScopeRequestHeaders(scope: DashboardScope | undefined): Record<string, string> {
    return scope && scope.kind !== 'GLOBAL' ? getScopeHeaders(scope, uiConfig.api) : WITHOUT_SCOPE_HEADERS;
}

import { graphql } from '@/vdb/graphql/graphql.js';

import { DashboardAlertDefinition } from '../../extension-api/types/index.js';

export const runPendingSearchIndexUpdatesDocument = graphql(`
    mutation RunPendingSearchIndexUpdates {
        runPendingSearchIndexUpdates {
            success
        }
    }
`);

/**
 * @deprecated Alerts are removed in Vendure 4. The Dashboard no longer registers it, and it never shows.
 */
export const searchIndexBufferAlert: DashboardAlertDefinition<number> = {
    id: 'search-index-buffer-alert',
    check: () => 0,
    shouldShow: () => false,
    title: '',
    severity: 'info',
};

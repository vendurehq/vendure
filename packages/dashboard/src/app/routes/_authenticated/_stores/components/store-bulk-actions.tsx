import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { Trans, useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteStoreDocument } from '../stores.graphql.js';

export const DeleteStoresBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { refresh } = useScope();
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteStoreDocument}
            deletesOne={true}
            entityName={t`stores`}
            description={
                <Trans>
                    Sales Channels, Markets, price lists, roles, carts and draft orders of a deleted Store are
                    also deleted.
                </Trans>
            }
            requiredPermissions={['DeleteStore']}
            onSuccess={() => {
                // The active Store may be gone, and other pages list the Stores to pick from
                refresh();
            }}
            selection={selection}
            table={table}
        />
    );
};

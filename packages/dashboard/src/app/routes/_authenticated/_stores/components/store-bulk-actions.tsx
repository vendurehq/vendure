import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { useScope } from '@/vdb/hooks/use-scope.js';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteStoreDocument } from '../stores.graphql.js';

export const DeleteStoresBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { refresh } = useScope();
    return (
        <DeleteBulkAction
            mutationDocument={deleteStoreDocument}
            deletesOne={true}
            entityName="stores"
            requiredPermissions={['DeleteStore']}
            onSuccess={() => {
                // The scope switcher lists the Stores, and the active Store may be gone
                refresh();
            }}
            selection={selection}
            table={table}
        />
    );
};

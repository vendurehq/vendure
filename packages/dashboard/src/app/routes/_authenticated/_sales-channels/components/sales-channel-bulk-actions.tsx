import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteSalesChannelDocument } from '../sales-channels.graphql.js';

export const DeleteSalesChannelsBulkAction: BulkActionComponent<any> = ({ selection, table }) => (
    <DeleteBulkAction
        mutationDocument={deleteSalesChannelDocument}
        deletesOne={true}
        entityName="sales channels"
        requiredPermissions={['DeleteSettings', 'DeleteSalesChannel']}
        selection={selection}
        table={table}
    />
);

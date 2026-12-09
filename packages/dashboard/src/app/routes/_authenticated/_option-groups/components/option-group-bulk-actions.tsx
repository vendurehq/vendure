import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';

import { deleteOptionGroupsDocument } from '../option-groups.graphql.js';

export const DeleteOptionGroupsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    return (
        <DeleteBulkAction
            mutationDocument={deleteOptionGroupsDocument}
            entityName="option groups"
            requiredPermissions={['DeleteCatalog', 'DeleteProduct']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

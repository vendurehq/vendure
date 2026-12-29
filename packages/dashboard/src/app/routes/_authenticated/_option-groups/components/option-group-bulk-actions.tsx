import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteOptionGroupsDocument } from '../option-groups.graphql.js';

export const DeleteOptionGroupsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteOptionGroupsDocument}
            entityName={t`option groups`}
            requiredPermissions={['DeleteCatalog', 'DeleteProduct']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

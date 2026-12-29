import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteTaxCategoriesDocument } from '../tax-categories.graphql.js';

export const DeleteTaxCategoriesBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteTaxCategoriesDocument}
            entityName={t`tax categories`}
            requiredPermissions={['DeleteTaxCategory']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

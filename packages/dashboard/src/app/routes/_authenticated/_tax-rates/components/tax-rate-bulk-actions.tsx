import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteTaxRatesDocument } from '../tax-rates.graphql.js';

export const DeleteTaxRatesBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteTaxRatesDocument}
            entityName={t`Tax Rates`}
            requiredPermissions={['DeleteTaxRate']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

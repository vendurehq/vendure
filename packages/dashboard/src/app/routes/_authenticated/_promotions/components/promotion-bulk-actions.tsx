import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { DuplicateBulkAction } from '../../../../common/duplicate-bulk-action.js';
import { deletePromotionsDocument } from '../promotions.graphql.js';

export const DeletePromotionsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deletePromotionsDocument}
            entityName={t`promotions`}
            requiredPermissions={['DeletePromotion']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

export const DuplicatePromotionsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    return (
        <DuplicateBulkAction
            entityType="Promotion"
            duplicatorCode="promotion-duplicator"
            requiredPermissions={['CreatePromotion']}
            entityName="Promotion"
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

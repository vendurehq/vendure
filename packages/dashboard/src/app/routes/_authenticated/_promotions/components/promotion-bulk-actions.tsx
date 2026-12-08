import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { DuplicateBulkAction } from '../../../../common/duplicate-bulk-action.js';

import { deletePromotionsDocument } from '../promotions.graphql.js';

export const DeletePromotionsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    return (
        <DeleteBulkAction
            mutationDocument={deletePromotionsDocument}
            entityName="promotions"
            requiredPermissions={['DeletePromotion']}
            selection={selection}
            table={table}
        />
    );
};

export const DuplicatePromotionsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    return (
        <DuplicateBulkAction
            entityType="Promotion"
            duplicatorCode="promotion-duplicator"
            requiredPermissions={['CreatePromotion']}
            entityName="Promotion"
            selection={selection}
            table={table}
        />
    );
};

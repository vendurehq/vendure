import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { Trans, useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteSellersDocument } from '../sellers.graphql.js';

export const DeleteSellersBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteSellersDocument}
            entityName={t`sellers`}
            description={<Trans>Roles and role assignments of a deleted Seller are also deleted.</Trans>}
            requiredPermissions={['DeleteSeller']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

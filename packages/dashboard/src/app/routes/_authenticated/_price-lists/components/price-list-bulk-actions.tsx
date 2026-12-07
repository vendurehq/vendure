import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';

import { useLingui } from '@lingui/react/macro';
import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';

import { deletePriceListsDocument } from '../price-lists.graphql.js';

/** Deletes the selected lists. Base lists can't be deleted, so the server refuses them. */
export const DeletePriceListsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deletePriceListsDocument}
            entityName={t`price lists`}
            requiredPermissions={['DeletePriceList', 'DeleteCatalog']}
            selection={selection.filter(list => !list.isBase)}
            table={table}
        />
    );
};

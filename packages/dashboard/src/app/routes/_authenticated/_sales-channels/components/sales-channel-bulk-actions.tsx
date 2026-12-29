import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteSalesChannelDocument } from '../sales-channels.graphql.js';

export const DeleteSalesChannelsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteSalesChannelDocument}
            deletesOne={true}
            entityName={t`Sales Channels`}
            requiredPermissions={['DeleteSettings', 'DeleteSalesChannel']}
            selection={selection}
            table={table}
        />
    );
};

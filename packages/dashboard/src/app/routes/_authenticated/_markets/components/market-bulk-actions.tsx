import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { Trans, useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteMarketDocument } from '../markets.graphql.js';

export const DeleteMarketsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { refresh } = useScope();
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteMarketDocument}
            deletesOne={true}
            entityName={t`markets`}
            description={<Trans>Price lists that apply only to deleted Markets are disabled.</Trans>}
            requiredPermissions={['DeleteSettings', 'DeleteMarket']}
            // The Market picker lists the active Store's Markets
            onSuccess={refresh}
            selection={selection}
            table={table}
        />
    );
};

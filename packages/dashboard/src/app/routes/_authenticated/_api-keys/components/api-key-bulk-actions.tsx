import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { Trans, useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteApiKeysDocument } from '../api-keys.graphql.js';

export const DeleteApiKeysBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteApiKeysDocument}
            entityName={t`API keys`}
            description={<Trans>Apps that use a deleted API key lose access.</Trans>}
            requiredPermissions={['DeleteApiKey']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

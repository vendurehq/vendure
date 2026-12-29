import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { Trans, useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteCustomerGroupsDocument } from '../customer-groups.graphql.js';

export const DeleteCustomerGroupsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteCustomerGroupsDocument}
            entityName={t`customer groups`}
            description={
                <Trans>
                    The customers are kept. Price lists and promotions for a deleted group stop applying to
                    them.
                </Trans>
            }
            requiredPermissions={['DeleteCustomerGroup']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteFacetValuesDocument } from '../facets.graphql.js';

export const DeleteFacetValuesBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteFacetValuesDocument}
            entityName={t`Facet values`}
            requiredPermissions={['DeleteCatalog', 'DeleteFacet']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

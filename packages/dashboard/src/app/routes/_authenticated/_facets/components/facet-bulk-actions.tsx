import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { DuplicateBulkAction } from '../../../../common/duplicate-bulk-action.js';
import { deleteFacetsDocument } from '../facets.graphql.js';

export const DeleteFacetsBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteFacetsDocument}
            entityName={t`Facets`}
            requiredPermissions={['DeleteCatalog', 'DeleteFacet']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

export const DuplicateFacetsBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    return (
        <DuplicateBulkAction
            entityType="Facet"
            duplicatorCode="facet-duplicator"
            requiredPermissions={['UpdateCatalog', 'UpdateFacet']}
            entityName="Facet"
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

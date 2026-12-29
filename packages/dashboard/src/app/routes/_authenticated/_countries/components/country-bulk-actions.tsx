import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteCountriesDocument } from '../countries.graphql.js';

export const DeleteCountriesBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteCountriesDocument}
            entityName={t`countries`}
            requiredPermissions={['DeleteCountry']}
            invalidateQueries={['availableCountries']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};

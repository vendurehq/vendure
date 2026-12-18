import { Button } from '@/vdb/components/ui/button.js';
import { Link } from '@tanstack/react-router';

import { useLocalStoreSearch } from '../../../../common/store-search-scope.js';

/** The name of a variant in the contents of a collection. It opens the variant in the Store of the page. */
export function CollectionVariantLink({ variant }: Readonly<{ variant: { id: string; name: string } }>) {
    const storeSearch = useLocalStoreSearch();
    return (
        <Button
            render={<Link to={`../../product-variants/${variant.id}`} search={storeSearch ?? {}} />}
            variant="ghost"
        >
            {variant.name}{' '}
        </Button>
    );
}

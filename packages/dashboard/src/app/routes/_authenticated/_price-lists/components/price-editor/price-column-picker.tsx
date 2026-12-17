import { api } from '@/vdb/graphql/api.js';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { MultiSelect } from '@vendure-io/ui/components/molecules/multi-select';
import { useMemo, useState } from 'react';

import type { VariantPriceList } from '../../hooks/use-variant-price-lists.js';
import { priceListListDocument } from '../../price-lists.graphql.js';
import type { EditorStores } from '../../utils/price-editor-cells.js';
import { MAX_PRICE_COLUMNS } from '../../utils/price-editor-search.js';

/**
 * Picks the lists shown as columns. It searches the lists by name or code, 50 at a time, grouped
 * by currency. A new list is added as the last column, and at most 20 are shown. Every Store has a
 * base list of the same name, so a global reader sees the Store's code after the name.
 */
export function PriceColumnPicker({
    columns,
    listHeaders,
    listKey,
    stores,
    global,
    onChange,
}: Readonly<{
    columns: VariantPriceList[];
    listHeaders: HeadersInit;
    listKey: unknown[];
    stores: EditorStores | undefined;
    global: boolean;
    onChange: (ids: string[]) => void;
}>) {
    const { t } = useLingui();
    const label = useMemo(() => {
        const codes = new Map(stores?.items.map(store => [store.id, store.code]));
        return (list: VariantPriceList) => {
            const code = global && list.owner?.storeId ? codes.get(list.owner.storeId) : undefined;
            return code ? `${list.name} · ${code}` : list.name;
        };
    }, [stores, global]);
    const [search, setSearch] = useState('');
    const term = useDebounce(search.trim(), 300);
    const options = useQuery({
        queryKey: [...listKey, 'columnOptions', term],
        queryFn: async () =>
            (
                await api.query(
                    priceListListDocument,
                    {
                        options: {
                            filter: term
                                ? { _or: [{ name: { contains: term } }, { code: { contains: term } }] }
                                : undefined,
                            sort: { isBase: 'DESC', name: 'ASC' },
                            take: 50,
                        },
                    },
                    listHeaders,
                )
            ).priceLists.items
                // Grouped by currency: the sort keeps base lists first within each currency.
                .sort((a, b) => a.currencyCode.localeCompare(b.currencyCode)),
    });
    return (
        <MultiSelect
            items={options.data}
            itemToValue="id"
            itemToLabel={label}
            itemToString={label}
            itemToGroup="currencyCode"
            value={columns.map(list => list.id)}
            selectedItems={columns}
            onValueChange={ids => onChange(ids.map(String).slice(0, MAX_PRICE_COLUMNS))}
            onSearchChange={setSearch}
            isLoading={options.isFetching}
            placeholder={t`Add price lists`}
            aria-label={t`Price lists in the columns`}
            className="w-full md:w-96"
        />
    );
}

import { api } from '@/vdb/graphql/api.js';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { MultiSelect } from '@vendure-io/ui/components/molecules/multi-select';
import { useState } from 'react';

import type { VariantPriceList } from '../../hooks/use-variant-price-lists.js';
import { priceListListDocument } from '../../price-lists.graphql.js';
import { MAX_PRICE_COLUMNS } from '../../utils/price-editor-search.js';

/**
 * Picks the lists shown as columns. It searches the lists by name or code, 50 at a time, grouped
 * by currency. A new list is added as the last column, and at most 20 are shown.
 */
export function PriceColumnPicker({
    columns,
    listHeaders,
    listKey,
    onChange,
}: Readonly<{
    columns: VariantPriceList[];
    listHeaders: HeadersInit;
    listKey: unknown[];
    onChange: (ids: string[]) => void;
}>) {
    const { t } = useLingui();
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
            itemToLabel="name"
            itemToString="name"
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

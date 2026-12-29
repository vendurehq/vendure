import {
    type DataTableFacetedFilterProps,
    facetedFilterFinalFocus,
    useReportValueLabel,
} from '@/vdb/components/data-table/data-table-faceted-filter.js';
import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
    ComboboxList,
    useComboboxAnchor,
} from '@/vdb/components/ui/combobox.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useScopeStoreList } from '@/vdb/hooks/use-scope-lists.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import type { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useDebounce } from '@uidotdev/usehooks';
import { useMemo, useState } from 'react';

import { ALL_STORES_SEARCH } from '../store-search.js';

import { useStoreFilterScope } from './store-filter-scope.js';

const SEARCH_DEBOUNCE_MS = 250;

interface StoreOption {
    /** The id of a Store, or {@link ALL_STORES_SEARCH}. */
    value: string;
    label: string;
}

const toScope = (value: string): RoleScope =>
    value === ALL_STORES_SEARCH ? { kind: 'GLOBAL' } : { kind: 'STORE', storeId: value };

/**
 * The popup of the Store filter of a list: one Store of the administrator's Stores, which it loads
 * page by page and searches on the server. The table draws the filter's chip. The Store in which the
 * Dashboard works is no option, because the list shows it without a filter. "All Stores" is one then.
 */
export function StoreFacetedFilter<TData, TValue>({
    column,
    title,
    anchor: chipAnchor,
    open = false,
    onOpenChange,
    onValueLabelChange,
}: Readonly<DataTableFacetedFilterProps<TData, TValue>>) {
    const { t } = useLingui();
    const ownAnchor = useComboboxAnchor();
    const anchor = chipAnchor ?? ownAnchor;
    const { outerScope } = useStoreFilterScope();
    const { canUseGlobal } = useScope();
    const storeCodeLabel = useStoreCodeLabel();
    const [searchTerm, setSearchTerm] = useState('');
    const debouncedTerm = useDebounce(searchTerm, SEARCH_DEBOUNCE_MS);
    const stores = useScopeStoreList(open, debouncedTerm);

    const filterValue = column?.getFilterValue() as string[] | undefined;
    const value = filterValue?.[0];
    const scopes = useMemo(() => (value === undefined ? [] : [toScope(value)]), [value]);
    const { labelFor } = useScopeLabels(scopes);
    const valueLabel = value === undefined ? undefined : labelFor(toScope(value));
    useReportValueLabel(valueLabel, onValueLabelChange);

    const setValue = (next: string | undefined) => {
        column?.setFilterValue(next === undefined ? undefined : [next]);
        setSearchTerm('');
        onOpenChange?.(false);
    };
    const options: StoreOption[] = stores.items
        .filter(store => store.id !== outerScope?.storeId)
        .map(store => ({ value: store.id, label: storeCodeLabel(store.code) }));
    // "All Stores" is not a Store, so a search for Stores leaves it out
    if (canUseGlobal && outerScope?.kind !== 'GLOBAL' && !searchTerm) {
        options.unshift({ value: ALL_STORES_SEARCH, label: t`All Stores` });
    }

    return (
        <Combobox
            items={options}
            filter={null}
            multiple
            value={value === undefined ? [] : [{ value, label: valueLabel ?? value }]}
            onValueChange={(next: StoreOption[]) =>
                // One Store at a time: the option just picked replaces the one before, and picking
                // that one again clears the filter
                setValue(next.find(option => option.value !== value)?.value)
            }
            open={open}
            onOpenChange={next => {
                if (!next) {
                    setSearchTerm('');
                }
                onOpenChange?.(next);
            }}
            inputValue={searchTerm}
            onInputValueChange={setSearchTerm}
            itemToStringLabel={(option: StoreOption) => option.label}
            isItemEqualToValue={(a: StoreOption, b: StoreOption) => a.value === b.value}
            onLoadMore={stores.fetchNextPage}
            hasMore={stores.hasNextPage}
            isLoading={stores.isLoading || stores.isFetchingNextPage || searchTerm !== debouncedTerm}
            loadingLabel={t`Loading...`}
        >
            <ComboboxContent
                anchor={anchor}
                align="start"
                className="w-64"
                finalFocus={facetedFilterFinalFocus(anchor)}
            >
                <ComboboxInput aria-label={title} placeholder={t`Search Stores…`} showTrigger={false} />
                <ComboboxEmpty>
                    <Trans>No results found</Trans>
                </ComboboxEmpty>
                <ComboboxList>
                    {(option: StoreOption) => (
                        <ComboboxItem key={option.value} value={option}>
                            <span className="truncate">{option.label}</span>
                        </ComboboxItem>
                    )}
                </ComboboxList>
                {value !== undefined && (
                    <div className="border-t p-1">
                        <Button
                            variant="ghost"
                            size="sm"
                            className="w-full"
                            onClick={() => setValue(undefined)}
                        >
                            <Trans>Clear filters</Trans>
                        </Button>
                    </div>
                )}
            </ComboboxContent>
        </Combobox>
    );
}

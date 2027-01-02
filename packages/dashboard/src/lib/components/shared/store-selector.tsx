import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
    ComboboxList,
    ComboboxTrigger,
} from '@/vdb/components/ui/combobox.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useScopeStoreList } from '@/vdb/hooks/use-scope-lists.js';
import { ScopeStore } from '@/vdb/providers/scope-provider.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useDebounce } from '@uidotdev/usehooks';
import { ComboboxPrimitive } from '@vendure-io/ui/lib/base-ui';
import { ChevronsUpDown } from 'lucide-react';
import { type ReactNode, useMemo, useRef, useState } from 'react';

const SEARCH_DEBOUNCE_MS = 250;

/**
 * @description
 * Props for {@link StoreSelector}.
 *
 * @docsCategory components
 * @docsPage StoreSelector
 * @since 4.0.0
 */
export interface StoreSelectorProps {
    value: string | undefined;
    onChange: (storeId: string) => void;
    /**
     * Adds "All Stores" as the first option. `selected` shows it as picked, and `onSelect` is
     * called when it is picked. Leave it out to offer Stores only.
     */
    allStores?: { selected: boolean; onSelect: () => void };
    /** What the trigger names the picked Store. Defaults to "Store". */
    label?: ReactNode;
    /**
     * `button` (default) is a button for a toolbar, which has the label in it. `field` looks like
     * the other fields of a form. It shows no label of its own, so give the form field one, as
     * `FormFieldWrapper` does.
     *
     * @default 'button'
     */
    variant?: 'button' | 'field';
    /** The id of the trigger, for the label of a form field. */
    id?: string;
    'aria-invalid'?: boolean;
}

/** An option of the picker: "All Stores", which `allStores` adds, or a Store. */
type StoreSelectorItem = { kind: 'all' } | { kind: 'store'; store: ScopeStore };

const ALL_STORES_ITEM: StoreSelectorItem = { kind: 'all' };

const itemKey = (item: StoreSelectorItem) => (item.kind === 'all' ? 'all-stores' : item.store.id);

/**
 * @description
 * Picks a Store from the paged and searchable list of the Stores the administrator covers, such
 * as the Store a settings page shows in the All Stores scope. The default Store is named
 * "Default Store".
 *
 * Use it for a toolbar or a form. Three other pickers exist because they do more than pick one
 * Store from a list: `StorePickerDialog` (exported) picks several Stores with a confirm step and
 * disables the Stores where a permission is missing; `ScopeEntityCombobox` picks Stores or
 * Sellers for a role assignment, with disabled rows and notes; and the `Store` relation input of
 * a custom field uses `RelationSelector`, which shows the picked Store as a chip.
 *
 * @docsCategory components
 * @docsPage StoreSelector
 * @since 4.0.0
 */
export function StoreSelector({
    value,
    onChange,
    allStores,
    label,
    variant = 'button',
    id,
    'aria-invalid': ariaInvalid,
}: Readonly<StoreSelectorProps>) {
    const { t } = useLingui();
    const [open, setOpen] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const debouncedTerm = useDebounce(searchTerm, SEARCH_DEBOUNCE_MS);
    const storeCodeLabel = useStoreCodeLabel();
    const stores = useScopeStoreList(open, debouncedTerm);
    const scopes = useMemo(() => (value ? [{ kind: 'STORE' as const, storeId: value }] : []), [value]);
    const { labelFor } = useScopeLabels(scopes);
    const anchor = useRef<HTMLButtonElement>(null);
    const allStoresLabel = t`All Stores`;
    const labelOf = (item: StoreSelectorItem) => {
        if (item.kind === 'all') {
            return allStoresLabel;
        }
        return storeCodeLabel(item.store.code);
    };
    const storeItems = useMemo(
        () => stores.items.map((store): StoreSelectorItem => ({ kind: 'store', store })),
        [stores.items],
    );
    // "All Stores" is not a Store, so a search for Stores leaves it out
    const items = allStores && !searchTerm ? [ALL_STORES_ITEM, ...storeItems] : storeItems;
    const selected = allStores?.selected
        ? ALL_STORES_ITEM
        : (storeItems.find(item => item.kind === 'store' && item.store.id === value) ?? null);
    // Without a Store or "All Stores" picked, such as in a Seller scope, the trigger names none
    let triggerLabel: string | null = null;
    if (value) {
        triggerLabel = labelFor({ kind: 'STORE', storeId: value });
    } else if (allStores?.selected) {
        triggerLabel = allStoresLabel;
    }

    return (
        <Combobox
            items={items}
            filter={null}
            value={selected}
            onValueChange={(item: StoreSelectorItem | null) => {
                if (item) {
                    if (item.kind === 'all') {
                        allStores?.onSelect();
                    } else {
                        onChange(item.store.id);
                    }
                    setOpen(false);
                    setSearchTerm('');
                }
            }}
            open={open}
            onOpenChange={next => {
                setOpen(next);
                if (!next) {
                    setSearchTerm('');
                }
            }}
            inputValue={searchTerm}
            onInputValueChange={setSearchTerm}
            itemToStringLabel={labelOf}
            isItemEqualToValue={(a: StoreSelectorItem, b: StoreSelectorItem) => itemKey(a) === itemKey(b)}
            onLoadMore={stores.fetchNextPage}
            hasMore={stores.hasNextPage}
            isLoading={stores.isLoading || stores.isFetchingNextPage || searchTerm !== debouncedTerm}
            loadingLabel={t`Loading...`}
        >
            {variant === 'field' ? (
                <ComboboxTrigger
                    ref={anchor}
                    id={id}
                    aria-invalid={ariaInvalid}
                    className="w-full"
                    data-testid="store-picker"
                    data-placeholder={triggerLabel === null ? '' : undefined}
                >
                    <span className="truncate">{triggerLabel ?? <Trans>Choose a Store</Trans>}</span>
                </ComboboxTrigger>
            ) : (
                <ComboboxPrimitive.Trigger
                    ref={anchor}
                    id={id}
                    render={
                        <Button
                            variant="outline"
                            type="button"
                            className="gap-2"
                            data-testid="store-picker"
                        />
                    }
                >
                    <span className="text-muted-foreground">{label ?? <Trans>Store</Trans>}</span>
                    <span className="max-w-40 truncate">{triggerLabel}</span>
                    <ChevronsUpDown className="h-4 w-4" />
                </ComboboxPrimitive.Trigger>
            )}
            <ComboboxContent anchor={anchor} className={variant === 'field' ? undefined : 'w-72'}>
                <ComboboxInput
                    aria-label={t`Search Stores...`}
                    placeholder={t`Search Stores...`}
                    showTrigger={false}
                />
                <ComboboxEmpty>
                    <Trans>No results found</Trans>
                </ComboboxEmpty>
                <ComboboxList>
                    {(item: StoreSelectorItem) => (
                        <ComboboxItem key={itemKey(item)} value={item}>
                            {labelOf(item)}
                        </ComboboxItem>
                    )}
                </ComboboxList>
            </ComboboxContent>
        </Combobox>
    );
}

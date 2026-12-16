import { OwnerLabel } from '@/vdb/components/shared/owner-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
    ComboboxList,
} from '@/vdb/components/ui/combobox.js';
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/vdb/components/ui/dialog.js';
import { Field, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { NativeSelect, NativeSelectOption } from '@/vdb/components/ui/native-select.js';
import { ErrorState } from '@/vdb/components/ui/state-views.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useDebounce } from '@uidotdev/usehooks';
import { Plus } from 'lucide-react';
import { useRef, useState } from 'react';

import { usePriceOptions, type VariantPriceList } from '../../_price-lists/hooks/use-variant-price-lists.js';
import { priceListFieldRules } from '../../_price-lists/utils/price-list-input.js';
import { canPriceProduct, type PriceRow } from '../utils/variant-prices.js';

import type { VariantPriceEditor } from './use-variant-price-editor.js';

export function AddVariantPrice({ editor }: Readonly<{ editor: VariantPriceEditor }>) {
    const { t } = useLingui();
    const [open, setOpen] = useState(false);
    const added = useRef(false);
    const [search, setSearch] = useState('');
    const debounced = useDebounce(search, 200);
    const [list, setList] = useState<VariantPriceList | null>(null);
    const [quantity, setQuantity] = useState('1');
    const [type, setType] = useState<PriceRow['type']>('FIXED_PRICE');
    const options = usePriceOptions(editor.context, debounced, open);
    const lists = search === debounced ? options.lists : [];
    const min = Number(quantity);
    const duplicate = list && editor.rows.some(row => row.list.id === list.id && row.minQuantity === min);
    const valid =
        list &&
        !duplicate &&
        Number.isInteger(min) &&
        min > 0 &&
        min <= 2147483647 &&
        editor.canEdit(list, min);
    const allowPercentage =
        list && priceListFieldRules({ ownerKind: list.owner?.kind, isBase: list.isBase }).percentageEntries;

    function select(next: VariantPriceList | null) {
        setList(next);
        setType('FIXED_PRICE');
        setQuantity('1');
    }

    return (
        <Dialog
            open={open}
            onOpenChange={next => {
                if (next) {
                    added.current = false;
                    select(null);
                    setSearch('');
                }
                setOpen(next);
            }}
        >
            <DialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
                <Plus />
                <Trans>Add price</Trans>
            </DialogTrigger>
            <DialogContent
                finalFocus={() =>
                    added.current ? document.getElementById(`variant-price-${editor.rows.length - 1}`) : true
                }
            >
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Add price</Trans>
                    </DialogTitle>
                </DialogHeader>
                <Field>
                    <FieldLabel htmlFor="variant-price-list">
                        <Trans>Price list</Trans>
                    </FieldLabel>
                    <Combobox
                        items={lists}
                        value={list}
                        filter={null}
                        itemToStringLabel={(item: VariantPriceList) =>
                            `${item.name} · ${item.currencyCode} · ${item.code}`
                        }
                        isItemEqualToValue={(a, b) => a.id === b.id}
                        onValueChange={select}
                        onInputValueChange={(value, details) => {
                            if (details.reason === 'input-change' || details.reason === 'input-clear') {
                                setSearch(value);
                                select(null);
                            }
                        }}
                        isLoading={options.isFetching || search !== debounced}
                        hasMore={options.hasNextPage}
                        onLoadMore={() => void options.fetchNextPage()}
                    >
                        <ComboboxInput id="variant-price-list" placeholder={t`Search price lists...`} />
                        <ComboboxContent>
                            <ComboboxEmpty>
                                <Trans>No results found.</Trans>
                            </ComboboxEmpty>
                            <ComboboxList>
                                {(item: VariantPriceList) => {
                                    const allowed =
                                        canPriceProduct(
                                            item,
                                            editor.access.product,
                                            editor.context.stores.data,
                                        ) &&
                                        editor.canEdit(item, 1) &&
                                        (editor.canEdit(item, 2) ||
                                            !editor.rows.some(
                                                row => row.list.id === item.id && row.minQuantity === 1,
                                            ));
                                    return (
                                        <ComboboxItem key={item.id} value={item} disabled={!allowed}>
                                            <span className="min-w-0 break-words">
                                                {item.name} · {item.currencyCode}
                                                <span className="block text-xs text-foreground-secondary">
                                                    {item.owner && <OwnerLabel owner={item.owner} />} ·{' '}
                                                    {item.code}
                                                    {!allowed && (
                                                        <>
                                                            {' '}
                                                            · <Trans>Read only</Trans>
                                                        </>
                                                    )}
                                                    {!item.enabled && (
                                                        <>
                                                            {' '}
                                                            · <Trans>Disabled</Trans>
                                                        </>
                                                    )}
                                                </span>
                                            </span>
                                        </ComboboxItem>
                                    );
                                }}
                            </ComboboxList>
                        </ComboboxContent>
                    </Combobox>
                </Field>
                {options.isError && (
                    <ErrorState
                        size="sm"
                        title={t`Could not load price lists`}
                        onRetry={() => void options.refetch()}
                    />
                )}
                {list && editor.canEdit(list, 2) && (
                    <Field data-invalid={!!duplicate || undefined}>
                        <FieldLabel htmlFor="variant-price-quantity">
                            <Trans>Minimum quantity</Trans>
                        </FieldLabel>
                        <Input
                            id="variant-price-quantity"
                            type="number"
                            min={1}
                            step={1}
                            value={quantity}
                            onChange={event => setQuantity(event.target.value)}
                        />
                        {duplicate && (
                            <FieldError>
                                <Trans>This tier already exists. Choose another quantity.</Trans>
                            </FieldError>
                        )}
                    </Field>
                )}
                {allowPercentage && (
                    <Field>
                        <FieldLabel htmlFor="variant-price-type">
                            <Trans>Type</Trans>
                        </FieldLabel>
                        <NativeSelect
                            id="variant-price-type"
                            value={type}
                            onChange={event => setType(event.target.value as PriceRow['type'])}
                        >
                            <NativeSelectOption value="FIXED_PRICE">{t`Fixed price`}</NativeSelectOption>
                            <NativeSelectOption value="PERCENTAGE_DISCOUNT">{t`Percentage off`}</NativeSelectOption>
                        </NativeSelect>
                    </Field>
                )}
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                        <Trans>Cancel</Trans>
                    </Button>
                    <Button
                        type="button"
                        disabled={!valid}
                        onClick={() => {
                            if (list && valid) {
                                added.current = true;
                                editor.add(list, min, type);
                                setOpen(false);
                            }
                        }}
                    >
                        <Trans>Add price</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

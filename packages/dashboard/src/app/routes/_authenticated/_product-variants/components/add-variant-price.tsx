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
import { Field, FieldDescription, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { ErrorState } from '@/vdb/components/ui/state-views.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useDebounce } from '@uidotdev/usehooks';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { Plus } from 'lucide-react';
import { useRef, useState } from 'react';

import { EnumSelect } from '../../../../common/enum-select.js';
import type { VariantPriceEditor } from '../../../../common/prices/use-variant-price-editor.js';
import { usePriceOptions, type VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';
import {
    allowsPercentage,
    canPriceProduct,
    MAX_QUANTITY,
    type PriceRow,
} from '../../../../common/prices/variant-prices.js';
import { hasSeveralStores } from '../utils/store-rows.js';

export function AddVariantPrice({ editor }: Readonly<{ editor: VariantPriceEditor }>) {
    const { t } = useLingui();
    const { hasPermissions } = usePermissions();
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
    const duplicate = !!list && editor.hasTier(list, min);
    const valid = !!list && editor.canAdd(list, min, type);
    const allowPercentage = !!list && allowsPercentage(list);
    // A shop with one Store does not name it
    const severalStores = hasSeveralStores(editor.context.stores.data);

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
                                        (editor.canEdit(item, 2) || !editor.hasTier(item, 1));
                                    return (
                                        <ComboboxItem key={item.id} value={item} disabled={!allowed}>
                                            <span className="min-w-0 break-words">
                                                {item.name} · {item.currencyCode}
                                                <span className="block text-xs text-foreground-secondary">
                                                    {severalStores && item.owner && (
                                                        <>
                                                            <OwnerLabel owner={item.owner} />
                                                            {' · '}
                                                        </>
                                                    )}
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
                    {/* A small shop finds the first price list here: its sidebar has no Price lists yet */}
                    {hasPermissions(['CreatePriceList', 'CreateCatalog']) && (
                        <FieldDescription>
                            <Trans>
                                For a sale or a group of customers,{' '}
                                <TextLink render={<Link to="/price-lists/$id" params={{ id: 'new' }} />}>
                                    create a price list
                                </TextLink>
                                .
                            </Trans>
                        </FieldDescription>
                    )}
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
                            max={MAX_QUANTITY}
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
                        <EnumSelect
                            id="variant-price-type"
                            value={type}
                            onChange={setType}
                            options={{
                                FIXED_PRICE: t`Fixed price`,
                                PERCENTAGE_DISCOUNT: t`Percentage off`,
                            }}
                        />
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
                            if (list && editor.add(list, min, type)) {
                                added.current = true;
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

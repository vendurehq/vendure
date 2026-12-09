import { MoneyInput } from '@/vdb/components/data-input/money-input.js';
import { ProductVariantSelector } from '@/vdb/components/shared/product-variant-selector.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
import { NativeSelect, NativeSelectOption } from '@/vdb/components/ui/native-select.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useState } from 'react';

import { PriceListEntryFormValue, PriceListEntryType } from '../utils/price-list-input.js';

export interface PriceListEntryDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** The entry to edit, with its variant's name; undefined to add one. */
    entry?: PriceListEntryFormValue & { productVariantName?: string };
    currencyCode: string;
    /** False for base and global lists, which have no percentage entries. */
    allowPercentage: boolean;
    isSaving: boolean;
    onSave: (entry: PriceListEntryFormValue) => Promise<unknown>;
}

const emptyEntry: PriceListEntryFormValue = {
    productVariantId: '',
    type: 'FIXED_PRICE',
    price: 0,
    percentage: null,
    minQuantity: 1,
};

/**
 * Adds or edits one entry of a price list: the variant, a fixed price or a percentage off the
 * base price, and the minimum quantity. An entry is identified by its variant and minimum
 * quantity, so both are read-only when an entry is edited: changing either would save another
 * entry.
 */
export function PriceListEntryDialog({
    open,
    onOpenChange,
    entry,
    currencyCode,
    allowPercentage,
    isSaving,
    onSave,
}: Readonly<PriceListEntryDialogProps>) {
    const { t } = useLingui();
    const [value, setValue] = useState<PriceListEntryFormValue>(entry ?? emptyEntry);
    const [variantName, setVariantName] = useState(entry?.productVariantName ?? '');
    useEffect(() => {
        if (open) {
            setValue(entry ?? emptyEntry);
            setVariantName(entry?.productVariantName ?? '');
        }
    }, [open, entry]);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent data-testid="price-list-entry-dialog">
                <DialogHeader>
                    <DialogTitle>{entry ? <Trans>Edit price</Trans> : <Trans>Add price</Trans>}</DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-2">
                        <Label>
                            <Trans>Product variant</Trans>
                        </Label>
                        {entry ? null : (
                            <ProductVariantSelector
                                label={<Trans>Pick a variant</Trans>}
                                searchPlaceholder={t`Search variants...`}
                                onProductVariantSelect={variant => {
                                    setValue(v => ({ ...v, productVariantId: variant.productVariantId }));
                                    setVariantName(`${variant.productVariantName} (${variant.sku})`);
                                }}
                            />
                        )}
                        <span className="text-sm" data-testid="price-list-entry-variant">
                            {variantName || <Trans>None picked</Trans>}
                        </span>
                    </div>
                    <div className="flex flex-col gap-2">
                        <Label htmlFor="price-list-entry-type">
                            <Trans>Type</Trans>
                        </Label>
                        <NativeSelect
                            id="price-list-entry-type"
                            value={value.type}
                            disabled={!allowPercentage && value.type === 'FIXED_PRICE'}
                            onChange={event =>
                                setValue(v => ({ ...v, type: event.target.value as PriceListEntryType }))
                            }
                        >
                            <NativeSelectOption value="FIXED_PRICE">{t`Fixed price`}</NativeSelectOption>
                            {(allowPercentage || value.type === 'PERCENTAGE_DISCOUNT') && (
                                <NativeSelectOption value="PERCENTAGE_DISCOUNT">
                                    {t`Percentage off the base price`}
                                </NativeSelectOption>
                            )}
                        </NativeSelect>
                    </div>
                    {value.type === 'FIXED_PRICE' ? (
                        <div className="flex flex-col gap-2">
                            <Label>
                                <Trans>Price</Trans>
                            </Label>
                            <MoneyInput
                                name="price"
                                value={value.price ?? 0}
                                onChange={price => setValue(v => ({ ...v, price }))}
                                onBlur={() => undefined}
                                ref={() => undefined}
                                currency={currencyCode}
                            />
                        </div>
                    ) : (
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="price-list-entry-percentage">
                                <Trans>Percentage off</Trans>
                            </Label>
                            <Input
                                id="price-list-entry-percentage"
                                type="number"
                                min={0}
                                max={100}
                                step={0.01}
                                value={value.percentage ?? ''}
                                onChange={event =>
                                    setValue(v => ({
                                        ...v,
                                        percentage:
                                            event.target.value === '' ? null : Number(event.target.value),
                                    }))
                                }
                            />
                        </div>
                    )}
                    <div className="flex flex-col gap-2">
                        <Label htmlFor="price-list-entry-min-quantity">
                            <Trans>Minimum quantity</Trans>
                        </Label>
                        <Input
                            id="price-list-entry-min-quantity"
                            type="number"
                            min={1}
                            step={1}
                            readOnly={!!entry}
                            value={value.minQuantity ?? 1}
                            onChange={event =>
                                setValue(v => ({ ...v, minQuantity: Number(event.target.value) || 1 }))
                            }
                        />
                    </div>
                </div>
                <DialogFooter>
                    <Button
                        type="button"
                        disabled={!value.productVariantId || isSaving}
                        onClick={async () => {
                            await onSave(value);
                            onOpenChange(false);
                        }}
                    >
                        <Trans>Save price</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

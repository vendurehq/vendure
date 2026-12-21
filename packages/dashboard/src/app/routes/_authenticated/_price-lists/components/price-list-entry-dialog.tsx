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
import { Field, FieldGroup, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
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
    /** Why the last save was refused because another admin changed the entry meanwhile. */
    conflict?: string;
    /** Resolves true when the entry is saved, which closes the dialog. */
    onSave: (entry: PriceListEntryFormValue) => Promise<boolean>;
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
    conflict,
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
                <FieldGroup>
                    <Field>
                        <FieldLabel>
                            <Trans>Product variant</Trans>
                        </FieldLabel>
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
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="price-list-entry-type">
                            <Trans>Type</Trans>
                        </FieldLabel>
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
                    </Field>
                    {value.type === 'FIXED_PRICE' ? (
                        <Field>
                            <FieldLabel>
                                <Trans>Price</Trans>
                            </FieldLabel>
                            <MoneyInput
                                name="price"
                                value={value.price ?? 0}
                                onChange={price => setValue(v => ({ ...v, price }))}
                                onBlur={() => undefined}
                                ref={() => undefined}
                                currency={currencyCode}
                            />
                        </Field>
                    ) : (
                        <Field>
                            <FieldLabel htmlFor="price-list-entry-percentage">
                                <Trans>Percentage off</Trans>
                            </FieldLabel>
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
                        </Field>
                    )}
                    <Field>
                        <FieldLabel htmlFor="price-list-entry-min-quantity">
                            <Trans>Minimum quantity</Trans>
                        </FieldLabel>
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
                    </Field>
                </FieldGroup>
                {conflict && (
                    <p className="text-sm text-destructive" data-testid="price-list-entry-conflict">
                        {conflict}
                    </p>
                )}
                <DialogFooter>
                    <Button
                        type="button"
                        disabled={!value.productVariantId || isSaving}
                        onClick={async () => {
                            if (await onSave(value)) {
                                onOpenChange(false);
                            }
                        }}
                    >
                        <Trans>Save price</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

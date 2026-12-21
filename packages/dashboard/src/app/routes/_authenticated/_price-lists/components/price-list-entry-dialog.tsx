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
import { Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useState } from 'react';

import { EnumSelect } from '../../../../common/enum-select.js';
import { PriceListEntryFormValue, PriceListEntryType } from '../../../../common/prices/price-list-input.js';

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
    const hasAmount = (value.type === 'FIXED_PRICE' ? value.price : value.percentage) != null;
    const entryTypeOptions: Record<PriceListEntryType, string> = {
        FIXED_PRICE: t`Fixed price`,
        ...(allowPercentage || value.type === 'PERCENTAGE_DISCOUNT'
            ? { PERCENTAGE_DISCOUNT: t`Percentage off the base price` }
            : {}),
    } as Record<PriceListEntryType, string>;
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
                        <FieldLabel>
                            <Trans>Type</Trans>
                        </FieldLabel>
                        <EnumSelect
                            ariaLabel={t`Type`}
                            value={value.type}
                            disabled={!allowPercentage && value.type === 'FIXED_PRICE'}
                            options={entryTypeOptions}
                            onChange={type => setValue(v => ({ ...v, type }))}
                        />
                    </Field>
                    {value.type === 'FIXED_PRICE' ? (
                        <Field>
                            <FieldLabel htmlFor="price-list-entry-price">
                                <Trans>Price</Trans>
                            </FieldLabel>
                            <MoneyInput
                                id="price-list-entry-price"
                                name="price"
                                allowEmpty
                                value={value.price ?? undefined}
                                onChange={price => setValue(v => ({ ...v, price: price ?? null }))}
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
                            <MoneyInput
                                id="price-list-entry-percentage"
                                name="percentage"
                                type="percentage"
                                allowEmpty
                                value={value.percentage ?? undefined}
                                onChange={percentage =>
                                    setValue(v => ({ ...v, percentage: percentage ?? null }))
                                }
                                onBlur={() => undefined}
                                ref={() => undefined}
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
                        disabled={!value.productVariantId || !hasAmount || isSaving}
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

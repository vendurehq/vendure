import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Field, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Trans } from '@lingui/react/macro';
import { useState } from 'react';

import { MAX_QUANTITY } from '../../../_product-variants/utils/variant-prices.js';
import { newTierError } from '../../utils/price-editor-tiers.js';

import type { PriceEditorRow } from './price-editor-grid.js';

/**
 * Add quantity tier: asks for the minimum quantity of a new tier of a variant. The tier is an
 * empty row under the variant until a price is typed into it; nothing is saved here. A quantity
 * that is already a tier of the variant is refused, so a list never gets two entries at it.
 */
export function AddTierDialog({
    open,
    onOpenChange,
    row,
    onAdd,
}: Readonly<{
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** A row of the variant that gets the tier. Undefined until the dialog first opens. */
    row: PriceEditorRow | undefined;
    onAdd: (row: PriceEditorRow, minQuantity: number) => void;
}>) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent data-testid="add-tier-dialog">
                {row && (
                    <AddTierForm
                        tiers={row.tiers}
                        variantName={row.variant.name}
                        onAdd={minQuantity => {
                            onAdd(row, minQuantity);
                            onOpenChange(false);
                        }}
                    />
                )}
            </DialogContent>
        </Dialog>
    );
}

/** The dialog's content. It mounts with the dialog, so each opening starts empty. */
function AddTierForm({
    tiers,
    variantName,
    onAdd,
}: Readonly<{ tiers: number[]; variantName: string; onAdd: (minQuantity: number) => void }>) {
    const [value, setValue] = useState('');
    const typed = value.trim();
    const error = typed ? newTierError(typed, tiers) : undefined;

    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    <Trans>Add quantity tier</Trans>
                </DialogTitle>
                <DialogDescription>
                    <Trans>
                        Buyers who order at least this many of {variantName} get the tier's prices. Type them
                        in the new row.
                    </Trans>
                </DialogDescription>
            </DialogHeader>
            <form
                id="add-tier-form"
                onSubmit={event => {
                    event.preventDefault();
                    if (typed && !error) {
                        onAdd(Number(typed));
                    }
                }}
            >
                <Field data-invalid={!!error || undefined}>
                    <FieldLabel htmlFor="add-tier-quantity">
                        <Trans>Minimum quantity</Trans>
                    </FieldLabel>
                    <Input
                        id="add-tier-quantity"
                        type="number"
                        inputMode="numeric"
                        min={2}
                        max={MAX_QUANTITY}
                        step={1}
                        autoFocus
                        value={value}
                        aria-invalid={!!error || undefined}
                        onChange={event => setValue(event.target.value)}
                    />
                    {error && (
                        <FieldError>
                            {error === 'exists' ? (
                                <Trans>This tier already exists. Choose another quantity.</Trans>
                            ) : (
                                <Trans>Enter a whole number of 1 or more.</Trans>
                            )}
                        </FieldError>
                    )}
                </Field>
            </form>
            <DialogFooter>
                <DialogClose render={<Button type="button" variant="outline" />}>
                    <Trans>Cancel</Trans>
                </DialogClose>
                <Button type="submit" form="add-tier-form" disabled={!typed || !!error}>
                    <Trans>Add quantity tier</Trans>
                </Button>
            </DialogFooter>
        </>
    );
}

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
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/vdb/components/ui/field.js';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/vdb/components/ui/input-group.js';
import { NativeSelect, NativeSelectOption } from '@/vdb/components/ui/native-select.js';
import { useDisplayLocale } from '@/vdb/hooks/use-display-locale.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';

import { adjustPrice, readAdjustment, type Adjustment, type AdjustMode } from '../../utils/price-adjust.js';

/** The fixed prices that Adjust prices changes, and the selected cells it skips. */
export interface AdjustSelection {
    targets: Array<{ price: number; currencyCode: string }>;
    skipped: number;
}

/**
 * Adjust prices: raises or lowers the selected fixed prices by a percentage or an amount. The new
 * prices are drafts, as one undo step; nothing is saved here. Each result is rounded to the
 * server's money precision, a half away from zero.
 */
export function AdjustPricesDialog({
    open,
    onOpenChange,
    selection,
    precision,
    onAdjust,
}: Readonly<{
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Read when the dialog opens. Undefined while it is closed. */
    selection: AdjustSelection | undefined;
    precision: number;
    onAdjust: (adjustment: Adjustment) => void;
}>) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent data-testid="adjust-prices-dialog">
                {selection && (
                    <AdjustPricesForm
                        selection={selection}
                        precision={precision}
                        onAdjust={adjustment => {
                            onAdjust(adjustment);
                            onOpenChange(false);
                        }}
                    />
                )}
            </DialogContent>
        </Dialog>
    );
}

/** The dialog's content. It mounts with the dialog, so each opening starts empty. */
function AdjustPricesForm({
    selection: { targets, skipped },
    precision,
    onAdjust,
}: Readonly<{
    selection: AdjustSelection;
    precision: number;
    onAdjust: (adjustment: Adjustment) => void;
}>) {
    const { t } = useLingui();
    const { bcp47Tag } = useDisplayLocale();
    const { formatCurrency } = useLocalFormat();
    const [mode, setMode] = useState<AdjustMode>('increasePercent');
    // An amount is added in each list's own currency, so it is offered only for one currency.
    const currencies = [...new Set(targets.map(target => target.currencyCode))];
    const mixed = currencies.length > 1;
    const currencyList = new Intl.ListFormat(bcp47Tag, { type: 'conjunction' }).format(currencies);
    const [value, setValue] = useState('');
    const count = targets.length;
    const percent = mode === 'increasePercent' || mode === 'decreasePercent';

    const read = value.trim() ? readAdjustment({ mode, value }, precision) : undefined;
    const adjustment = read?.ok ? read.adjustment : undefined;
    const results = adjustment ? targets.map(target => adjustPrice(target.price, adjustment)) : [];
    const belowZero = results.filter(result => !result.ok && result.error === 'belowZero').length;
    const tooLarge = results.filter(result => !result.ok && result.error === 'tooLarge').length;
    const error = (() => {
        if (read && !read.ok) {
            return read.error === 'decimals' ? t`Too many decimals` : t`Type a number, such as 5 or 2.5.`;
        }
        if (belowZero > 0) {
            return plural(belowZero, {
                one: '# price would fall below zero',
                other: '# prices would fall below zero',
            });
        }
        if (tooLarge > 0) {
            return plural(tooLarge, {
                one: '# price would be too large',
                other: '# prices would be too large',
            });
        }
    })();
    // The first selected price shows what the adjustment does. Without a price there is no example,
    // and no currency to format one in.
    const [sample] = targets;
    const [result] = results;
    const before = sample ? formatCurrency(sample.price, sample.currencyCode) : '';
    const after =
        sample && !error && result?.ok ? formatCurrency(result.price, sample.currencyCode) : undefined;
    const title = plural(count, { one: 'Adjust # price', other: 'Adjust # prices' });

    return (
        <>
            <DialogHeader>
                <DialogTitle>{count ? title : <Trans>Adjust prices</Trans>}</DialogTitle>
                <DialogDescription>
                    {count || skipped ? (
                        <>
                            <Trans>Only fixed prices change.</Trans>{' '}
                            {skipped > 0 &&
                                plural(skipped, {
                                    one: '# selected cell is skipped: it is empty, inherited, read-only or a discount.',
                                    other: '# selected cells are skipped: they are empty, inherited, read-only or discounts.',
                                })}
                        </>
                    ) : (
                        <Trans>Check the variants whose prices you want to adjust.</Trans>
                    )}
                </DialogDescription>
            </DialogHeader>
            {count > 0 && (
                <form
                    id="adjust-prices-form"
                    onSubmit={event => {
                        event.preventDefault();
                        if (adjustment && !error) {
                            onAdjust(adjustment);
                        }
                    }}
                >
                    <FieldGroup>
                        <Field>
                            <FieldLabel htmlFor="adjust-prices-mode">
                                <Trans>Change</Trans>
                            </FieldLabel>
                            <NativeSelect
                                id="adjust-prices-mode"
                                value={mode}
                                onChange={event => setMode(event.target.value as AdjustMode)}
                            >
                                <NativeSelectOption value="increasePercent">
                                    {t`Increase by a percentage`}
                                </NativeSelectOption>
                                <NativeSelectOption value="decreasePercent">
                                    {t`Decrease by a percentage`}
                                </NativeSelectOption>
                                <NativeSelectOption value="increaseAmount" disabled={mixed}>
                                    {t`Increase by an amount`}
                                </NativeSelectOption>
                                <NativeSelectOption value="decreaseAmount" disabled={mixed}>
                                    {t`Decrease by an amount`}
                                </NativeSelectOption>
                            </NativeSelect>
                            {mixed && (
                                <FieldDescription>
                                    <Trans>
                                        An amount needs prices in one currency. These are in {currencyList}.
                                    </Trans>
                                </FieldDescription>
                            )}
                        </Field>
                        <Field data-invalid={!!error || undefined}>
                            <FieldLabel htmlFor="adjust-prices-value">
                                {percent ? <Trans>Percentage</Trans> : <Trans>Amount</Trans>}
                            </FieldLabel>
                            <InputGroup>
                                <InputGroupInput
                                    id="adjust-prices-value"
                                    inputMode="decimal"
                                    autoComplete="off"
                                    autoFocus
                                    value={value}
                                    onChange={event => setValue(event.target.value)}
                                />
                                {percent && <InputGroupAddon align="inline-end">%</InputGroupAddon>}
                            </InputGroup>
                            {error ? (
                                <FieldError>{error}</FieldError>
                            ) : (
                                after && (
                                    <FieldDescription aria-live="polite">
                                        <Trans>
                                            {before} becomes {after}
                                        </Trans>
                                    </FieldDescription>
                                )
                            )}
                        </Field>
                    </FieldGroup>
                </form>
            )}
            <DialogFooter>
                <DialogClose render={<Button type="button" variant="outline" />}>
                    <Trans>Cancel</Trans>
                </DialogClose>
                {count > 0 && (
                    <Button type="submit" form="adjust-prices-form" disabled={!adjustment || !!error}>
                        {title}
                    </Button>
                )}
            </DialogFooter>
        </>
    );
}

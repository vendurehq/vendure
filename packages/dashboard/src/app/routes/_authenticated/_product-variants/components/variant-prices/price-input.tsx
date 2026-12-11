import { AffixedInput } from '@/vdb/components/data-input/affixed-input.js';
import { formatMoneyInputValue } from '@/vdb/components/data-input/money-input-utils.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { cn } from '@/vdb/lib/utils.js';
import { InputHTMLAttributes, useEffect, useState } from 'react';

type PriceInputProps = Omit<
    InputHTMLAttributes<HTMLInputElement>,
    'value' | 'onChange' | 'onBlur' | 'prefix'
> & {
    /** Minor units, or null for no price. */
    value: number | null;
    onChange: (value: number | null) => void;
    currency: string;
    ref?: (instance: HTMLInputElement | null) => void;
};

/**
 * An amount in a currency which can also be empty: an empty input means the price is not set, not
 * that it is zero. The currency code follows the amount, as in a price table.
 */
export function PriceInput({
    value,
    onChange,
    currency,
    className,
    ref,
    onFocus,
    ...inputProps
}: Readonly<PriceInputProps>) {
    const precision = useServerConfig()?.moneyStrategyPrecision ?? 2;
    const { toMinorUnits } = useLocalFormat();
    const format = (minor: number | null) => (minor == null ? '' : formatMoneyInputValue(minor, precision));
    const [text, setText] = useState(format(value));
    const [focused, setFocused] = useState(false);
    useEffect(() => {
        if (!focused) {
            setText(format(value));
        }
    }, [value, precision, focused]);
    return (
        <AffixedInput
            {...inputProps}
            name={inputProps.name ?? 'price'}
            ref={ref ?? (() => undefined)}
            type="text"
            inputMode="decimal"
            value={text}
            suffix={currency}
            className={cn('text-right tabular-nums', className)}
            onFocus={event => {
                setFocused(true);
                onFocus?.(event);
            }}
            onBlur={() => {
                setFocused(false);
                setText(format(value));
            }}
            onChange={event => {
                const next = event.target.value.replace(',', '.');
                if (!/^\d*\.?\d*$/.test(next)) {
                    return;
                }
                setText(next);
                const parsed = parseFloat(next);
                onChange(next === '' || isNaN(parsed) ? null : toMinorUnits(parsed));
            }}
        />
    );
}

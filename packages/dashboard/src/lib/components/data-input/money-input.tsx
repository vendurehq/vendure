import { DashboardFormComponentProps } from '@/vdb/framework/form-engine/form-engine-types.js';
import { isFieldDisabled } from '@/vdb/framework/form-engine/utils.js';
import { useDisplayLocale } from '@/vdb/hooks/use-display-locale.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { parsePriceText } from '@/vdb/utils/parse-price-text.js';
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AffixedInput } from './affixed-input.js';
import {
    formatMoneyInputValue,
    formatOptionalMoneyInputValue,
    getMoneyInputStep,
} from './money-input-utils.js';

export interface MoneyInputProps
    extends
        DashboardFormComponentProps,
        Pick<
            React.InputHTMLAttributes<HTMLInputElement>,
            'id' | 'className' | 'aria-label' | 'aria-invalid' | 'aria-describedby'
        > {
    currency?: string;
    /**
     * @description
     * Text at the end of the input, after the currency symbol when the locale puts the symbol
     * there. For example, whether the amount includes tax.
     *
     * @since 4.0.0
     */
    suffix?: ReactNode;
    /**
     * @description
     * Lets the field hold no amount. An `undefined` or `null` value shows an empty input, and
     * clearing the input calls `onChange(undefined)`. Without it, an empty input means zero.
     *
     * @default false
     * @since 4.0.0
     */
    allowEmpty?: boolean;
    /**
     * @description
     * `'money'` reads and writes minor units of the currency. `'percentage'` reads and writes the
     * percentage itself, such as `12.5` for 12.5%, and shows `%` instead of a currency symbol.
     *
     * @default 'money'
     * @since 4.0.0
     */
    type?: 'money' | 'percentage';
}

const formatPercentage = (value: number | null | undefined) => (value == null ? '' : String(value));
const formatRequiredPercentage = (value: number | null | undefined) => String(value ?? 0);
const keepPercentage = (value: number) => value;

/**
 * @description
 * A component for displaying a money value. The `currency` can be specified, but otherwise
 * will be taken from the active market's currency.
 *
 * @docsCategory form-components
 * @docsPage MoneyInput
 */
export function MoneyInput(props: Readonly<MoneyInputProps>) {
    const { value, onChange, currency, suffix, allowEmpty, type = 'money', ...rest } = props;
    const percentage = type === 'percentage';
    const { market, store } = useScope();
    const activeCurrency = percentage
        ? undefined
        : (currency ?? market?.currencyCode ?? store?.defaultMarket?.currencyCode);
    const readOnly = isFieldDisabled(props.disabled, props.fieldDef);
    const { bcp47Tag } = useDisplayLocale();
    const { toMinorUnits: toMinorMoneyUnits } = useLocalFormat();
    const toMinorUnits = percentage ? keepPercentage : toMinorMoneyUnits;
    const precision = useServerConfig()?.moneyStrategyPrecision ?? 2;
    const step = percentage ? 1 : getMoneyInputStep(precision);
    const formatMoney = allowEmpty ? formatOptionalMoneyInputValue : formatMoneyInputValue;
    const formatPlain = allowEmpty ? formatPercentage : formatRequiredPercentage;
    const formatValue = useCallback(
        (minorUnits: number | null | undefined, digits: number) =>
            percentage ? formatPlain(minorUnits) : formatMoney(minorUnits, digits),
        [percentage, formatPlain, formatMoney],
    );
    const emptyValue = allowEmpty ? undefined : 0;
    // A percentage is above 0 and at most 100, as everywhere a price text is read. Text that is
    // not one is reported as no value, so the form cannot keep a stale one.
    const percentageOf = (text: string) => parsePriceText(text, 'percentage', precision);
    const report = (text: string) => {
        const typed = parseFloat(text);
        if (Number.isNaN(typed)) {
            return;
        }
        if (percentage) {
            const parsed = percentageOf(text);
            onChange(parsed.ok ? parsed.amount : undefined);
            return;
        }
        onChange(toMinorUnits(typed));
    };
    const [displayValue, setDisplayValue] = useState(formatValue(value, precision));
    const isFocused = useRef(false);

    // Update display value when prop value changes externally (but not while the user is typing)
    useEffect(() => {
        if (!isFocused.current) {
            setDisplayValue(formatValue(value, precision));
        }
    }, [value, precision, formatValue]);

    // Determine if the currency symbol should be a prefix based on locale
    const shouldPrefix = useMemo(() => {
        if (!activeCurrency) {
            return false;
        }
        const parts = new Intl.NumberFormat(bcp47Tag, {
            style: 'currency',
            currency: activeCurrency,
            currencyDisplay: 'symbol',
        }).formatToParts();
        const NaNString = parts.find(p => p.type === 'nan')?.value ?? 'NaN';
        const localised = new Intl.NumberFormat(bcp47Tag, {
            style: 'currency',
            currency: activeCurrency,
            currencyDisplay: 'symbol',
        }).format(undefined as any);
        return localised.indexOf(NaNString) > 0;
    }, [activeCurrency, bcp47Tag]);

    // Get the currency symbol
    const currencySymbol = useMemo(() => {
        if (!activeCurrency) return '';
        const parts = new Intl.NumberFormat(bcp47Tag, {
            style: 'currency',
            currency: activeCurrency,
            currencyDisplay: 'symbol',
        }).formatToParts();
        return parts.find(p => p.type === 'currency')?.value ?? activeCurrency;
    }, [activeCurrency, bcp47Tag]);

    const invalidPercentage = percentage && displayValue !== '' && !percentageOf(displayValue).ok;
    const commitOnBlur = () => {
        if (displayValue === '') {
            onChange(emptyValue);
            setDisplayValue(formatValue(emptyValue, precision));
            return;
        }
        const typed = parseFloat(displayValue);
        if (Number.isNaN(typed)) {
            return;
        }
        if (percentage) {
            // An invalid percentage stays as typed, marked invalid, and was reported as no value
            const parsed = percentageOf(displayValue);
            if (parsed.ok) {
                setDisplayValue(formatValue(parsed.amount, precision));
            }
            return;
        }
        const newMinorUnits = toMinorUnits(typed);
        onChange(newMinorUnits);
        setDisplayValue(formatValue(newMinorUnits, precision));
    };

    return (
        <AffixedInput
            type="text"
            value={displayValue}
            disabled={readOnly}
            {...rest}
            onFocus={() => {
                isFocused.current = true;
            }}
            onChange={e => {
                const inputValue = e.target.value;
                // Allow empty input
                if (inputValue === '') {
                    setDisplayValue('');
                    onChange(emptyValue);
                    return;
                }
                // Only allow numbers and one decimal point
                if (!/^[0-9.]*$/.test(inputValue)) {
                    return;
                }
                setDisplayValue(inputValue);
                report(inputValue);
            }}
            onKeyDown={e => {
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    const currentValue = parseFloat(displayValue) || 0;
                    const newValue = currentValue + (e.key === 'ArrowUp' ? step : -step);
                    if (newValue >= 0) {
                        const newMinorUnits = toMinorUnits(newValue);
                        setDisplayValue(formatValue(newMinorUnits, precision));
                        report(String(newValue));
                    }
                }
            }}
            onBlur={() => {
                isFocused.current = false;
                commitOnBlur();
                rest.onBlur?.();
            }}
            step={percentage ? 'any' : step}
            min="0"
            max={percentage ? 100 : undefined}
            aria-invalid={rest['aria-invalid'] || invalidPercentage || undefined}
            prefix={shouldPrefix ? currencySymbol : undefined}
            suffix={
                percentage ? (
                    '%'
                ) : shouldPrefix ? (
                    suffix
                ) : suffix ? (
                    <>
                        {currencySymbol} {suffix}
                    </>
                ) : (
                    currencySymbol
                )
            }
        />
    );
}

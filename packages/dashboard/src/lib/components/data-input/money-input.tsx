import { DashboardFormComponentProps } from '@/vdb/framework/form-engine/form-engine-types.js';
import { isFieldDisabled } from '@/vdb/framework/form-engine/utils.js';
import { useDisplayLocale } from '@/vdb/hooks/use-display-locale.js';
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
    // The text is read by the one parser every price input uses, so a thousands separator, a
    // decimal comma, a percentage out of range and too many decimals are judged the same
    // everywhere.
    const read = (text: string) => parsePriceText(text, percentage ? 'percentage' : 'price', precision);
    // Text that is not an amount is reported as no value only by an input that can hold none
    // (`allowEmpty`). A required input never sends `undefined` to its form: it marks itself
    // invalid and keeps the last amount. Leaving the input, which clicking Save does first,
    // shows that amount again, and Enter is held back while the text is invalid, so what the
    // form saves is always what the input shows.
    const report = (text: string) => {
        const parsed = read(text);
        if (parsed.ok) {
            onChange(parsed.amount);
        } else if (allowEmpty) {
            onChange(undefined);
        }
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

    const invalid = displayValue.trim() !== '' && !read(displayValue).ok;
    const commitOnBlur = () => {
        if (displayValue.trim() === '') {
            onChange(emptyValue);
            setDisplayValue(formatValue(emptyValue, precision));
            return;
        }
        // Text that is not an amount: an optional input reports no value, a required one shows
        // its last amount again
        const parsed = read(displayValue);
        if (parsed.ok) {
            onChange(parsed.amount);
            setDisplayValue(formatValue(parsed.amount, precision));
        } else if (allowEmpty) {
            onChange(undefined);
        } else {
            setDisplayValue(formatValue(value, precision));
        }
    };

    return (
        <AffixedInput
            type="text"
            inputMode="decimal"
            value={displayValue}
            disabled={readOnly}
            {...rest}
            onFocus={() => {
                isFocused.current = true;
            }}
            onChange={e => {
                const inputValue = e.target.value;
                // Allow empty input, and treat spaces alone as empty
                if (inputValue.trim() === '') {
                    setDisplayValue(inputValue);
                    onChange(emptyValue);
                    return;
                }
                // Digits, the separators a spreadsheet or a locale uses, and spaces around them
                if (!/^[\d.,\s]*$/.test(inputValue)) {
                    return;
                }
                setDisplayValue(inputValue);
                report(inputValue);
            }}
            onKeyDown={e => {
                if (e.key === 'Enter' && invalid && !allowEmpty) {
                    e.preventDefault();
                    return;
                }
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    const current = read(displayValue);
                    const from = current.ok ? current.amount : (value ?? 0);
                    const next = from + (e.key === 'ArrowUp' ? 1 : -1);
                    if (next >= 0) {
                        setDisplayValue(formatValue(next, precision));
                        if (percentage) {
                            report(String(next));
                        } else {
                            onChange(next);
                        }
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
            aria-invalid={rest['aria-invalid'] || invalid || undefined}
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

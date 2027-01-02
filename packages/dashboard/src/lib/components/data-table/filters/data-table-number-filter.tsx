import { MoneyInput } from '@/vdb/components/data-input/money-input.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { useChannel } from '@/vdb/hooks/use-channel.js';
import type { MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useEffect, useState } from 'react';
import { HumanReadableOperator } from '../human-readable-operator.js';
import { parseNumberFilter } from './filter-input-values.js';

export interface DataTableNumberFilterProps {
    mode: 'number' | 'money';
    value: Record<string, any> | undefined;
    onChange: (filter: Record<string, any>) => void;
}

export const NUMBER_OPERATORS = ['eq', 'gt', 'gte', 'lt', 'lte', 'isNull', 'between'] as const;

export function DataTableNumberFilter({
    mode,
    value: incomingValue,
    onChange,
}: Readonly<DataTableNumberFilterProps>) {
    const { t, i18n } = useLingui();
    const { activeChannel } = useChannel();
    const parsed = parseNumberFilter(incomingValue);
    const [operator, setOperator] = useState(parsed.operator);
    const [value, setValue] = useState(parsed.value);
    const [minValue, setMinValue] = useState(parsed.minValue);
    const [maxValue, setMaxValue] = useState(parsed.maxValue);
    const [error, setError] = useState<MessageDescriptor>();

    useEffect(() => {
        if (operator === 'isNull') {
            onChange({ [operator]: true });
            return;
        }

        if (operator === 'between') {
            if (!minValue && !maxValue) {
                onChange({});
                return;
            }
            if (!minValue || !maxValue) {
                setError(msg`Please enter both min and max values`);
                return;
            }
            const minNum = Number.parseFloat(minValue);
            const maxNum = Number.parseFloat(maxValue);
            if (Number.isNaN(minNum) || Number.isNaN(maxNum)) {
                setError(msg`Please enter valid numbers`);
                return;
            }
            if (minNum > maxNum) {
                setError(msg`Min value must be less than max value`);
                return;
            }
            setError(undefined);
            onChange({ [operator]: { start: minNum, end: maxNum } });
        } else {
            if (!value) {
                onChange({});
                return;
            }
            const numValue = Number.parseFloat(value);
            if (Number.isNaN(numValue)) {
                setError(msg`Please enter a valid number`);
                return;
            }
            setError(undefined);
            onChange({ [operator]: numValue });
        }
    }, [operator, value, minValue, maxValue]);

    const renderInput = (value: string, onChange: (value: string) => void, placeholder: string) => {
        if (mode === 'money') {
            return (
                <MoneyInput
                    ref={() => {}}
                    onBlur={() => {}}
                    name="amount"
                    value={Number.parseFloat(value) || 0}
                    onChange={newValue => onChange(newValue.toString())}
                    currency={activeChannel?.defaultCurrencyCode ?? 'USD'}
                />
            );
        }
        return (
            <Input
                type="number"
                placeholder={placeholder}
                value={value}
                onChange={e => onChange(e.target.value)}
            />
        );
    };

    return (
        <div className="flex flex-col gap-2">
            <div className="flex flex-col md:flex-row gap-2">
                <Select
                    items={Object.fromEntries(NUMBER_OPERATORS.map(op => [op, <HumanReadableOperator key={op} operator={op} />]))}
                    value={operator}
                    onValueChange={value => value != null && setOperator(value)}
                >
                    <SelectTrigger>
                        <SelectValue placeholder={t`Select operator`} />
                    </SelectTrigger>
                    <SelectContent>
                        {NUMBER_OPERATORS.map(op => (
                            <SelectItem key={op} value={op}>
                                <HumanReadableOperator operator={op} />
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                {operator !== 'isNull' &&
                    (operator === 'between' ? (
                        <div className="flex gap-2">
                            {renderInput(minValue, setMinValue, t`Min`)}
                            {renderInput(maxValue, setMaxValue, t`Max`)}
                        </div>
                    ) : (
                        renderInput(value, setValue, t`Enter value...`)
                    ))}
            </div>
            {error && <p className="text-sm text-destructive">{i18n._(error)}</p>}
        </div>
    );
}

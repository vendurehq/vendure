import { Input } from '@/vdb/components/ui/input.js';
import { Select, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { SelectContent } from '@/vdb/components/ui/select.js';
import { useEffect, useState } from 'react';

import { HumanReadableOperator } from '../human-readable-operator.js';

export interface DataTableStringFilterProps {
    value: Record<string, any> | undefined;
    onChange: (filter: Record<string, any>) => void;
}

export const STRING_OPERATORS = [
    'eq',
    'notEq',
    'contains',
    'notContains',
    'in',
    'notIn',
    'regex',
    'isNull',
] as const;

/** The field's text for a saved filter value: the values of a list, one value, or the `true` of "isNull". */
function toInputText(value: unknown) {
    if (Array.isArray(value)) return value.join(', ');
    return value == null || typeof value === 'boolean' ? '' : String(value);
}

export function DataTableStringFilter({
    value: incomingValue,
    onChange,
}: Readonly<DataTableStringFilterProps>) {
    const initialOperator = incomingValue ? Object.keys(incomingValue)[0] : 'contains';
    const [operator, setOperator] = useState<string>(initialOperator ?? 'contains');
    const [savedValue] = useState<unknown>(() => Object.values(incomingValue ?? {})[0]);
    const [value, setValue] = useState(() => toInputText(savedValue));

    useEffect(() => {
        if (operator === 'isNull') {
            onChange({ [operator]: true });
        } else if (operator === 'in' || operator === 'notIn') {
            if (Array.isArray(savedValue) && value === toInputText(savedValue)) {
                // A saved value can contain a comma or outer spaces, so unedited text is not split.
                onChange({ [operator]: savedValue });
            } else {
                // Split by comma and trim whitespace
                const values = value
                    .split(',')
                    .map(v => v.trim())
                    .filter(v => v);
                onChange({ [operator]: values });
            }
        } else {
            onChange({ [operator]: value });
        }
    }, [operator, value]);

    return (
        <div className="flex flex-col md:flex-row gap-2">
            <Select
                items={Object.fromEntries(
                    STRING_OPERATORS.map(op => [op, <HumanReadableOperator key={op} operator={op} />]),
                )}
                value={operator}
                onValueChange={value => {
                    if (value != null) setOperator(value);
                }}
            >
                <SelectTrigger>
                    <SelectValue placeholder="Select operator" />
                </SelectTrigger>
                <SelectContent>
                    {STRING_OPERATORS.map(op => (
                        <SelectItem key={op} value={op}>
                            <HumanReadableOperator operator={op} />
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            {operator !== 'isNull' && (
                <Input
                    placeholder={
                        operator === 'in' || operator === 'notIn'
                            ? 'Enter comma-separated values...'
                            : 'Enter filter value...'
                    }
                    value={value}
                    onChange={e => setValue(e.target.value)}
                />
            )}
        </div>
    );
}

import { Select, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { useLingui } from '@lingui/react/macro';

import { Input } from '@/vdb/components/ui/input.js';
import { SelectContent } from '@/vdb/components/ui/select.js';
import { HumanReadableOperator } from '../human-readable-operator.js';
import { useTextFilterState } from './use-text-filter-state.js';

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

export function DataTableStringFilter({
    value: incomingValue,
    onChange,
}: Readonly<DataTableStringFilterProps>) {
    const { t } = useLingui();
    const { operator, setOperator, value, setValue } = useTextFilterState(incomingValue, 'contains', onChange);

    return (
        <div className="flex flex-col md:flex-row gap-2">
            <Select
                items={Object.fromEntries(STRING_OPERATORS.map(op => [op, <HumanReadableOperator key={op} operator={op} />]))}
                value={operator}
                onValueChange={value => { if (value != null) setOperator(value); }}
            >
                <SelectTrigger>
                    <SelectValue placeholder={t`Select operator`} />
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
                            ? t`Enter comma-separated values...`
                            : t`Enter filter value...`
                    }
                    value={value}
                    onChange={e => setValue(e.target.value)}
                />
            )}
        </div>
    );
}

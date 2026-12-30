import { Select, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { useLingui } from '@lingui/react/macro';

import { Input } from '@/vdb/components/ui/input.js';
import { SelectContent } from '@/vdb/components/ui/select.js';
import { HumanReadableOperator } from '../human-readable-operator.js';
import { useTextFilterState } from './use-text-filter-state.js';

export interface DataTableIdFilterProps {
    value: Record<string, any> | undefined;
    onChange: (filter: Record<string, any>) => void;
}

export const ID_OPERATORS = ['eq', 'notEq', 'in', 'notIn', 'isNull'] as const;

export function DataTableIdFilter({ value: incomingValue, onChange }: Readonly<DataTableIdFilterProps>) {
    const { t } = useLingui();
    const { operator, setOperator, value, setValue } = useTextFilterState(incomingValue, 'eq', onChange);

    return (
        <div className="flex flex-col md:flex-row gap-2">
            <Select
                items={Object.fromEntries(ID_OPERATORS.map(op => [op, <HumanReadableOperator key={op} operator={op} />]))}
                value={operator}
                onValueChange={value => { if (value != null) setOperator(value); }}
            >
                <SelectTrigger>
                    <SelectValue placeholder={t`Select operator`} />
                </SelectTrigger>
                <SelectContent>
                    {ID_OPERATORS.map(op => (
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
                            ? t`Enter comma-separated IDs...`
                            : t`Enter ID...`
                    }
                    value={value}
                    onChange={e => setValue(e.target.value)}
                />
            )}
        </div>
    );
}

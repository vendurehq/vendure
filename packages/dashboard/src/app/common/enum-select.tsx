import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';

export interface EnumSelectProps<T extends string> {
    value: T | null | undefined;
    onChange: (value: T) => void;
    /** The label of each value, in the order they are offered. */
    options: Record<T, string>;
    ariaLabel?: string;
    disabled?: boolean;
}

/**
 * Picks one value of a GraphQL enum, such as a Store's global catalog or a SalesChannel's assortment.
 */
export function EnumSelect<T extends string>({
    value,
    onChange,
    options,
    ariaLabel,
    disabled,
}: Readonly<EnumSelectProps<T>>) {
    return (
        <Select
            items={options}
            value={value ?? null}
            disabled={disabled}
            onValueChange={newValue => {
                if (newValue) {
                    onChange(newValue as T);
                }
            }}
        >
            <SelectTrigger aria-label={ariaLabel}>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {(Object.keys(options) as T[]).map(key => (
                    <SelectItem key={key} value={key}>
                        {options[key]}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';

export interface EnumSelectProps<T extends string> {
    value: T | null | undefined;
    onChange: (value: T) => void;
    /** The label of each value, in the order they are offered. */
    options: Record<T, string>;
    ariaLabel?: string;
    /** The id of the trigger, so that a `FieldLabel` can name it with `htmlFor`. */
    id?: string;
    disabled?: boolean;
    /** Shown while no value is picked. */
    placeholder?: string;
    /** Values that are shown but cannot be picked. */
    disabledOptions?: readonly T[];
}

/**
 * Picks one value of a GraphQL enum, such as a Store's global catalog or a SalesChannel's assortment,
 * or one of any short list of string values.
 */
export function EnumSelect<T extends string>({
    value,
    onChange,
    options,
    ariaLabel,
    id,
    disabled,
    placeholder,
    disabledOptions,
}: Readonly<EnumSelectProps<T>>) {
    return (
        <Select
            items={options}
            value={value ?? null}
            disabled={disabled}
            onValueChange={newValue => {
                if (newValue !== null) {
                    onChange(newValue as T);
                }
            }}
        >
            <SelectTrigger id={id} aria-label={ariaLabel}>
                <SelectValue placeholder={placeholder} />
            </SelectTrigger>
            <SelectContent>
                {(Object.keys(options) as T[]).map(key => (
                    <SelectItem key={key} value={key} disabled={disabledOptions?.includes(key)}>
                        {options[key]}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

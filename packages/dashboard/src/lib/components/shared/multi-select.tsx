import { useLingui } from '@lingui/react/macro';
import { MultiSelect as UiMultiSelect } from '@vendure-io/ui/components/molecules/multi-select';

import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
    ComboboxList,
} from '../ui/combobox.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select.js';

interface MultiSelectItem {
    value: string;
    label: string;
    /**
     * The display value to use for the item.
     * If not provided, the label will be used.
     * This is useful for displaying a more complex value in
     * a React component.
     */
    display?: string | React.ReactNode;
}

export interface MultiSelectProps<T extends boolean> {
    value: T extends true ? string[] : string;
    onChange: (value: T extends true ? string[] : string) => void;
    multiple?: T;
    items: MultiSelectItem[];
    placeholder?: string;
    /**
     * @deprecated No effect. The input is the search field and shows `placeholder`.
     */
    searchPlaceholder?: string;
    showSearch?: boolean;
    className?: string;
    /**
     * The id of the focusable control: the search input, or the trigger of a select without
     * search. A `<Label htmlFor>` with this id names it.
     */
    id?: string;
    /**
     * Locks the field: it shows its value, but cannot be focused or changed.
     */
    disabled?: boolean;
    /**
     * @deprecated No effect. A multi-select is one line: the values that do not fit collapse
     * into a "+N" chip.
     */
    maxVisibleChips?: number;
}

export function MultiSelect<T extends boolean>(props: MultiSelectProps<T>) {
    const { t } = useLingui();
    const {
        value,
        onChange,
        multiple,
        items,
        placeholder = t`Select items`,
        showSearch,
        className,
        id,
        disabled,
    } = props;
    const emptyText = t`No results found`;

    if (multiple) {
        // The design-system MultiSelect is a searchable one-line chips field: it filters the
        // items itself and collapses the values that do not fit into a "+N" chip.
        return (
            <UiMultiSelect
                items={items}
                value={value as string[]}
                onValueChange={next => onChange(next as T extends true ? string[] : string)}
                itemToValue={item => item.value}
                itemToLabel={item => item.display ?? item.label}
                itemToString={item => item.label}
                placeholder={placeholder}
                emptyLabel={emptyText}
                className={className}
                id={id}
                disabled={disabled}
            />
        );
    }

    // Same rule as the v1 component: show a filtering input for explicit opt-in or long lists.
    const withSearch = showSearch === true || items.length > 10;

    if (withSearch) {
        const byValue = new Map(items.map(item => [item.value, item] as const));

        const selectedItem =
            byValue.get(value as string) ??
            (value ? { value: value as string, label: value as string } : null);
        return (
            <Combobox
                items={items}
                value={selectedItem}
                onValueChange={(next: MultiSelectItem | null) =>
                    onChange((next?.value ?? '') as T extends true ? string[] : string)
                }
                itemToStringLabel={(item: MultiSelectItem) => item.label}
                isItemEqualToValue={(a: MultiSelectItem, b: MultiSelectItem) => a.value === b.value}
                disabled={disabled}
            >
                <ComboboxInput id={id} placeholder={placeholder} className={className} disabled={disabled} />
                <ComboboxContent>
                    <ComboboxEmpty>{emptyText}</ComboboxEmpty>
                    <ComboboxList>
                        {(item: MultiSelectItem) => (
                            <ComboboxItem key={item.value} value={item}>
                                {item.display ?? item.label}
                            </ComboboxItem>
                        )}
                    </ComboboxList>
                </ComboboxContent>
            </Combobox>
        );
    }

    const selectItems = Object.fromEntries(items.map(item => [item.value, item.label]));
    return (
        <Select
            value={value as string}
            onValueChange={selected => onChange(selected as T extends true ? string[] : string)}
            items={selectItems}
            disabled={disabled}
        >
            <SelectTrigger id={id} className={className}>
                <SelectValue placeholder={placeholder} />
            </SelectTrigger>
            <SelectContent>
                {items.map(item => (
                    <SelectItem key={item.value} value={item.value}>
                        {item.display ?? item.label}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

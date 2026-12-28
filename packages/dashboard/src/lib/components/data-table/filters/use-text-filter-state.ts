import { useEffect, useState } from 'react';

import { parseFilterInputList, toFilterInputText } from './filter-input-values.js';

/**
 * Holds the operator and input text of a filter typed as text, such as the ID and string filters,
 * and reports the filter they make up whenever either changes. `in` and `notIn` report the
 * comma-separated text as a list, and `isNull` reports `true`.
 */
export function useTextFilterState(
    incomingValue: Record<string, any> | undefined,
    defaultOperator: string,
    onChange: (filter: Record<string, any>) => void,
) {
    const entry = incomingValue ? Object.entries(incomingValue)[0] : undefined;
    const [operator, setOperator] = useState<string>(entry?.[0] ?? defaultOperator);
    const [savedValue] = useState<unknown>(() => entry?.[1]);
    const [value, setValue] = useState(() => toFilterInputText(savedValue));

    useEffect(() => {
        if (operator === 'isNull') {
            onChange({ [operator]: true });
        } else if (operator === 'in' || operator === 'notIn') {
            if (Array.isArray(savedValue) && value === toFilterInputText(savedValue)) {
                // A saved value can contain a comma or outer spaces, so unedited text is not split.
                onChange({ [operator]: savedValue });
            } else {
                onChange({ [operator]: parseFilterInputList(value) });
            }
        } else {
            onChange({ [operator]: value });
        }
    }, [operator, value]);

    return { operator, setOperator, value, setValue };
}

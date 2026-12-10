/**
 * Turns a stored filter value back into the text its input shows when the filter is reopened.
 * `in` and `notIn` store an array, which becomes comma-separated text. `isNull` stores `true`,
 * which has no text form, so the input starts empty.
 */
export function toFilterInputText(value: unknown): string {
    if (Array.isArray(value)) {
        return value.join(', ');
    }
    if (typeof value === 'string') {
        return value;
    }
    if (typeof value === 'number') {
        return value.toString();
    }
    return '';
}

/**
 * Turns the comma-separated text of an `in` or `notIn` input into the list it stores.
 * Splits on the comma that {@link toFilterInputText} joins with, trims each value and drops empty ones.
 */
export function parseFilterInputList(text: string): string[] {
    return text
        .split(',')
        .map(v => v.trim())
        .filter(v => v);
}

export interface ParsedNumberFilter {
    operator: string;
    value: string;
    minValue: string;
    maxValue: string;
}

/**
 * Turns a stored number filter back into the operator and input texts of the number filter.
 * `between` stores `{ start, end }`, which fills the min and max inputs. A new filter starts at 0.
 */
export function parseNumberFilter(incomingValue: Record<string, any> | undefined): ParsedNumberFilter {
    const entry = incomingValue ? Object.entries(incomingValue)[0] : undefined;
    if (!entry) {
        return { operator: 'eq', value: '0', minValue: '', maxValue: '' };
    }
    const [operator, storedValue] = entry;
    if (operator === 'between') {
        return {
            operator,
            value: '',
            minValue: toFilterInputText(storedValue?.start),
            maxValue: toFilterInputText(storedValue?.end),
        };
    }
    return {
        operator,
        value: typeof storedValue === 'number' ? storedValue.toString() : '',
        minValue: '',
        maxValue: '',
    };
}

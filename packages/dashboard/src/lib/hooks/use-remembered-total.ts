import { useEffect, useState } from 'react';

const STORAGE_PREFIX = 'vendure-dashboard:total:';

function readTotal(key: string): number | undefined {
    try {
        const stored = Number.parseInt(localStorage.getItem(STORAGE_PREFIX + key) ?? '', 10);
        return Number.isNaN(stored) ? undefined : stored;
    } catch {
        return undefined;
    }
}

/**
 * Returns `total`, and until it is known the total of the last visit. That one is there in the first
 * render, so a column that depends on it does not come in after the table is laid out. A list that
 * only needs a number of skeleton rows uses `useRememberedListTotal` of the design system instead.
 */
export function useRememberedTotal(key: string, total: number | undefined): number | undefined {
    const [remembered] = useState(() => readTotal(key));
    useEffect(() => {
        if (total !== undefined) {
            try {
                localStorage.setItem(STORAGE_PREFIX + key, String(total));
            } catch {
                // Storage can be full or blocked
            }
        }
    }, [key, total]);
    return total ?? remembered;
}

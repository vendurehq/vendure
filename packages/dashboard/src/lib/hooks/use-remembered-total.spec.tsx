import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useRememberedTotal } from './use-remembered-total.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The totals which a visit of a page shows, one per render. */
async function visit(...totals: Array<number | undefined>) {
    const shown: Array<number | undefined> = [];
    function Page({ total }: Readonly<{ total: number | undefined }>) {
        shown.push(useRememberedTotal('stores', total));
        return null;
    }
    const root = createRoot(document.createElement('div'));
    for (const total of totals) {
        await act(async () => root.render(<Page total={total} />));
    }
    act(() => root.unmount());
    return shown;
}

describe('useRememberedTotal', () => {
    beforeEach(() => localStorage.clear());

    it('has the total of the last visit in the first render, until it is known', async () => {
        expect(await visit(undefined, 3)).toEqual([undefined, 3]);
        expect(await visit(undefined, 2)).toEqual([3, 2]);
        expect(await visit(undefined)).toEqual([2]);
    });

    it('works without storage', async () => {
        const blocked = () => {
            throw new Error('blocked');
        };
        vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
        expect(await visit(undefined, 3)).toEqual([undefined, 3]);
        vi.unstubAllGlobals();
    });
});

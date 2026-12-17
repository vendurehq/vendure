import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { usePricesRevision } from './use-prices-revision.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Entries = { dataUpdatedAt: number; isFetchedAfterMount: boolean };

// NGL-2: a save restarts the running availability checks, so the first load of the prices must not count as one
describe('usePricesRevision', () => {
    let container: HTMLDivElement;
    let root: Root;
    let revisions: number[];

    function Probe({ entries }: Readonly<{ entries: Entries }>) {
        revisions.push(usePricesRevision(entries));
        return null;
    }

    const render = (entries: Entries) => act(() => root.render(<Probe entries={entries} />));
    const revision = () => revisions[revisions.length - 1];

    beforeEach(() => {
        revisions = [];
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => act(() => root.unmount()));

    it('does not change when the prices load for the first time', () => {
        render({ dataUpdatedAt: 0, isFetchedAfterMount: false });
        render({ dataUpdatedAt: 100, isFetchedAfterMount: true });
        expect(new Set(revisions)).toEqual(new Set([0]));
    });

    it('does not change when cached prices load again on mount', () => {
        render({ dataUpdatedAt: 50, isFetchedAfterMount: false });
        render({ dataUpdatedAt: 100, isFetchedAfterMount: true });
        expect(new Set(revisions)).toEqual(new Set([0]));
    });

    it('changes each time the prices load again after a save', () => {
        render({ dataUpdatedAt: 100, isFetchedAfterMount: true });
        render({ dataUpdatedAt: 200, isFetchedAfterMount: true });
        expect(revision()).toBe(200);
        render({ dataUpdatedAt: 300, isFetchedAfterMount: true });
        expect(revision()).toBe(300);
    });
});

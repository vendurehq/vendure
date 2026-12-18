import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    scope: { kind: 'GLOBAL' } as { kind: string; storeId?: string },
    isGlobal: true,
    canUseGlobal: true,
    stores: { items: [{ id: '2' }, { id: '3' }], totalItems: 2 },
}));

vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: mocks.scope,
        isGlobal: mocks.isGlobal,
        canUseGlobal: mocks.canUseGlobal,
        stores: mocks.stores,
    }),
}));

import { NewEntityOwner, useNewEntityOwner } from './use-new-entity-owner.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STORE_OR_SELLER = ['STORE', 'SELLER'] as const;

function renderOwner(isNew = true, store?: string, needsOwner?: boolean) {
    let result: NewEntityOwner | undefined;
    function Probe() {
        result = useNewEntityOwner({ kinds: STORE_OR_SELLER, isNew, needsOwner, store });
        return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<Probe />));
    return { current: () => result!, unmount: () => act(() => root.unmount()) };
}

// OSS-2005 — a global administrator picks the owner of a new record on its page
describe('useNewEntityOwner()', () => {
    beforeEach(() => {
        mocks.scope = { kind: 'GLOBAL' };
        mocks.isGlobal = true;
        mocks.canUseGlobal = true;
        mocks.stores = { items: [{ id: '2' }, { id: '3' }], totalItems: 2 };
    });

    it('asks a global administrator with several Stores for the Store', () => {
        const owner = renderOwner();
        expect(owner.current()).toMatchObject({
            canPickOwner: true,
            isComplete: false,
            pageScope: undefined,
            ownerInput: undefined,
        });
        owner.unmount();
    });

    it('runs the page in the Store picked, and sends it as the owner', () => {
        const owner = renderOwner();
        act(() => owner.current().setOwner({ kind: 'STORE', storeId: '3' }));
        expect(owner.current()).toMatchObject({
            isComplete: true,
            pageScope: { kind: 'STORE', storeId: '3' },
            ownerInput: { kind: 'STORE', storeId: '3' },
            createdSearch: { store: '3' },
        });
        owner.unmount();
    });

    it('creates a Seller-owned record in the global scope', () => {
        const owner = renderOwner();
        act(() => owner.current().setOwnerKind('SELLER'));
        expect(owner.current().isComplete).toBe(false);
        act(() => owner.current().setOwner({ kind: 'SELLER', sellerId: '4' }));
        expect(owner.current()).toMatchObject({
            pageScope: { kind: 'GLOBAL' },
            ownerInput: { kind: 'SELLER', sellerId: '4' },
            createdSearch: { store: 'all' },
        });
        owner.unmount();
    });

    it("defaults to the Store of the Dashboard's scope", () => {
        mocks.scope = { kind: 'STORE', storeId: '2' };
        mocks.isGlobal = false;
        const owner = renderOwner();
        expect(owner.current()).toMatchObject({
            isComplete: true,
            pageScope: { kind: 'STORE', storeId: '2' },
            ownerInput: { kind: 'STORE', storeId: '2' },
        });
        owner.unmount();
    });

    it.each([
        ['an administrator without a global role assignment', false, true],
        ['an existing record', true, false],
    ])('offers no owner to %s, and leaves the scope and owner to the server', (_, canUseGlobal, isNew) => {
        mocks.canUseGlobal = canUseGlobal;
        const owner = renderOwner(isNew);
        expect(owner.current()).toMatchObject({
            canPickOwner: false,
            isComplete: true,
            pageScope: undefined,
            ownerInput: undefined,
            createdSearch: undefined,
        });
        owner.unmount();
    });

    it('asks nobody for the owner of a record whose owner the server finds', () => {
        const owner = renderOwner(true, undefined, false);
        expect(owner.current()).toMatchObject({
            canPickOwner: false,
            isComplete: true,
            pageScope: undefined,
            createdSearch: undefined,
        });
        owner.unmount();
    });

    it('defaults to the Store of the link, such as the Store a list was filtered by', () => {
        const owner = renderOwner(true, '3');
        expect(owner.current()).toMatchObject({
            owner: { kind: 'STORE', storeId: '3' },
            isComplete: true,
            pageScope: { kind: 'STORE', storeId: '3' },
            createdSearch: { store: '3' },
        });
        owner.unmount();
    });

    it("ignores a link owner the record cannot have, and defaults to the Dashboard's Store", () => {
        mocks.scope = { kind: 'STORE', storeId: '2' };
        mocks.isGlobal = false;
        const owner = renderOwner(true, 'all');
        expect(owner.current()).toMatchObject({
            owner: { kind: 'STORE', storeId: '2' },
            isComplete: true,
            pageScope: { kind: 'STORE', storeId: '2' },
        });
        owner.unmount();
    });

    it('opens the record of an administrator who cannot pick the owner in the Store of the link', () => {
        mocks.canUseGlobal = false;
        const owner = renderOwner(true, '3');
        expect(owner.current()).toMatchObject({
            canPickOwner: false,
            pageScope: { kind: 'STORE', storeId: '3' },
            ownerInput: undefined,
            createdSearch: { store: '3' },
        });
        owner.unmount();
    });

    it.each([
        ['3', { kind: 'STORE', storeId: '3' }],
        ['all', { kind: 'GLOBAL' }],
    ])('runs the page of an existing record in the scope of ?store=%s', (store, scope) => {
        const owner = renderOwner(false, store);
        expect(owner.current().pageScope).toEqual(scope);
        owner.unmount();
    });
});

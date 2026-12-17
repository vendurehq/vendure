import { act, type ReactElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    params: {} as Record<string, string>,
    search: {} as Record<string, unknown>,
    ownerArgs: undefined as unknown,
    providerScope: undefined as unknown,
}));

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal()),
    useParams: () => mocks.params,
    useSearch: () => mocks.search,
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));
vi.mock('./use-new-entity-owner.js', () => ({
    useNewEntityOwner: (args: unknown) => {
        mocks.ownerArgs = args;
        return { pageScope: { kind: 'STORE', storeId: '3' }, canPickOwner: true };
    },
}));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({ scope, children }: { scope: unknown; children: ReactNode }) => {
        mocks.providerScope = scope;
        return children;
    },
}));

import { NewEntityOwnerScope, newEntityOwnerBlock } from './new-entity-owner-scope.js';
import { NewEntityOwner } from './use-new-entity-owner.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KINDS = ['STORE', 'SELLER'] as const;

function renderScope() {
    const children = vi.fn(() => null);
    const root = createRoot(window.document.createElement('div'));
    act(() => root.render(<NewEntityOwnerScope kinds={KINDS}>{children}</NewEntityOwnerScope>));
    act(() => root.unmount());
    return children;
}

// OSS-2005
describe('NewEntityOwnerScope', () => {
    beforeEach(() => {
        mocks.ownerArgs = undefined;
        mocks.providerScope = undefined;
    });

    it("gives a new record's page its owner, and runs it in the owner's scope", () => {
        mocks.params = { id: 'new' };
        mocks.search = {};
        const children = renderScope();

        expect(mocks.ownerArgs).toEqual({ kinds: KINDS, isNew: true, store: undefined });
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '3' });
        expect(children).toHaveBeenCalledWith(expect.objectContaining({ canPickOwner: true }));
    });

    it('reads the Store of the search param on the page of a record', () => {
        mocks.params = { id: '4' };
        // The router parses a numeric ID to a number
        mocks.search = { store: 3 };
        renderScope();

        expect(mocks.ownerArgs).toEqual({ kinds: KINDS, isNew: false, store: '3' });
    });
});

describe('newEntityOwnerBlock', () => {
    it('is a side block for an administrator who can pick the owner', () => {
        const block = newEntityOwnerBlock({ canPickOwner: true } as NewEntityOwner) as ReactElement<{
            column: string;
            blockId: string;
        }>;

        expect(block.props).toMatchObject({ column: 'side', blockId: 'owner' });
    });

    it('is nothing for anyone else, so the page gets no side column for it', () => {
        expect(newEntityOwnerBlock({ canPickOwner: false } as NewEntityOwner)).toBeNull();
    });
});

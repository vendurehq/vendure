import type { DashboardScope } from '@/vdb/utils/scope.js';
import { act, type ReactElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    params: {} as Record<string, string>,
    search: {} as Record<string, unknown>,
    ownerArgs: undefined as unknown,
    providerScope: undefined as unknown,
    onScopeChange: undefined as ((scope: DashboardScope) => void) | undefined,
    navigate: vi.fn(),
    // Whether the page works in its own scope, as useLocalScope returns it inside the provider
    isCovered: true,
    canPickOwner: true,
}));

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal()),
    useParams: () => mocks.params,
    useSearch: () => mocks.search,
    useNavigate: () => mocks.navigate,
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));
vi.mock('./use-new-entity-owner.js', async importOriginal => ({
    ...(await importOriginal()),
    useNewEntityOwner: (args: unknown) => {
        mocks.ownerArgs = args;
        return {
            pageScope: { kind: 'STORE', storeId: '3' },
            canPickOwner: mocks.canPickOwner,
            isComplete: true,
            pageScopeRefused: false,
            ownerInput: mocks.canPickOwner ? { storeId: '3' } : undefined,
            createdSearch: { store: '3' },
        };
    },
}));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({
    useLocalScope: () => ({ isCovered: mocks.isCovered }),
}));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({
        scope,
        onScopeChange,
        children,
    }: {
        scope: unknown;
        onScopeChange?: (scope: DashboardScope) => void;
        children: ReactNode;
    }) => {
        mocks.providerScope = scope;
        mocks.onScopeChange = onScopeChange;
        return children;
    },
}));

import { NewEntityOwnerScope, newEntityOwnerBlock } from './new-entity-owner-scope.js';
import { NewEntityOwner } from './use-new-entity-owner.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KINDS = ['STORE', 'SELLER'] as const;

function renderScope(needsOwner?: boolean) {
    const children = vi.fn(() => null);
    const root = createRoot(window.document.createElement('div'));
    act(() =>
        root.render(
            <NewEntityOwnerScope kinds={KINDS} needsOwner={needsOwner}>
                {children}
            </NewEntityOwnerScope>,
        ),
    );
    act(() => root.unmount());
    return children;
}

// OSS-2005
describe('NewEntityOwnerScope', () => {
    beforeEach(() => {
        mocks.ownerArgs = undefined;
        mocks.providerScope = undefined;
        mocks.isCovered = true;
        mocks.canPickOwner = true;
    });

    it("gives a new record's page its owner, and runs it in the owner's scope", () => {
        mocks.params = { id: 'new' };
        mocks.search = {};
        const children = renderScope();

        expect(mocks.ownerArgs).toEqual({ kinds: KINDS, isNew: true, store: undefined });
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '3' });
        expect(children).toHaveBeenCalledWith(expect.objectContaining({ canPickOwner: true }));
    });

    // Such as a customer group in an installation with one customer pool
    it('asks for no owner when the server finds it', () => {
        mocks.params = { id: 'new' };
        mocks.search = {};
        renderScope(false);

        expect(mocks.ownerArgs).toEqual({ kinds: KINDS, isNew: true, needsOwner: false, store: undefined });
    });

    // OSS-2005 — `/customers/new?store=7` with Store 7 deleted: the page works in the Dashboard's
    // scope instead, so it must not create the record there
    it("can't create a new record while the page's Store is refused or not covered", () => {
        mocks.params = { id: 'new' };
        mocks.search = { store: '7' };
        mocks.isCovered = false;
        const children = renderScope();

        expect(children).toHaveBeenCalledWith(
            expect.objectContaining({
                pageScopeRefused: true,
                isComplete: false,
                ownerInput: undefined,
                createdSearch: undefined,
            }),
        );
    });

    // An administrator who can't pick the owner creates the record in the Dashboard's scope, as
    // without the link
    it("ignores an unavailable Store in the link for an administrator who can't pick the owner", () => {
        mocks.params = { id: 'new' };
        mocks.search = { store: '7' };
        mocks.isCovered = false;
        mocks.canPickOwner = false;
        const children = renderScope();

        expect(children).toHaveBeenCalledWith(
            expect.objectContaining({
                pageScopeRefused: false,
                isComplete: true,
                pageScope: undefined,
                createdSearch: undefined,
            }),
        );
    });

    it('keeps the page of an existing record as it is', () => {
        mocks.params = { id: '4' };
        mocks.search = { store: '7' };
        mocks.isCovered = false;
        const children = renderScope();

        expect(children).toHaveBeenCalledWith(expect.objectContaining({ pageScopeRefused: false }));
    });

    it('opens an existing record in the Store picked on its page', () => {
        mocks.params = { id: '4' };
        mocks.search = { store: 'all' };
        renderScope();
        mocks.onScopeChange?.({ kind: 'STORE', storeId: '5' });

        const { to, search } = mocks.navigate.mock.lastCall![0];
        expect(to).toBe('.');
        expect(search({ store: 'all' })).toEqual({ store: '5' });
    });

    it('keeps the scope of a new record, which its owner sets', () => {
        mocks.params = { id: 'new' };
        mocks.search = {};
        renderScope();

        expect(mocks.onScopeChange).toBeUndefined();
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

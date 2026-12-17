import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    mutate: vi.fn(),
    scope: { kind: 'STORE', storeId: '2' } as Record<string, unknown>,
    requestHeaders: { 'vendure-store': '2' },
}));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: { mutate: mocks.mutate, query: vi.fn(), uploadWithProgress: vi.fn() },
    WITHOUT_SCOPE_HEADERS: {},
}));
// The page's LocalScopeProvider, whose request headers `useScopedApi()` sends
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({
    useLocalScope: () => ({ requestHeaders: mocks.requestHeaders }),
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ scope: mocks.scope }) }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({ usePermissions: () => ({ hasPermissions: () => true }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { setListingStatusDocument } from '@/vdb/graphql/listing.graphql.js';

import { getAllowedListingActions, useSetListingStatus } from './use-set-listing-status.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const allow =
    (...perms: string[]) =>
    (requested: string[]) =>
        requested.some(p => perms.includes(p));

describe('getAllowedListingActions', () => {
    const pendingListing = { status: 'PENDING' as const, storeId: '1', sellerId: '10' };
    const approvedListing = { status: 'APPROVED' as const, storeId: '1', sellerId: '10' };
    const pausedListing = { status: 'PAUSED' as const, storeId: '1', sellerId: '10' };
    const shopListing = { status: 'APPROVED' as const, storeId: '1', sellerId: null };

    it('returns no actions for shop-owned listings or missing scope', () => {
        expect(getAllowedListingActions(shopListing, { kind: 'GLOBAL' }, allow('UpdateListing'))).toEqual([]);
        expect(getAllowedListingActions(pendingListing, undefined, allow('ApproveListing'))).toEqual([]);
    });

    it('allows approving a pending listing in GLOBAL or matching STORE scope with ApproveListing', () => {
        expect(getAllowedListingActions(pendingListing, { kind: 'GLOBAL' }, allow('ApproveListing'))).toEqual(
            ['approve'],
        );
        expect(
            getAllowedListingActions(
                pendingListing,
                { kind: 'STORE', storeId: '1' },
                allow('ApproveListing'),
            ),
        ).toEqual(['approve']);
        expect(
            getAllowedListingActions(
                pendingListing,
                { kind: 'STORE', storeId: '2' },
                allow('ApproveListing'),
            ),
        ).toEqual([]);
        expect(
            getAllowedListingActions(
                pendingListing,
                { kind: 'SELLER', sellerId: '10' },
                allow('ApproveListing', 'UpdateListing'),
            ),
        ).toEqual([]);
        expect(getAllowedListingActions(pendingListing, { kind: 'GLOBAL' }, allow('UpdateListing'))).toEqual(
            [],
        );
    });

    it('allows pausing an approved listing and resuming a paused listing with UpdateListing', () => {
        expect(getAllowedListingActions(approvedListing, { kind: 'GLOBAL' }, allow('UpdateListing'))).toEqual(
            ['pause'],
        );
        expect(
            getAllowedListingActions(
                approvedListing,
                { kind: 'STORE', storeId: '1' },
                allow('UpdateListing'),
            ),
        ).toEqual(['pause']);
        expect(
            getAllowedListingActions(
                approvedListing,
                { kind: 'SELLER', sellerId: '10' },
                allow('UpdateListing'),
            ),
        ).toEqual(['pause']);
        expect(
            getAllowedListingActions(
                approvedListing,
                { kind: 'SELLER', sellerId: '99' },
                allow('UpdateListing'),
            ),
        ).toEqual([]);
        expect(
            getAllowedListingActions(
                pausedListing,
                { kind: 'SELLER', sellerId: '10' },
                allow('UpdateListing'),
            ),
        ).toEqual(['resume']);
        expect(
            getAllowedListingActions(pausedListing, { kind: 'STORE', storeId: '2' }, allow('UpdateListing')),
        ).toEqual([]);
    });
});

// OSS-2005 — the Listings page can show another Store than the Dashboard's
describe('useSetListingStatus', () => {
    it("sends the status in the page's scope, whose Store it checks the actions in", async () => {
        mocks.mutate.mockResolvedValue({ setListingStatus: { id: '7', status: 'APPROVED' } });
        const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
        let hook: ReturnType<typeof useSetListingStatus> | undefined;
        function Probe() {
            hook = useSetListingStatus({ silent: true });
            return null;
        }
        const root = createRoot(document.createElement('div'));
        await act(async () =>
            root.render(
                createElement(
                    QueryClientProvider,
                    { client: new QueryClient() },
                    createElement(I18nProvider, { i18n }, createElement(Probe)),
                ),
            ),
        );
        expect(hook!.getAllowedActions({ status: 'PENDING', storeId: '2', sellerId: '10' })).toEqual([
            'approve',
        ]);
        expect(hook!.getAllowedActions({ status: 'PENDING', storeId: '1', sellerId: '10' })).toEqual([]);

        await act(async () => {
            await hook!.approveAsync('7');
        });
        expect(mocks.mutate).toHaveBeenCalledWith(
            setListingStatusDocument,
            { id: '7', status: 'APPROVED' },
            mocks.requestHeaders,
        );
        await act(async () => root.unmount());
    });
});

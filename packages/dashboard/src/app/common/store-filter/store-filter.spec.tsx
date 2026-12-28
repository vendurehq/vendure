import type { DashboardScope } from '@/vdb/utils/scope.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StoreFilterScope } from './store-filter-scope.js';
import { useStoreFilter } from './use-store-filter.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    outerScope: undefined as any,
    localScope: undefined as any,
    refused: false,
    coverage: { global: true, storeIds: [] as string[], sellerIds: [] as string[] },
    storeCount: 3,
}));
// Inside the provider, the scope is the provider's own, or the outer one when the server refuses it
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: (!mocks.refused && mocks.localScope) || mocks.outerScope,
        coverage: mocks.coverage,
        canUseGlobal: mocks.coverage.global,
    }),
}));
vi.mock('@/vdb/hooks/use-store-count.js', () => ({ useStoreCount: () => mocks.storeCount }));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({ scope, children }: { scope: unknown; children: ReactNode }) => {
        mocks.localScope = scope;
        return children;
    },
}));

const GLOBAL: DashboardScope = { kind: 'GLOBAL' };
const store = (storeId: string): DashboardScope => ({ kind: 'STORE', storeId });

describe('the Store filter of a list', () => {
    let root: ReturnType<typeof createRoot>;
    let filter: ReturnType<typeof useStoreFilter>;
    const onScopeChange = vi.fn();

    function Probe() {
        filter = useStoreFilter();
        return null;
    }

    beforeEach(() => {
        mocks.outerScope = GLOBAL;
        mocks.localScope = undefined;
        mocks.refused = false;
        mocks.coverage = { global: true, storeIds: [], sellerIds: [] };
        mocks.storeCount = 3;
        onScopeChange.mockReset();
        root = createRoot(document.createElement('div'));
    });

    afterEach(() => act(() => root.unmount()));

    /** Renders the list with the Store of its filter. */
    function render(scope?: DashboardScope) {
        act(() =>
            root.render(
                <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                    <StoreFilterScope scope={scope} onScopeChange={onScopeChange}>
                        <Probe />
                    </StoreFilterScope>
                </I18nProvider>,
            ),
        );
        return filter.facetedFilters.storeFilter;
    }

    it('works in the scope of the Dashboard until a Store is picked', () => {
        expect(render()?.control?.value).toBeUndefined();
        expect(mocks.localScope).toBeUndefined();

        filter.facetedFilters.storeFilter.control?.onChange(['2']);
        expect(onScopeChange).toHaveBeenLastCalledWith(store('2'));

        expect(render(store('2'))?.control?.value).toEqual(['2']);
        expect(mocks.localScope).toEqual(store('2'));

        filter.facetedFilters.storeFilter.control?.onChange(undefined);
        expect(onScopeChange).toHaveBeenLastCalledWith(undefined);
    });

    it('filters by "All Stores" when the Dashboard works in one Store', () => {
        mocks.outerScope = store('1');
        expect(render(GLOBAL)?.control?.value).toEqual(['all']);
    });

    it('is no filter when it names the scope of the Dashboard', () => {
        mocks.outerScope = store('1');
        expect(render(store('1'))?.control?.value).toBeUndefined();
        expect(mocks.localScope).toBeUndefined();

        filter.facetedFilters.storeFilter.control?.onChange(['1']);
        expect(onScopeChange).toHaveBeenLastCalledWith(undefined);
    });

    it('shows no filter for a Store which the server refuses', () => {
        mocks.refused = true;
        expect(render(store('9'))?.control?.value).toBeUndefined();
    });

    it('is not offered with one Store, to the administrator of one Store and to a Seller', () => {
        mocks.storeCount = 1;
        expect(render()).toBeUndefined();
        expect(filter.additionalColumns).toEqual({});

        mocks.storeCount = 3;
        mocks.outerScope = store('1');
        mocks.coverage = { global: false, storeIds: ['1'], sellerIds: [] };
        expect(render()).toBeUndefined();

        mocks.outerScope = { kind: 'SELLER', sellerId: '4' };
        expect(render()).toBeUndefined();
    });

    it('can be removed where it is not offered, when a link sets it', () => {
        mocks.storeCount = 1;
        expect(render(store('2'))?.control?.value).toEqual(['2']);
    });

    it('is not sent as a condition of the list', () => {
        render();
        const own = { name: { contains: 'shoe' } };
        const filters = { _and: [{ storeFilter: { in: ['2'] } }, own] };
        expect(filter.transformVariables({ options: { take: 10, filter: filters } })).toEqual({
            options: { take: 10, filter: { _and: [own] } },
        });
    });
});

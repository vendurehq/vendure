import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parse } from 'graphql';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiQuery = vi.hoisted(() => vi.fn());
const localScope = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: apiQuery } }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => localScope.value }));

import { RelationSelectorConfig, useRelationSelector } from './relation-selector.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const config: RelationSelectorConfig = {
    listQuery: parse(
        'query GetPromotions($options: PromotionListOptions) { promotions(options: $options) { items { id name } totalItems } }',
    ),
    idKey: 'id',
    labelKey: 'name',
};
const storeTwo = { 'vendure-store': '2' };

/** Renders a selector with the config, and returns the query client and its item lookup by ID. */
async function renderSelector(selectorConfig: RelationSelectorConfig) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let fetchItemsByIds: ((ids: string[]) => Promise<unknown[]>) | undefined;
    function Probe() {
        fetchItemsByIds = useRelationSelector(selectorConfig).fetchItemsByIds;
        return null;
    }
    const root = createRoot(window.document.createElement('div'));
    await act(async () =>
        root.render(
            <QueryClientProvider client={queryClient}>
                <Probe />
            </QueryClientProvider>,
        ),
    );
    await act(async () => fetchItemsByIds!(['7']));
    act(() => root.unmount());
    return queryClient;
}

// OSS-2005 — a selector on a page with its own scope, such as the coupon codes of an order, lists
// the items of the page's Store
describe('useRelationSelector()', () => {
    beforeEach(() => {
        apiQuery.mockReset().mockResolvedValue({ promotions: { items: [], totalItems: 0 } });
    });

    it("lists and looks up the items in the page's scope", async () => {
        localScope.value = { requestHeaders: storeTwo, queryKey: 'local-scope:STORE:2::' };

        const queryClient = await renderSelector(config);

        expect(apiQuery.mock.calls.map(([, , headers]) => headers)).toEqual([storeTwo, storeTwo]);
        const [query] = queryClient.getQueryCache().findAll({ queryKey: ['relationSelector'] });
        expect(query.queryKey).toContain(storeTwo);
    });

    it('uses the headers of its config over the page scope', async () => {
        localScope.value = { requestHeaders: storeTwo, queryKey: 'local-scope:STORE:2::' };
        const storeThree = { 'vendure-store': '3' };

        await renderSelector({ ...config, headers: storeThree });

        expect(apiQuery.mock.calls.map(([, , headers]) => headers)).toEqual([storeThree, storeThree]);
    });

    it("uses the Dashboard's scope outside a page scope", async () => {
        localScope.value = undefined;

        await renderSelector(config);

        expect(apiQuery.mock.calls.map(([, , headers]) => headers)).toEqual([undefined, undefined]);
    });
});

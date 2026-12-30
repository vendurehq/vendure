import type { FakeResponse } from './network.js';

/**
 * The orders of the Stores on Home, for `network.fake('HomeStoreSummaries', …)`. The e2e server has
 * no DashboardPlugin, which answers this query.
 */
export const fakeStoreSummaries: FakeResponse = ({ input }) => {
    const storeIds: string[] = input.storeIds ?? [];
    return {
        dashboardStoreSummaries: storeIds.map((id, index) => ({
            store: { id, code: id, defaultMarket: { id, currencyCode: 'USD' } },
            orderCount: index + 1,
            revenue: [{ currencyCode: 'USD', totalWithTax: (index + 1) * 120000 }],
        })),
    };
};

import { describe, expect, it, vi } from 'vitest';

const loaders = vi.hoisted(
    () => new Map<string, { localScope?: (location: { search: Record<string, unknown> }) => unknown }>(),
);

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal()),
    createFileRoute: () => (options: object) => ({ options }),
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));
vi.mock('@/vdb/framework/page/detail-page-route-loader.js', () => ({
    detailPageRouteLoader: (options: { pageId: string }) => {
        loaders.set(options.pageId, options);
        return vi.fn();
    },
}));

import { Route as AssetRoute } from '../../routes/_authenticated/_assets/assets_.$id.js';
import { Route as CustomerGroupRoute } from '../../routes/_authenticated/_customer-groups/customer-groups_.$id.js';
import { Route as FacetValueRoute } from '../../routes/_authenticated/_facets/facets_.$facetId.values_.$id.js';
import { Route as FacetRoute } from '../../routes/_authenticated/_facets/facets_.$id.js';
import { Route as OptionRoute } from '../../routes/_authenticated/_option-groups/option-groups_.$groupId.options_.$id.js';
import { Route as OptionGroupRoute } from '../../routes/_authenticated/_option-groups/option-groups_.$id.js';
import { Route as PaymentMethodRoute } from '../../routes/_authenticated/_payment-methods/payment-methods_.$id.js';
import { Route as PriceListRoute } from '../../routes/_authenticated/_price-lists/price-lists_.$id.js';
import { Route as PromotionRoute } from '../../routes/_authenticated/_promotions/promotions_.$id.js';
import { Route as ShippingMethodRoute } from '../../routes/_authenticated/_shipping-methods/shipping-methods_.$id.js';
import { Route as StockLocationRoute } from '../../routes/_authenticated/_stock-locations/stock-locations_.$id.js';
import { Route as TaxRateRoute } from '../../routes/_authenticated/_tax-rates/tax-rates_.$id.js';

const optionsOf = (route: unknown) => (route as { options: Record<string, any> }).options;

const routes: Array<[string, unknown]> = [
    ['promotion-detail', PromotionRoute],
    ['shipping-method-detail', ShippingMethodRoute],
    ['stock-location-detail', StockLocationRoute],
    ['tax-rate-detail', TaxRateRoute],
    ['payment-method-detail', PaymentMethodRoute],
    ['price-list-detail', PriceListRoute],
    ['customer-group-detail', CustomerGroupRoute],
    ['asset-detail', AssetRoute],
    ['facet-detail', FacetRoute],
    ['facet-value-detail', FacetValueRoute],
];
// These load their record with a loader of their own: see load-option-page-location.spec.ts
const routesWithOwnLoader: Array<[string, unknown]> = [
    ['option-group-detail', OptionGroupRoute],
    ['option-group-option-detail', OptionRoute],
];

// OSS-2005 — a record created in another Store than the Dashboard's opens in that Store
describe('the route of a record in a Store', () => {
    it.each([...routes, ...routesWithOwnLoader])('%s keeps the Store of its link', (_pageId, route) => {
        const options = optionsOf(route);
        expect(options.validateSearch({ store: 2 })).toEqual({ store: '2' });
        expect(options.validateSearch({})).toEqual({});
        expect(options.loaderDeps({ search: { store: '2' } })).toEqual({ store: '2' });
    });

    describe.each(routes)('%s', pageId => {
        it.each([
            [{ store: 2 }, { kind: 'STORE', storeId: '2' }],
            [{ store: 'all' }, { kind: 'GLOBAL' }],
            [{}, undefined],
        ])('loads the record in the scope of %o', (search, scope) => {
            expect(loaders.get(pageId)?.localScope?.({ search })).toEqual(scope);
        });
    });
});

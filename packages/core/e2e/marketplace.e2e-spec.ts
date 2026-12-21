import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    LanguageCode,
    ListingStatus,
    OwnerKind,
    Permission,
    PriceListEntryType,
    StoreListingStatus,
    SortOrder,
} from '@vendure/common/lib/generated-types';
import {
    Buyer,
    ConfigService,
    DefaultOfferSelectionStrategy,
    defaultShippingCalculator,
    defaultShippingEligibilityChecker,
    defaultTaxCountryCode,
    DefaultTaxZoneStrategy,
    EventBus,
    Injector,
    Listing,
    ListingStatus as ListingEntityStatus,
    ListingEvent,
    Market,
    mergeConfig,
    OfferSelectionStrategy,
    Order,
    OrderLine,
    OrderSellerStrategy,
    OrderService,
    OrderSplitter,
    PriceListEntry,
    ProductVariant,
    ProductVariantOffer,
    RequestContext,
    RequestContextService,
    ShippingCalculator,
    StockLevel,
    StockLevelService,
    StockLocationService,
    TaxOrigin,
    TaxRateService,
    TransactionalConnection,
    User,
    Zone,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import { MultivendorSellerStrategy } from 'dev-server/example-plugins/multivendor-plugin/config/mv-order-seller-strategy';
import { multivendorShippingEligibilityChecker } from 'dev-server/example-plugins/multivendor-plugin/config/mv-shipping-eligibility-checker';
import { MULTIVENDOR_PLUGIN_OPTIONS } from 'dev-server/example-plugins/multivendor-plugin/constants';
import gql from 'graphql-tag';
import { createRequire } from 'node:module';
import path from 'path';
import { In, IsNull } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    createAdministratorDocument,
    createCustomerDocument,
    createProductVariantsDocument,
    createRoleDocument,
    createTaxRateDocument,
    deleteShippingMethodDocument,
    getCountryListDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument } from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import {
    createListingDocument,
    createSellerDocument,
    MARKETPLACE_PRICES,
    MarketplaceFixture,
    setListingStatusDocument,
    setUpMarketplace,
} from './utils/marketplace-fixture';
import { upsertPriceListEntries } from './utils/price-list-entries';
import { storeScope } from './utils/role-scope';

// Internal, so not in the public exports. Required by Node, as @vendure/core is, so that it is
// the same class which the server registered.
const requireCore = createRequire(import.meta.url);
const { BasePriceService } = requireCore('@vendure/core/dist/service/helpers/price-list/base-price.service');

/** Runs the operation, and fails unless it throws an error containing the message */
async function expectThrows(operation: () => Promise<unknown>, message: string): Promise<void> {
    await assertThrowsWithMessage(operation, message)();
}

function requireItem<T>(item: T | null | undefined): T {
    if (item == null) {
        throw new Error('Expected an item');
    }
    return item;
}

const listingsDocument = graphql(`
    query MarketplaceListings($options: ListingListOptions) {
        listings(options: $options) {
            totalItems
            items {
                id
                storeId
                store {
                    id
                }
                sellerId
                status
                productVariant {
                    id
                    sku
                }
                seller {
                    id
                    name
                }
            }
        }
    }
`);

// Untyped: the Listing custom fields exist only in this suite's config
const listingCustomFieldsDocument = gql`
    query MarketplaceListingCustomFields($id: ID!) {
        listing(id: $id) {
            id
            customFields {
                sellerSku
            }
        }
    }
`;

const createCustomerPoolDocument = graphql(`
    mutation MarketplaceCreateCustomerPool($input: CreateCustomerPoolInput!) {
        createCustomerPool(input: $input) {
            id
        }
    }
`);

const storeDefaultSalesChannelDocument = graphql(`
    query MarketplaceStoreDefaultSalesChannel($id: ID!) {
        store(id: $id) {
            id
            defaultSalesChannel {
                id
            }
        }
    }
`);

const createOwnedProductDocument = graphql(`
    mutation MarketplaceCreateOwnedProduct($input: CreateProductInput!) {
        createProduct(input: $input) {
            id
            owner {
                kind
                storeId
                sellerId
            }
        }
    }
`);

// A global context has no currency, so the shared ProductVariant fragment cannot be read there
const createLeanProductVariantsDocument = graphql(`
    mutation MarketplaceCreateLeanProductVariants($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            id
        }
    }
`);

const updateLeanProductDocument = graphql(`
    mutation MarketplaceUpdateLeanProduct($input: UpdateProductInput!) {
        updateProduct(input: $input) {
            id
        }
    }
`);

const updateProductEnabledDocument = graphql(`
    mutation MarketplaceUpdateProductEnabled($input: UpdateProductInput!) {
        updateProduct(input: $input) {
            id
            enabledInChannel
        }
    }
`);

const createOptionGroupDocument = graphql(`
    mutation MarketplaceCreateOptionGroup($input: CreateProductOptionGroupInput!) {
        createProductOptionGroup(input: $input) {
            id
            owner {
                kind
                sellerId
            }
        }
    }
`);

const stockLocationDocument = graphql(`
    query MarketplaceStockLocation($id: ID!) {
        stockLocation(id: $id) {
            id
            name
            owner {
                kind
                storeId
                sellerId
            }
        }
    }
`);

const updateStockLocationDocument = graphql(`
    mutation MarketplaceUpdateStockLocation($input: UpdateStockLocationInput!) {
        updateStockLocation(input: $input) {
            id
        }
    }
`);

const deleteStockLocationDocument = graphql(`
    mutation MarketplaceDeleteStockLocation($input: DeleteStockLocationInput!) {
        deleteStockLocation(input: $input) {
            result
        }
    }
`);

const createStockLocationDocument = graphql(`
    mutation MarketplaceCreateStockLocationOwned($input: CreateStockLocationInput!) {
        createStockLocation(input: $input) {
            id
        }
    }
`);

const createPriceListDocument = graphql(`
    mutation MarketplaceCreateList($input: CreatePriceListInput!) {
        createPriceList(input: $input) {
            id
            isBase
            owner {
                kind
                sellerId
            }
        }
    }
`);

const priceListEntriesDocument = graphql(`
    query MarketplaceEntries($priceListId: ID!) {
        priceListEntries(priceListId: $priceListId) {
            items {
                productVariantId
                price
            }
        }
    }
`);

const adminVariantOffersDocument = graphql(`
    query MarketplaceAdminVariantOffers($id: ID!) {
        productVariant(id: $id) {
            id
            offers {
                sellerId
                buyerPrice {
                    priceWithTax
                }
            }
        }
    }
`);

const shopOffersDocument = shopGraphql(`
    query MarketplaceShopOffers($id: ID!) {
        product(id: $id) {
            id
            variants {
                id
                price
                priceWithTax
                defaultOffer {
                    sellerId
                    priceWithTax
                    buyerPrice {
                        priceWithTax
                    }
                }
                offers {
                    sellerId
                    listingId
                    priceWithTax
                    stockLevel
                    purchasable {
                        isPurchasable
                        reason
                    }
                    buyerPrice {
                        priceWithTax
                    }
                }
            }
        }
    }
`);

const shopBuyerPriceDocument = shopGraphql(`
    query MarketplaceBuyerPrice($productVariantId: ID!, $sellerId: ID) {
        buyerPrice(productVariantId: $productVariantId, sellerId: $sellerId) {
            priceWithTax
        }
    }
`);

const adminVariantPriceDocument = graphql(`
    query MarketplaceAdminVariantPrice($id: ID!) {
        productVariant(id: $id) {
            id
            priceWithTax
        }
    }
`);

const shopProductDocument = shopGraphql(`
    query MarketplaceShopProduct($id: ID!) {
        product(id: $id) {
            id
            variants {
                id
                priceWithTax
            }
        }
    }
`);

const shopProductListDocument = shopGraphql(`
    query MarketplaceShopProductList($options: ProductListOptions) {
        products(options: $options) {
            items {
                id
            }
            totalItems
        }
    }
`);

const setProductsStoreListingDocument = graphql(`
    mutation MarketplaceSetProductsStoreListing($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`);

const setProductVariantsStoreListingDocument = graphql(`
    mutation MarketplaceSetVariantsStoreListing($input: SetProductVariantsStoreListingInput!) {
        setProductVariantsStoreListing(input: $input) {
            productVariantId
        }
    }
`);

const adminProductDocument = graphql(`
    query MarketplaceAdminProduct($id: ID!) {
        product(id: $id) {
            id
            variants {
                id
                storeIds
            }
        }
    }
`);

const shopProductBySlugDocument = shopGraphql(`
    query MarketplaceShopProductBySlug($slug: String!) {
        product(slug: $slug) {
            id
        }
    }
`);

// The RFC's section 7 example "Marketplace with the shop's own stock", built by marketplace-fixture.ts.
// Each later step of the Seller work adds a describe block here.
/**
 * A "shop first" OfferSelectionStrategy, as a plugin would configure it: the shop's own offer
 * whenever it has one. Off by default, so that the other tests see the default strategy.
 */
class ShopFirstOfferSelectionStrategy implements OfferSelectionStrategy {
    shopFirst = false;
    private defaultStrategy = new DefaultOfferSelectionStrategy();

    selectOffer(
        ctx: RequestContext,
        variant: ProductVariant,
        offers: ProductVariantOffer[],
        buyer?: Buyer,
    ): ProductVariantOffer | undefined {
        const shopOffer = offers.find(offer => offer.sellerId == null && offer.priceWithTax != null);
        if (this.shopFirst && shopOffer) {
            return shopOffer;
        }
        return this.defaultStrategy.selectOffer(ctx, variant, offers, buyer);
    }
}

const offerSelection = new ShopFirstOfferSelectionStrategy();

/**
 * Taxes a Seller's lines at the rates of the Seller's tax origin, and the shop's as the default
 * strategy does. It records the origins it receives.
 */
class SellerOriginTaxZoneStrategy extends DefaultTaxZoneStrategy {
    origins: TaxOrigin[] = [];

    determineTaxCountryCode(
        ctx: RequestContext,
        market: Market,
        activeTaxZone: Zone,
        order?: Order,
        origin?: TaxOrigin,
    ): string | undefined {
        if (origin) {
            this.origins.push(origin);
            return origin.countryCode;
        }
        return defaultTaxCountryCode(market, activeTaxZone, order);
    }
}

const taxZoneStrategy = new SellerOriginTaxZoneStrategy();

let originTaxRateService: TaxRateService;

/**
 * Taxes the shipping of a Seller's method from the Seller's tax origin, as the ShippingCalculator
 * docs show. A Store's method gets no origin, and is taxed at the configured rate. The price is net,
 * so the rate shows in `priceWithTax`. Like the suite's TaxZoneStrategy, it keeps the Market's
 * default tax Zone and takes the country from the origin.
 */
const originRateShippingCalculator = new ShippingCalculator({
    code: 'origin-rate-calculator',
    description: [{ languageCode: LanguageCode.en, value: 'Taxed from the Seller origin' }],
    args: {
        rate: { type: 'int' },
        taxRate: { type: 'int' },
        taxCategoryId: { type: 'ID' },
    },
    init: injector => {
        originTaxRateService = injector.get(TaxRateService);
    },
    calculate: async (ctx, order, args, method, origin) => {
        const market = ctx.requireMarket();
        const originRate =
            origin?.countryCode && market.defaultTaxZoneId != null
                ? await originTaxRateService.findApplicableTaxRate(
                      ctx,
                      { countryCode: origin.countryCode, zone: market.defaultTaxZoneId },
                      args.taxCategoryId,
                  )
                : undefined;
        return { price: args.rate, priceIncludesTax: false, taxRate: originRate?.value ?? args.taxRate };
    },
});

const sellerTaxOriginDocument = graphql(`
    query MarketplaceSellerTaxOrigin($id: ID!) {
        seller(id: $id) {
            id
            countryCode
            taxOrigins {
                market {
                    id
                }
                countryCode
            }
        }
    }
`);

const updateSellerTaxOriginDocument = graphql(`
    mutation MarketplaceUpdateSellerTaxOrigin($input: UpdateSellerInput!) {
        updateSeller(input: $input) {
            id
            countryCode
            taxOrigins {
                market {
                    id
                }
                countryCode
            }
        }
    }
`);

const variantTaxCategoryDocument = graphql(`
    query MarketplaceVariantTaxCategory($id: ID!) {
        productVariant(id: $id) {
            id
            taxCategory {
                id
            }
        }
    }
`);

const activeOrderTaxDocument = shopGraphql(`
    query MarketplaceActiveOrderTax {
        activeOrder {
            id
            lines {
                sellerId
                unitPrice
                taxRate
            }
        }
    }
`);

const createPromotionDocument = graphql(`
    mutation MarketplaceCreatePromotion($input: CreatePromotionInput!) {
        createPromotion(input: $input) {
            __typename
            ... on Promotion {
                id
                owner {
                    kind
                    sellerId
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const updatePromotionDocument = graphql(`
    mutation MarketplaceUpdatePromotion($input: UpdatePromotionInput!) {
        updatePromotion(input: $input) {
            __typename
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const deletePromotionDocument = graphql(`
    mutation MarketplaceDeletePromotion($id: ID!) {
        deletePromotion(id: $id) {
            result
        }
    }
`);

const createShippingMethodDocument = graphql(`
    mutation MarketplaceCreateShippingMethod($input: CreateShippingMethodInput!) {
        createShippingMethod(input: $input) {
            id
            code
        }
    }
`);

const updateShippingMethodDocument = graphql(`
    mutation MarketplaceUpdateShippingMethod($input: UpdateShippingMethodInput!) {
        updateShippingMethod(input: $input) {
            id
            availableToSellers
        }
    }
`);

const adminOrderDiscountsDocument = graphql(`
    query MarketplaceOrderDiscounts($id: ID!) {
        order(id: $id) {
            id
            lines {
                sellerId
                unitPriceWithTax
                discounts {
                    description
                    amountWithTax
                    funder {
                        kind
                        storeId
                        sellerId
                    }
                }
            }
        }
    }
`);

const shopOrderDiscountsDocument = shopGraphql(`
    query MarketplaceActiveOrderDiscounts {
        activeOrder {
            id
            totalWithTax
            discounts {
                description
                amountWithTax
            }
            lines {
                sellerId
                quantity
                linePriceWithTax
                discountedLinePriceWithTax
            }
        }
    }
`);

const shopEligibleShippingMethodsDocument = shopGraphql(`
    query MarketplaceEligibleShippingMethods {
        eligibleShippingMethods {
            id
            code
            priceWithTax
        }
    }
`);

const shopSetShippingMethodDocument = shopGraphql(`
    mutation MarketplaceSetShippingMethod($shippingMethods: [ShippingMethodSelectionInput!]!) {
        setOrderShippingMethod(shippingMethods: $shippingMethods) {
            __typename
            ... on Order {
                id
                shippingWithTax
                shippingLines {
                    priceWithTax
                    shippingMethod {
                        code
                    }
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const shopApplyCouponCodeDocument = shopGraphql(`
    mutation MarketplaceApplyCouponCode($couponCode: String!) {
        applyCouponCode(couponCode: $couponCode) {
            __typename
            ... on Order {
                couponCodes
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

/** A flat-rate ShippingMethod, eligible for any order of the lines it ships */
function flatRateShippingMethod(code: string, rate: number) {
    return {
        code,
        fulfillmentHandler: 'manual-fulfillment',
        checker: {
            code: 'default-shipping-eligibility-checker',
            arguments: [{ name: 'orderMinimum', value: '0' }],
        },
        calculator: {
            code: 'default-shipping-calculator',
            arguments: [
                { name: 'rate', value: String(rate) },
                { name: 'includesTax', value: 'include' },
                { name: 'taxRate', value: '0' },
            ],
        },
        translations: [{ languageCode: LanguageCode.en, name: code, description: '' }],
    };
}

/** "€10 off over €50": a minimum of 5000 with tax and a fixed order discount of 1000 */
function tenOffOverFifty(name: string, owner?: { kind: OwnerKind; sellerId?: string; storeId?: string }) {
    return {
        ...(owner ? { owner } : {}),
        enabled: true,
        translations: [{ languageCode: LanguageCode.en, name, description: '' }],
        conditions: [
            {
                code: 'minimum_order_amount',
                arguments: [
                    { name: 'amount', value: '5000' },
                    { name: 'taxInclusive', value: 'true' },
                ],
            },
        ],
        actions: [{ code: 'order_fixed_discount', arguments: [{ name: 'discount', value: '1000' }] }],
    };
}

const activeOrderPricesDocument = shopGraphql(`
    query MarketplaceActiveOrderPrices {
        activeOrder {
            id
            lines {
                id
                unitPriceWithTax
            }
        }
    }
`);

describe('Marketplace', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            catalogOptions: { offerSelectionStrategy: offerSelection },
            taxOptions: { taxZoneStrategy },
            // The multivendor example plugin's checker, for its block below
            shippingOptions: {
                shippingEligibilityCheckers: [
                    defaultShippingEligibilityChecker,
                    multivendorShippingEligibilityChecker,
                ],
                shippingCalculators: [defaultShippingCalculator, originRateShippingCalculator],
            },
            customFields: {
                Listing: [{ name: 'sellerSku', type: 'string' }],
                ProductVariant: [{ name: 'storeNote', type: 'string', scope: 'store' }],
            },
        }),
    );
    let m: MarketplaceFixture;
    const events: ListingEvent[] = [];

    const numericId = (id: string) => Number(id.replace('T_', ''));

    function asStore(token: string) {
        adminClient.setSalesChannelToken(token);
        shopClient.setSalesChannelToken(token);
    }

    async function defaultSalesChannelIdOf(storeId: string) {
        const { store } = await adminClient.query(storeDefaultSalesChannelDocument, { id: storeId });
        return store!.defaultSalesChannel.id;
    }

    /** Admin API requests in a global context, and Shop API requests to the default SalesChannel. */
    function asGlobal() {
        adminClient.setSalesChannelToken(null);
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }

    async function asStoreAdmin(email: string, permissions: Permission[], storeId: string) {
        asGlobal();
        await adminClient.asSuperAdmin();
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: { code: `role-${email}`, description: email, permissions },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Store',
                lastName: 'Admin',
                emailAddress: email,
                password: 'test',
                roleAssignments: [{ roleId: createRole.id, scope: storeScope(storeId) }],
            },
        });
        await adminClient.asUserWithCredentials(email, 'test');
    }

    async function listingsOf(sellerId: string) {
        const { listings } = await adminClient.query(listingsDocument, {
            options: { filter: { sellerId: { eq: sellerId } }, sort: { id: SortOrder.ASC } },
        });
        return listings.items;
    }

    // The events are published after the mutation's transaction commits.
    async function eventsFor(variantId: string, count: number) {
        const matching = () =>
            events.filter(e => String(e.productVariant.id) === String(numericId(variantId)) && e.seller);
        const deadline = Date.now() + 5000;
        while (matching().length < count && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        return matching().map(e => ({
            store: String(e.store.id),
            seller: e.seller?.name,
            status: e.status,
        }));
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        server.app
            .get(EventBus)
            .ofType(ListingEvent)
            .subscribe(event => events.push(event));
        await adminClient.asSuperAdmin();
        m = await setUpMarketplace(adminClient);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('listings', () => {
        it('a Seller Listing is created PENDING and approved per Store, with events naming the Seller', async () => {
            asStore(m.megaMart.token);
            const items = await listingsOf(m.acme.id);
            expect(items).toEqual([
                expect.objectContaining({
                    id: m.acme.kettleListingId,
                    storeId: m.megaMart.id,
                    store: { id: m.megaMart.id },
                    status: ListingStatus.APPROVED,
                    productVariant: { id: m.kettle.variantId, sku: 'KETTLE' },
                    seller: { id: m.acme.id, name: 'Acme' },
                }),
            ]);
            expect((await eventsFor(m.kettle.variantId, 4)).filter(e => e.seller === 'Acme')).toEqual([
                {
                    store: String(numericId(m.megaMart.id)),
                    seller: 'Acme',
                    status: { before: null, after: ListingStatus.PENDING },
                },
                {
                    store: String(numericId(m.megaMart.id)),
                    seller: 'Acme',
                    status: { before: ListingStatus.PENDING, after: ListingStatus.APPROVED },
                },
            ]);
        });

        it('a Store context reads the Listings of its own Store only', async () => {
            asStore(m.megaMart.token);
            const { listings } = await adminClient.query(listingsDocument, {
                options: { filter: { sellerId: { isNull: false } } },
            });
            expect(listings.items.map(l => l.seller?.name ?? '').sort((a, b) => a.localeCompare(b))).toEqual([
                'Acme',
                'Bolt',
            ]);
            asStore(m.outlet.token);
            const { listings: outletListings } = await adminClient.query(listingsDocument, {});
            expect(outletListings.totalItems).toBe(0);
        });

        it('a seller in two Stores is approved in one and pending in the other', async () => {
            asGlobal();
            const { createListing } = await adminClient.query(createListingDocument, {
                input: { productVariantId: m.kettle.variantId, storeId: m.outlet.id, sellerId: m.acme.id },
            });
            expect(createListing.status).toBe(ListingStatus.PENDING);
            const statuses = (await listingsOf(m.acme.id)).map(l => [l.storeId, l.status]);
            expect(statuses).toEqual([
                [m.megaMart.id, ListingStatus.APPROVED],
                [m.outlet.id, ListingStatus.PENDING],
            ]);
        });

        it('a Seller Listing alone does not put a variant on sale for the shop', async () => {
            // The Outlet lists only global products it selects, and has not selected the kettle
            asStore(m.outlet.token);
            const { product } = await shopClient.query(shopProductDocument, { id: m.kettle.productId });
            expect(product?.variants ?? []).toEqual([]);
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: m.kettle.variantId,
                quantity: 1,
            });
            expect(addItemToOrder).toEqual(expect.objectContaining({ errorCode: expect.any(String) }));
            // MegaMart's shop still sells its own offer at its own price, next to the Sellers' offers
            asStore(m.megaMart.token);
            const { product: megaMartProduct } = await shopClient.query(shopOffersDocument, {
                id: m.kettle.productId,
            });
            const shopOffer = requireItem(megaMartProduct?.variants[0]).offers.find(o => o.sellerId == null);
            expect(shopOffer?.priceWithTax).toBe(MARKETPLACE_PRICES.shop);
        });

        it('approving needs ApproveListing in the Listing Store', async () => {
            asGlobal();
            const outletListing = requireItem(
                (await listingsOf(m.acme.id)).find(l => l.storeId === m.outlet.id),
            );
            await asStoreAdmin('approver@megamart.test', [Permission.ApproveListing], m.megaMart.id);
            asStore(m.megaMart.token);
            // The Outlet's Listing can't be read from MegaMart
            await expectThrows(
                () =>
                    adminClient.query(setListingStatusDocument, {
                        id: outletListing.id,
                        status: ListingStatus.APPROVED,
                    }),
                'No Listing with the id',
            );
            await asStoreAdmin('approver@outlet.test', [Permission.ApproveListing], m.outlet.id);
            asStore(m.outlet.token);
            const { setListingStatus } = await adminClient.query(setListingStatusDocument, {
                id: outletListing.id,
                status: ListingStatus.APPROVED,
            });
            expect(setListingStatus.status).toBe(ListingStatus.APPROVED);
        });

        it('UpdateListing pauses and resumes an approved Listing, but does not approve', async () => {
            await asStoreAdmin('updater@megamart.test', [Permission.UpdateListing], m.megaMart.id);
            asStore(m.megaMart.token);
            const { setListingStatus: paused } = await adminClient.query(setListingStatusDocument, {
                id: m.bolt.kettleListingId,
                status: ListingStatus.PAUSED,
            });
            expect(paused.status).toBe(ListingStatus.PAUSED);
            const { setListingStatus: resumed } = await adminClient.query(setListingStatusDocument, {
                id: m.bolt.kettleListingId,
                status: ListingStatus.APPROVED,
            });
            expect(resumed.status).toBe(ListingStatus.APPROVED);
            await expectThrows(
                () =>
                    adminClient.query(setListingStatusDocument, {
                        id: m.bolt.kettleListingId,
                        status: ListingStatus.PENDING,
                    }),
                'You are not currently authorized to perform this action',
            );
        });

        it('the shop own Listing is not set with setListingStatus', async () => {
            asStore(m.megaMart.token);
            await adminClient.asSuperAdmin();
            const shopListing = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Listing)
                .findOneByOrFail({
                    productVariantId: numericId(m.kettle.variantId),
                    storeId: numericId(m.megaMart.id),
                    sellerId: IsNull(),
                });
            await expectThrows(
                () =>
                    adminClient.query(setListingStatusDocument, {
                        id: `T_${shopListing.id}`,
                        status: ListingStatus.PAUSED,
                    }),
                "The shop's own Listing is set with the ProductVariant's enabledInChannel",
            );
        });

        it('a Listing is unique per variant, Store and Seller, also with no Seller', async () => {
            asGlobal();
            await expectThrows(
                () =>
                    adminClient.query(createListingDocument, {
                        input: {
                            productVariantId: m.kettle.variantId,
                            storeId: m.megaMart.id,
                            sellerId: m.acme.id,
                        },
                    }),
                'The Seller already has a Listing of the ProductVariant',
            );
            const repository = server.app.get(TransactionalConnection).rawConnection.getRepository(Listing);
            const insert = (sellerId: number | null) =>
                repository.insert({
                    productVariantId: numericId(m.kettle.variantId),
                    storeId: numericId(m.megaMart.id),
                    sellerId,
                    status: ListingEntityStatus.APPROVED,
                });
            await expect(insert(numericId(m.acme.id))).rejects.toThrow();
            await expect(insert(null)).rejects.toThrow();
        });

        it("a Seller can't list another Seller's Product", async () => {
            asGlobal();
            const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                input: {
                    owner: { kind: OwnerKind.SELLER, sellerId: m.bolt.id },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Bolt Mug',
                            slug: 'bolt-mug',
                            description: '',
                        },
                    ],
                },
            });
            const { createProductVariants } = await adminClient.query(createLeanProductVariantsDocument, {
                input: [
                    {
                        productId: createProduct.id,
                        sku: 'BOLT-MUG',
                        translations: [{ languageCode: LanguageCode.en, name: 'Bolt Mug' }],
                    },
                ],
            });
            await expectThrows(
                () =>
                    adminClient.query(createListingDocument, {
                        input: {
                            productVariantId: requireItem(createProductVariants[0]).id,
                            storeId: m.megaMart.id,
                            sellerId: m.acme.id,
                        },
                    }),
                'belongs to another Store or Seller',
            );
        });

        it('a Listing has its own custom fields, apart from the Store values of the variant', async () => {
            asGlobal();
            const { createListing } = await adminClient.query(createListingDocument, {
                input: {
                    productVariantId: m.kettle.variantId,
                    storeId: m.outlet.id,
                    sellerId: m.bolt.id,
                    customFields: { sellerSku: 'BOLT-K1' },
                },
            });
            asStore(m.megaMart.token);
            await adminClient.query(updateProductVariantsDocument, {
                input: [{ id: m.kettle.variantId, customFields: { storeNote: 'aisle 4' } }],
            });
            asGlobal();
            const { listing } = await adminClient.query<{ listing: { customFields: unknown } | null }>(
                listingCustomFieldsDocument,
                { id: createListing.id },
            );
            expect(listing?.customFields).toEqual({ sellerSku: 'BOLT-K1' });
            const rows = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Listing)
                .findBy({
                    productVariantId: numericId(m.kettle.variantId),
                    storeId: numericId(m.megaMart.id),
                });
            const shopRow = rows.find(row => row.sellerId == null);
            expect(shopRow?.customFields).toMatchObject({ storeNote: 'aisle 4', sellerSku: null });
        });
    });

    describe('Seller owners', () => {
        let toaster: { productId: string; variantId: string };

        /** The shop's rows of the variant in MegaMart: its Listing, and its MegaMart base prices */
        async function shopRowsInMegaMart(variantId: string) {
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const storeId = numericId(m.megaMart.id);
            const productVariantId = numericId(variantId);
            const listings = await connection
                .getRepository(Listing)
                .find({ where: { productVariantId, storeId, sellerId: IsNull() } });
            const prices = await connection
                .getRepository(PriceListEntry)
                .createQueryBuilder('entry')
                .innerJoin('entry.priceList', 'list')
                .where('entry.productVariantId = :productVariantId', { productVariantId })
                .andWhere('list.ownerStoreId = :storeId', { storeId })
                .getMany();
            return { listings: listings.length, prices: prices.length };
        }

        it('a global admin creates a Product owned by a Seller, which the shop does not sell', async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
            const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                input: {
                    owner: { kind: OwnerKind.SELLER, sellerId: m.acme.id },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Acme Toaster',
                            slug: 'acme-toaster',
                            description: '',
                        },
                    ],
                },
            });
            expect(createProduct.owner).toEqual({
                kind: OwnerKind.SELLER,
                storeId: null,
                sellerId: m.acme.id,
            });
            // Until it has an approved Listing, the default Store cannot even see the Product, so it cannot enable it
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            try {
                await expectThrows(
                    () =>
                        adminClient.query(updateProductEnabledDocument, {
                            input: { id: createProduct.id, enabledInChannel: true },
                        }),
                    'No Product with the id',
                );
            } finally {
                adminClient.setSalesChannelToken(null);
            }
            // Its base price is written to the Seller's base list in the currency
            const { createProductVariants } = await adminClient.query(createLeanProductVariantsDocument, {
                input: [
                    {
                        productId: createProduct.id,
                        sku: 'ACME-TOASTER',
                        translations: [{ languageCode: LanguageCode.en, name: 'Acme Toaster' }],
                        prices: [{ currencyCode: CurrencyCode.EUR, price: 4500 }],
                    },
                ],
            });
            const { priceListEntries } = await adminClient.query(priceListEntriesDocument, {
                priceListId: m.acme.baseListId,
            });
            expect(priceListEntries.items).toContainEqual({
                productVariantId: requireItem(createProductVariants[0]).id,
                price: 4500,
            });
            const { product } = await shopClient.query(shopProductDocument, { id: createProduct.id });
            expect(product?.variants ?? []).toEqual([]);
            toaster = {
                productId: createProduct.id,
                variantId: requireItem(createProductVariants[0]).id,
            };
        });

        it("a Seller's Product is not assigned to a Store, so the shop gets no price or Listing there", async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
            await expectThrows(
                () =>
                    adminClient.query(setProductsStoreListingDocument, {
                        input: {
                            productIds: [toaster.productId],
                            storeIds: [m.megaMart.id],
                            status: StoreListingStatus.LISTED,
                        },
                    }),
                'A Seller-owned entity cannot be added to a Store',
            );
            await expectThrows(
                () =>
                    adminClient.query(setProductVariantsStoreListingDocument, {
                        input: {
                            productVariantIds: [toaster.variantId],
                            storeIds: [m.megaMart.id],
                            status: StoreListingStatus.LISTED,
                        },
                    }),
                'A Seller-owned entity cannot be added to a Store',
            );
            expect(await shopRowsInMegaMart(toaster.variantId)).toEqual({ listings: 0, prices: 0 });
        });

        it("a Store context can't write the base price of a Seller's Product", async () => {
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const superAdmin = await connection
                .getRepository(User)
                .findOneOrFail({ where: { identifier: 'superadmin' } });
            const requestContextService = server.app.get(RequestContextService);
            const basePriceService = server.app.get(BasePriceService);
            const variantId = numericId(toaster.variantId);
            const storeCtx = await requestContextService.create({
                apiType: 'admin',
                salesChannelToken: m.megaMart.token,
                user: superAdmin,
            });
            await expect(basePriceService.setPrice(storeCtx, variantId, { price: 100 })).rejects.toThrow(
                'error.forbidden',
            );
            await expect(basePriceService.deletePrice(storeCtx, variantId, CurrencyCode.EUR)).rejects.toThrow(
                'error.forbidden',
            );
            const { priceListEntries } = await adminClient.query(priceListEntriesDocument, {
                priceListId: m.acme.baseListId,
            });
            expect(priceListEntries.items).toContainEqual({
                productVariantId: toaster.variantId,
                price: 4500,
            });
        });

        it('a Seller sells its own Product in a Store through its approved Listing alone', async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
            const { createListing } = await adminClient.query(createListingDocument, {
                input: { productVariantId: toaster.variantId, storeId: m.megaMart.id, sellerId: m.acme.id },
            });
            const shopCatalog = async () => {
                const { product } = await shopClient.query(shopOffersDocument, { id: toaster.productId });
                const { products } = await shopClient.query(shopProductListDocument, {
                    options: { filter: { id: { eq: toaster.productId } } },
                });
                return {
                    variants: (product?.variants ?? []).map(v => ({
                        id: v.id,
                        offers: v.offers.map(o => [o.sellerId, o.priceWithTax]),
                    })),
                    listed: products.totalItems,
                };
            };
            // A PENDING Listing sells nothing, and the Store's admins don't find the Product
            asStore(m.megaMart.token);
            await shopClient.asAnonymousUser();
            expect(await shopCatalog()).toEqual({ variants: [], listed: 0 });
            const { product: pendingProduct } = await adminClient.query(adminProductDocument, {
                id: toaster.productId,
            });
            expect(pendingProduct).toBeNull();

            asGlobal();
            await adminClient.query(setListingStatusDocument, {
                id: createListing.id,
                status: ListingStatus.APPROVED,
            });
            asStore(m.megaMart.token);
            expect(await shopCatalog()).toEqual({
                variants: [{ id: toaster.variantId, offers: [[m.acme.id, 4500]] }],
                listed: 1,
            });
            // The Store's admins find it too, as they approve its Listings
            const { product: adminProduct } = await adminClient.query(adminProductDocument, {
                id: toaster.productId,
            });
            expect(adminProduct?.variants.map(v => v.id)).toEqual([toaster.variantId]);
            // and the variant's Stores include this one
            expect(adminProduct?.variants[0].storeIds).toContain(m.megaMart.id);
            // The Shop API finds the Product by its slug
            const { product: bySlug } = await shopClient.query(shopProductBySlugDocument, {
                slug: 'acme-toaster',
            });
            expect(bySlug?.id).toBe(toaster.productId);
            // The shop has no Listing or price of its own
            expect(await shopRowsInMegaMart(toaster.variantId)).toEqual({ listings: 0, prices: 0 });
        });

        it("approving a Listing checks the Product's slugs in the Store, and a Seller offer needs the Seller's price", async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
            const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                input: {
                    owner: { kind: OwnerKind.SELLER, sellerId: m.acme.id },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Acme Lamp',
                            slug: 'acme-lamp',
                            description: '',
                        },
                    ],
                },
            });
            const { createProductVariants } = await adminClient.query(createLeanProductVariantsDocument, {
                input: [
                    {
                        productId: createProduct.id,
                        sku: 'ACME-LAMP',
                        translations: [{ languageCode: LanguageCode.en, name: 'Acme Lamp' }],
                        prices: [],
                    },
                ],
            });
            const variantId = requireItem(createProductVariants[0]).id;
            // The Store's own Product takes the slug while the Seller's Product is not in the Store
            asStore(m.megaMart.token);
            await adminClient.query(createOwnedProductDocument, {
                input: {
                    translations: [
                        { languageCode: LanguageCode.en, name: 'Lamp', slug: 'acme-lamp', description: '' },
                    ],
                },
            });
            asGlobal();
            const { createListing } = await adminClient.query(createListingDocument, {
                input: { productVariantId: variantId, storeId: m.megaMart.id, sellerId: m.acme.id },
            });
            await expectThrows(
                () =>
                    adminClient.query(setListingStatusDocument, {
                        id: createListing.id,
                        status: ListingStatus.APPROVED,
                    }),
                'The target Store already uses these slugs: acme-lamp',
            );

            await adminClient.query(updateLeanProductDocument, {
                input: {
                    id: createProduct.id,
                    translations: [{ languageCode: LanguageCode.en, name: 'Acme Lamp', slug: 'acme-lamp-2' }],
                },
            });
            await adminClient.query(setListingStatusDocument, {
                id: createListing.id,
                status: ListingStatus.APPROVED,
            });
            // Without a price of the Seller, the offer cannot be bought, so the Shop API leaves it out
            asStore(m.megaMart.token);
            await shopClient.asAnonymousUser();
            const variantsInShop = async () => {
                const { product } = await shopClient.query(shopOffersDocument, { id: createProduct.id });
                return (product?.variants ?? []).map(v => v.id);
            };
            expect(await variantsInShop()).toEqual([]);
            // The Product is not checked for a price, as for the shop's own offers: it is listed,
            // with no variants
            const { products: unpricedProducts } = await shopClient.query(shopProductListDocument, {
                options: { filter: { id: { eq: createProduct.id } } },
            });
            expect(unpricedProducts.totalItems).toBe(1);
            const { product: unpricedProduct } = await shopClient.query(shopOffersDocument, {
                id: createProduct.id,
            });
            expect(unpricedProduct).toEqual(expect.objectContaining({ id: createProduct.id, variants: [] }));

            asGlobal();
            await upsertPriceListEntries(adminClient, m.acme.baseListId, [
                { productVariantId: variantId, type: PriceListEntryType.FIXED_PRICE, price: 3900 },
            ]);
            asStore(m.megaMart.token);
            expect(await variantsInShop()).toEqual([variantId]);
        });

        it('a Seller has no base list in a currency until it creates one', async () => {
            asGlobal();
            const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                input: {
                    owner: { kind: OwnerKind.SELLER, sellerId: m.acme.id },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Acme Fan',
                            slug: 'acme-fan',
                            description: '',
                        },
                    ],
                },
            });
            await expectThrows(
                () =>
                    adminClient.query(createProductVariantsDocument, {
                        input: [
                            {
                                productId: createProduct.id,
                                sku: 'ACME-FAN',
                                translations: [{ languageCode: LanguageCode.en, name: 'Acme Fan' }],
                                prices: [{ currencyCode: CurrencyCode.GBP, price: 4500 }],
                            },
                        ],
                    }),
                'The Seller has no base price list in GBP',
            );
        });

        it('a Store context may not create a Seller-owned row, even for a global admin', async () => {
            asStore(m.megaMart.token);
            await expectThrows(
                () =>
                    adminClient.query(createOwnedProductDocument, {
                        input: {
                            owner: { kind: OwnerKind.SELLER, sellerId: m.acme.id },
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: 'Nope',
                                    slug: 'nope',
                                    description: '',
                                },
                            ],
                        },
                    }),
                'You are not currently authorized to perform this action',
            );
        });

        it('a ProductOptionGroup and a StockLocation can be owned by a Seller', async () => {
            asGlobal();
            const { createProductOptionGroup } = await adminClient.query(createOptionGroupDocument, {
                input: {
                    code: 'acme-colour',
                    owner: { kind: OwnerKind.SELLER, sellerId: m.acme.id },
                    translations: [{ languageCode: LanguageCode.en, name: 'Colour' }],
                    options: [],
                },
            });
            expect(createProductOptionGroup.owner).toEqual({ kind: OwnerKind.SELLER, sellerId: m.acme.id });
            const { stockLocation } = await adminClient.query(stockLocationDocument, {
                id: m.acme.stockLocationId,
            });
            expect(stockLocation?.owner).toEqual({
                kind: OwnerKind.SELLER,
                storeId: null,
                sellerId: m.acme.id,
            });
            await expectThrows(
                () =>
                    adminClient.query(createStockLocationDocument, {
                        input: { name: 'Global', owner: { kind: OwnerKind.GLOBAL } },
                    }),
                'This entity cannot be owned globally',
            );
        });

        it("a Store admin can't read, update or delete a Seller's stock location", async () => {
            await asStoreAdmin(
                'stock@megamart.test',
                [
                    Permission.ReadStockLocation,
                    Permission.UpdateStockLocation,
                    Permission.DeleteStockLocation,
                ],
                m.megaMart.id,
            );
            asStore(m.megaMart.token);
            const { stockLocation } = await adminClient.query(stockLocationDocument, {
                id: m.acme.stockLocationId,
            });
            expect(stockLocation).toBeNull();
            await expectThrows(
                () =>
                    adminClient.query(updateStockLocationDocument, {
                        input: { id: m.acme.stockLocationId, name: 'Taken' },
                    }),
                'No StockLocation with the id',
            );
            await expectThrows(
                () =>
                    adminClient.query(deleteStockLocationDocument, {
                        input: { id: m.acme.stockLocationId },
                    }),
                'No StockLocation with the id',
            );
            asGlobal();
            await adminClient.asSuperAdmin();
            const { stockLocation: unchanged } = await adminClient.query(stockLocationDocument, {
                id: m.acme.stockLocationId,
            });
            expect(unchanged?.name).toBe('Acme warehouse');
        });

        it('a Seller offer is served by its own locations, and the shop offer by the Store', async () => {
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', salesChannelToken: m.megaMart.token });
            const stockLocationService = server.app.get(StockLocationService);
            const offer = (sellerId: string | null) =>
                stockLocationService.getOfferStockLocationIds(ctx, {
                    storeId: numericId(m.megaMart.id),
                    sellerId: sellerId == null ? null : numericId(sellerId),
                });
            const acmeIds = (await offer(m.acme.id)).map(String);
            expect(acmeIds).toEqual([String(numericId(m.acme.stockLocationId))]);
            const shopIds = (await offer(null)).map(String);
            const storeIds = await stockLocationService.getStoreStockLocationIds(
                ctx,
                numericId(m.megaMart.id),
            );
            expect(shopIds).toEqual(storeIds.map(String));
            expect(shopIds).not.toContain(String(numericId(m.acme.stockLocationId)));
            expect(shopIds).not.toContain(String(numericId(m.bolt.stockLocationId)));
        });
    });

    describe('Seller price lists', () => {
        it('a Seller has one base list per currency, and only a Seller marks one', async () => {
            asGlobal();
            await expectThrows(
                () =>
                    adminClient.query(createPriceListDocument, {
                        input: {
                            owner: { kind: OwnerKind.SELLER, sellerId: m.acme.id },
                            name: 'Second base',
                            code: 'acme-base-eur-2',
                            currencyCode: CurrencyCode.EUR,
                            pricesIncludeTax: true,
                            isBase: true,
                        },
                    }),
                'The Seller already has a base price list in EUR',
            );
            await expectThrows(
                () =>
                    adminClient.query(createPriceListDocument, {
                        input: {
                            owner: { kind: OwnerKind.STORE, storeId: m.megaMart.id },
                            name: 'Store base',
                            code: 'megamart-base-2',
                            currencyCode: CurrencyCode.EUR,
                            pricesIncludeTax: true,
                            isBase: true,
                        },
                    }),
                'Only a Seller marks a price list as its base list',
            );
        });

        it("a Seller list can't price another Seller's Product", async () => {
            asGlobal();
            const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                input: {
                    owner: { kind: OwnerKind.SELLER, sellerId: m.bolt.id },
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: 'Bolt Kettle',
                            slug: 'bolt-kettle',
                            description: '',
                        },
                    ],
                },
            });
            const { createProductVariants } = await adminClient.query(createLeanProductVariantsDocument, {
                input: [
                    {
                        productId: createProduct.id,
                        sku: 'BOLT-KETTLE',
                        translations: [{ languageCode: LanguageCode.en, name: 'Bolt Kettle' }],
                    },
                ],
            });
            await expectThrows(
                () =>
                    upsertPriceListEntries(adminClient, m.acme.baseListId, [
                        {
                            productVariantId: requireItem(createProductVariants[0]).id,
                            type: PriceListEntryType.FIXED_PRICE,
                            price: 100,
                        },
                    ]),
                'cannot be priced by this price list',
            );
        });

        it('a Seller reaches the SalesChannels and customers of the Stores it sells in', async () => {
            asGlobal();
            const sellerList = (code: string, sellerId: string, type: string, targetId: string) =>
                adminClient.query(createPriceListDocument, {
                    input: {
                        owner: { kind: OwnerKind.SELLER, sellerId },
                        name: code,
                        code,
                        currencyCode: CurrencyCode.EUR,
                        targets: [{ type, targetId }],
                    },
                });
            const megaMartSalesChannel = await defaultSalesChannelIdOf(m.megaMart.id);
            const outletSalesChannel = await defaultSalesChannelIdOf(m.outlet.id);
            const created = await sellerList('acme-pos', m.acme.id, 'salesChannel', megaMartSalesChannel);
            expect(created.createPriceList.owner).toEqual({ kind: OwnerKind.SELLER, sellerId: m.acme.id });
            // Bolt is not approved in the Outlet
            await expectThrows(
                () => sellerList('bolt-outlet', m.bolt.id, 'salesChannel', outletSalesChannel),
                'is not within reach',
            );
            asStore(m.megaMart.token);
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Mega', lastName: 'Buyer', emailAddress: 'buyer@megamart.test' },
            });
            asGlobal();
            const customerId = (createCustomer as { id: string }).id;
            await sellerList('acme-buyer', m.acme.id, 'customer', customerId);
            // A Customer is in reach of every Store of its CustomerPool. The default Store's
            // customer shares the pool of MegaMart, though it is not linked to MegaMart.
            await sellerList('acme-pool-buyer', m.acme.id, 'customer', 'T_1');
            // A customer of a Store on another pool is not in reach of Acme
            const { createCustomerPool } = await adminClient.query(createCustomerPoolDocument, {
                input: { code: 'other-pool' },
            });
            await createStore(adminClient, {
                code: 'other-pool-store',
                token: 'other-pool-store',
                customerPoolId: createCustomerPool.id,
            });
            asStore('other-pool-store');
            const { createCustomer: otherPoolCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Other', lastName: 'Buyer', emailAddress: 'buyer@other-pool.test' },
            });
            asGlobal();
            await expectThrows(
                () =>
                    sellerList(
                        'acme-other-pool-buyer',
                        m.acme.id,
                        'customer',
                        (otherPoolCustomer as { id: string }).id,
                    ),
                'is not within reach',
            );
        });
    });

    describe('offers', () => {
        /** Sets the stock of a variant at a stock location, as a stock take would */
        async function setStock(variantId: string, stockLocationId: string, stockOnHand: number) {
            const repository = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(StockLevel);
            const where = {
                productVariantId: numericId(variantId),
                stockLocationId: numericId(stockLocationId),
            };
            const existing = await repository.findOne({ where });
            await repository.save(new StockLevel({ ...existing, ...where, stockOnHand, stockAllocated: 0 }));
        }

        async function kettleInShop() {
            asStore(m.megaMart.token);
            const { product } = await shopClient.query(shopOffersDocument, { id: m.kettle.productId });
            return requireItem(product?.variants[0]);
        }

        beforeAll(async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
            await setStock(m.kettle.variantId, m.acme.stockLocationId, 10);
            await setStock(m.kettle.variantId, m.bolt.stockLocationId, 10);
        });

        it('an anonymous shopper sees the offer of the shop and of each Seller, and the buy box is the cheapest', async () => {
            await shopClient.asAnonymousUser();
            const kettle = await kettleInShop();
            expect(
                kettle.offers.map(offer => ({ sellerId: offer.sellerId, priceWithTax: offer.priceWithTax })),
            ).toEqual([
                { sellerId: null, priceWithTax: MARKETPLACE_PRICES.shop },
                { sellerId: m.acme.id, priceWithTax: MARKETPLACE_PRICES.acme },
                { sellerId: m.bolt.id, priceWithTax: MARKETPLACE_PRICES.bolt },
            ]);
            const acmeOffer = kettle.offers.find(offer => offer.sellerId === m.acme.id);
            expect(acmeOffer?.listingId).toBe(m.acme.kettleListingId);
            expect(acmeOffer?.purchasable).toEqual({ isPurchasable: true, reason: null });
            expect(acmeOffer?.stockLevel).toBe('IN_STOCK');
            // An anonymous shopper has no buyer prices
            expect(acmeOffer?.buyerPrice).toBeNull();
            expect(kettle.defaultOffer?.sellerId).toBe(m.acme.id);
            expect(kettle.defaultOffer?.priceWithTax).toBe(MARKETPLACE_PRICES.acme);
            // The variant's own price stays the shop's, which the cart charges
            expect(kettle.priceWithTax).toBe(MARKETPLACE_PRICES.shop);
            // The Admin API gives the shop's own price
            asStore(m.megaMart.token);
            const { productVariant } = await adminClient.query(adminVariantPriceDocument, {
                id: m.kettle.variantId,
            });
            expect(productVariant?.priceWithTax).toBe(MARKETPLACE_PRICES.shop);
        });

        it('with the cheapest Seller out of stock, the buy box is the next one with stock', async () => {
            await setStock(m.kettle.variantId, m.acme.stockLocationId, 0);
            try {
                const kettle = await kettleInShop();
                const acmeOffer = kettle.offers.find(offer => offer.sellerId === m.acme.id);
                expect(acmeOffer?.purchasable).toEqual({ isPurchasable: false, reason: 'OUT_OF_STOCK' });
                expect(kettle.defaultOffer?.sellerId).toBe(m.bolt.id);
                expect(kettle.defaultOffer?.priceWithTax).toBe(MARKETPLACE_PRICES.bolt);
            } finally {
                await setStock(m.kettle.variantId, m.acme.stockLocationId, 10);
            }
        });

        it('a plugin strategy can put the shop first', async () => {
            offerSelection.shopFirst = true;
            try {
                const kettle = await kettleInShop();
                expect(kettle.defaultOffer?.sellerId).toBeNull();
                expect(kettle.defaultOffer?.priceWithTax).toBe(MARKETPLACE_PRICES.shop);
            } finally {
                offerSelection.shopFirst = false;
            }
        });

        let drill: { productId: string; variantId: string };

        // RFC section 7, "A buyer with a contract on a marketplace": the operator sells a drill at
        // 100, a partner Seller at 95, and the partner gives a buyer a contract price of 80
        it('a buyer with a contract with a Seller gets the contract price of that Seller', async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
            const { createProduct } = await adminClient.query(createOwnedProductDocument, {
                input: {
                    translations: [
                        { languageCode: LanguageCode.en, name: 'Drill', slug: 'drill', description: '' },
                    ],
                },
            });
            // The variants' prices and currency are read in a Store
            asStore(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId: createProduct.id,
                        sku: 'DRILL',
                        translations: [{ languageCode: LanguageCode.en, name: 'Drill' }],
                    },
                ],
            });
            const drillId = requireItem(createProductVariants[0]).id;
            drill = { productId: createProduct.id, variantId: drillId };
            asGlobal();
            await adminClient.query(setProductsStoreListingDocument, {
                input: {
                    productIds: [createProduct.id],
                    storeIds: [m.megaMart.id],
                    status: StoreListingStatus.LISTED,
                },
            });
            asStore(m.megaMart.token);
            await adminClient.query(updateProductVariantsDocument, {
                input: [{ id: drillId, price: 10000 }],
            });
            // The partner is Acme: its base price is 95, with stock
            asGlobal();
            await upsertPriceListEntries(adminClient, m.acme.baseListId, [
                { productVariantId: drillId, type: PriceListEntryType.FIXED_PRICE, price: 9500 },
            ]);
            await setStock(drillId, m.acme.stockLocationId, 10);
            const { createListing } = await adminClient.query(createListingDocument, {
                input: { productVariantId: drillId, storeId: m.megaMart.id, sellerId: m.acme.id },
            });
            await adminClient.query(setListingStatusDocument, {
                id: createListing.id,
                status: ListingStatus.APPROVED,
            });
            // The contract: a list of Acme which targets the buyer
            asStore(m.megaMart.token);
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Contract', lastName: 'Buyer', emailAddress: 'contract@megamart.test' },
                password: 'test',
            });
            const customerId = (createCustomer as { id: string }).id;
            asGlobal();
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: {
                    owner: { kind: OwnerKind.SELLER, sellerId: m.acme.id },
                    name: 'Acme contract',
                    code: 'acme-contract',
                    currencyCode: CurrencyCode.EUR,
                    pricesIncludeTax: true,
                    targets: [{ type: 'customer', targetId: customerId }],
                },
            });
            await upsertPriceListEntries(adminClient, createPriceList.id, [
                { productVariantId: drillId, type: PriceListEntryType.FIXED_PRICE, price: 8000 },
            ]);

            // Anonymous: the buy box is the partner's catalog price
            asStore(m.megaMart.token);
            await shopClient.asAnonymousUser();
            const anonymous = await shopClient.query(shopOffersDocument, { id: createProduct.id });
            const anonymousDrill = requireItem(anonymous.product?.variants[0]);
            expect(anonymousDrill.defaultOffer).toEqual({
                sellerId: m.acme.id,
                priceWithTax: 9500,
                buyerPrice: null,
            });

            // The buyer: the partner's offer has the contract price, and is the default offer
            await shopClient.asUserWithCredentials('contract@megamart.test', 'test');
            const asBuyer = await shopClient.query(shopOffersDocument, { id: createProduct.id });
            const buyerDrill = requireItem(asBuyer.product?.variants[0]);
            expect(
                buyerDrill.offers.map(o => ({ sellerId: o.sellerId, buyer: o.buyerPrice?.priceWithTax })),
            ).toEqual([
                { sellerId: null, buyer: 10000 },
                { sellerId: m.acme.id, buyer: 8000 },
            ]);
            expect(buyerDrill.defaultOffer?.sellerId).toBe(m.acme.id);
            expect(buyerDrill.defaultOffer?.buyerPrice?.priceWithTax).toBe(8000);
            const withSeller = await shopClient.query(shopBuyerPriceDocument, {
                productVariantId: drillId,
                sellerId: m.acme.id,
            });
            expect(withSeller.buyerPrice?.priceWithTax).toBe(8000);
            // Without a Seller, the buyer price is the shop's own
            const withoutSeller = await shopClient.query(shopBuyerPriceDocument, {
                productVariantId: drillId,
            });
            expect(withoutSeller.buyerPrice?.priceWithTax).toBe(10000);
            await shopClient.asAnonymousUser();
        });

        it('the buy box of a buyer compares buyer prices, also when they reverse the catalog order', async () => {
            // Bolt offers the drill at 90: cheaper than Acme's 95 in the catalog, dearer than the
            // buyer's contract price of 80 with Acme
            asGlobal();
            await adminClient.asSuperAdmin();
            await upsertPriceListEntries(adminClient, m.bolt.baseListId, [
                { productVariantId: drill.variantId, type: PriceListEntryType.FIXED_PRICE, price: 9000 },
            ]);
            await setStock(drill.variantId, m.bolt.stockLocationId, 10);
            const { createListing } = await adminClient.query(createListingDocument, {
                input: { productVariantId: drill.variantId, storeId: m.megaMart.id, sellerId: m.bolt.id },
            });
            await adminClient.query(setListingStatusDocument, {
                id: createListing.id,
                status: ListingStatus.APPROVED,
            });

            asStore(m.megaMart.token);
            await shopClient.asAnonymousUser();
            const anonymous = await shopClient.query(shopOffersDocument, { id: drill.productId });
            expect(requireItem(anonymous.product?.variants[0]).defaultOffer?.sellerId).toBe(m.bolt.id);

            await shopClient.asUserWithCredentials('contract@megamart.test', 'test');
            try {
                const asBuyer = await shopClient.query(shopOffersDocument, { id: drill.productId });
                const buyerDrill = requireItem(asBuyer.product?.variants[0]);
                expect(
                    buyerDrill.offers.map(o => ({ sellerId: o.sellerId, buyer: o.buyerPrice?.priceWithTax })),
                ).toEqual([
                    { sellerId: null, buyer: 10000 },
                    { sellerId: m.acme.id, buyer: 8000 },
                    { sellerId: m.bolt.id, buyer: 9000 },
                ]);
                expect(buyerDrill.defaultOffer?.sellerId).toBe(m.acme.id);
            } finally {
                await shopClient.asAnonymousUser();
            }
        });

        it('the Admin API gives no buyer prices of offers', async () => {
            asStore(m.megaMart.token);
            const { productVariant } = await adminClient.query(adminVariantOffersDocument, {
                id: drill.variantId,
            });
            expect(productVariant?.offers.map(o => o.buyerPrice)).toEqual([null, null, null]);
        });

        it('a Seller without a Listing in the Store has no buyer price there', async () => {
            asStore(m.megaMart.token);
            const { buyerPrice } = await shopClient.query(shopBuyerPriceDocument, {
                productVariantId: m.kettle.variantId,
                sellerId: 'T_999',
            });
            expect(buyerPrice).toBeNull();
        });
    });

    describe('orders', () => {
        // The lines of MegaMart's active order, with their Sellers, read from the database
        async function activeOrderLines(id: string) {
            const lines = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(OrderLine)
                .find({ where: { order: { id: numericId(id) } }, order: { id: 'ASC' } });
            return lines.map(line => ({
                sellerId: line.sellerId == null ? null : `T_${String(line.sellerId)}`,
                quantity: line.quantity,
            }));
        }

        let orderId: string;

        // The prices of the variants of an Order's lines, as OrderService.findOne() gives them. The
        // API's ProductVariant price fields are those of the shop's own offer.
        async function lineVariantPrices(token: string, id: string) {
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'shop', salesChannelToken: token });
            const order = requireItem(await server.app.get(OrderService).findOne(ctx, numericId(id)));
            return order.lines.map(line => line.productVariant.priceWithTax);
        }

        beforeAll(async () => {
            // Stock in the Sellers' own warehouses and in MegaMart's
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            // MegaMart's own warehouse, for the shop's offer
            const megaMartCtx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', salesChannelToken: m.megaMart.token });
            const megaMartLocation = await server.app
                .get(StockLocationService)
                .create(megaMartCtx, { name: 'MegaMart warehouse' });
            const locationIds = [
                ...[m.acme, m.bolt].map(seller => numericId(seller.stockLocationId)),
                megaMartLocation.id,
            ];
            for (const locationId of locationIds) {
                await server.app
                    .get(StockLevelService)
                    .updateStockOnHandForLocation(ctx, numericId(m.kettle.variantId), locationId, 10);
            }
        });

        it('the same variant from two Sellers and the shop makes three lines, each at its offer price', async () => {
            asStore(m.megaMart.token);
            await shopClient.asAnonymousUser();
            for (const sellerId of [m.acme.id, m.bolt.id, undefined, m.acme.id]) {
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: m.kettle.variantId,
                    quantity: 1,
                    sellerId,
                });
                if (!('id' in addItemToOrder)) {
                    throw new Error(`Could not add the kettle: ${JSON.stringify(addItemToOrder)}`);
                }
                orderId = addItemToOrder.id;
            }
            expect(await activeOrderLines(orderId)).toEqual([
                { sellerId: m.acme.id, quantity: 2 },
                { sellerId: m.bolt.id, quantity: 1 },
                { sellerId: null, quantity: 1 },
            ]);
            // Each line has the price of its offer: a Seller's from the Seller's base list
            const { activeOrder } = await shopClient.query(activeOrderPricesDocument);
            expect(activeOrder?.lines.map(l => l.unitPriceWithTax)).toEqual([
                MARKETPLACE_PRICES.acme,
                MARKETPLACE_PRICES.bolt,
                MARKETPLACE_PRICES.shop,
            ]);
            // ...and so does the variant of each line, as OrderService gives the Order
            expect(await lineVariantPrices(m.megaMart.token, orderId)).toEqual([
                MARKETPLACE_PRICES.acme,
                MARKETPLACE_PRICES.bolt,
                MARKETPLACE_PRICES.shop,
            ]);
        });

        it('a Seller with no Listing of the variant in the Store does not sell it', async () => {
            asGlobal();
            const { createSeller } = await adminClient.query(createSellerDocument, {
                input: { name: 'Unlisted' },
            });
            asStore(m.megaMart.token);
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: m.kettle.variantId,
                quantity: 1,
                sellerId: createSeller.id,
            });
            expect(addItemToOrder).toEqual(
                // The Shop API does not tell the customer why
                expect.objectContaining({
                    errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
                    reason: 'UNAVAILABLE',
                }),
            );
        });

        it("a Seller's line is allocated from the Seller's own warehouse", async () => {
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'shop', salesChannelToken: m.megaMart.token });
            const lines = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(OrderLine)
                .find({ where: { order: { id: numericId(orderId) } }, relations: { productVariant: true } });
            const boltLine = requireItem(
                lines.find(l => String(l.sellerId) === String(numericId(m.bolt.id))),
            );
            const locations = await server.app
                .get(StockLocationService)
                .getAllocationLocations(ctx, boltLine, 1);
            expect(locations.map(l => String(l.location.id))).toEqual([
                String(numericId(m.bolt.stockLocationId)),
            ]);
        });

        it("the split gives each Seller an Order in MegaMart's Store, and keeps the shop's line on the aggregate", async () => {
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'shop', salesChannelToken: m.megaMart.token });
            const order = requireItem(await server.app.get(OrderService).findOne(ctx, numericId(orderId)));
            const sellerOrders = await server.app.get(OrderSplitter).createSellerOrders(ctx, order);

            const summary = sellerOrders.map(o => ({
                storeId: String(o.storeId),
                sellerId: `T_${String(o.sellerId)}`,
                lines: o.lines.map(l => ({ sellerId: `T_${String(l.sellerId)}`, quantity: l.quantity })),
            }));
            const megaMartStoreId = String(numericId(m.megaMart.id));
            expect(summary).toEqual([
                {
                    storeId: megaMartStoreId,
                    sellerId: m.acme.id,
                    lines: [{ sellerId: m.acme.id, quantity: 2 }],
                },
                {
                    storeId: megaMartStoreId,
                    sellerId: m.bolt.id,
                    lines: [{ sellerId: m.bolt.id, quantity: 1 }],
                },
            ]);
        });

        it('a Seller sells a variant that the Store does not carry itself, at its own price', async () => {
            // The Outlet does not sell the kettle; Acme's Listing there was left PENDING above
            asGlobal();
            const outletListing = requireItem(
                (await listingsOf(m.acme.id)).find(l => l.storeId === m.outlet.id),
            );
            await adminClient.query(setListingStatusDocument, {
                id: outletListing.id,
                status: ListingStatus.APPROVED,
            });
            asStore(m.outlet.token);
            await shopClient.asAnonymousUser();
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: m.kettle.variantId,
                quantity: 1,
                sellerId: m.acme.id,
            });
            expect(addItemToOrder).toEqual(expect.objectContaining({ active: true }));
            const { activeOrder } = await shopClient.query(activeOrderPricesDocument);
            expect(activeOrder?.lines.map(l => l.unitPriceWithTax)).toEqual([MARKETPLACE_PRICES.acme]);
            expect(await lineVariantPrices(m.outlet.token, requireItem(activeOrder).id)).toEqual([
                MARKETPLACE_PRICES.acme,
            ]);
            // The Shop API catalog shows the variant, with only the Seller's offer
            const { product } = await shopClient.query(shopOffersDocument, { id: m.kettle.productId });
            expect(
                product?.variants.map(v => ({ id: v.id, sellers: v.offers.map(o => o.sellerId) })),
            ).toEqual([{ id: m.kettle.variantId, sellers: [m.acme.id] }]);
            const { products } = await shopClient.query(shopProductListDocument, {
                options: { filter: { id: { eq: m.kettle.productId } } },
            });
            expect(products.totalItems).toBe(1);
            // The shop's own offer is still not on sale in the Outlet
            const { addItemToOrder: shopOffer } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: m.kettle.variantId,
                quantity: 1,
            });
            expect(shopOffer).toEqual(
                expect.objectContaining({ errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR' }),
            );
        });
    });

    describe('tax origin', () => {
        // The kettle's prices include tax at the 20% zone rate of each Store's Market, so its net
        // price is 2250 at Acme's 2700, whichever rate applies to the line
        const acmeNetPrice = 2250;

        async function addKettle(token: string, sellerId?: string) {
            asStore(token);
            await shopClient.asAnonymousUser();
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: m.kettle.variantId,
                quantity: 1,
                sellerId,
            });
            if (!('id' in addItemToOrder)) {
                throw new Error(`Could not add the kettle: ${JSON.stringify(addItemToOrder)}`);
            }
        }

        async function activeOrderTax() {
            const { activeOrder } = await shopClient.query(activeOrderTaxDocument);
            return requireItem(activeOrder).lines;
        }

        beforeAll(async () => {
            // Country rates for the kettle's tax category: Austria 13% and the United Kingdom 7%
            asGlobal();
            await adminClient.asSuperAdmin();
            const { productVariant } = await adminClient.query(variantTaxCategoryDocument, {
                id: m.kettle.variantId,
            });
            const categoryId = requireItem(productVariant).taxCategory.id;
            for (const [code, value] of [
                ['AT', 13],
                ['GB', 7],
            ] as const) {
                const { countries } = await adminClient.query(getCountryListDocument, {
                    options: { filter: { code: { eq: code } } },
                });
                await adminClient.query(createTaxRateDocument, {
                    input: {
                        name: `Kettle ${code}`,
                        categoryId,
                        regionId: requireItem(countries.items[0]).id,
                        enabled: true,
                        value,
                    },
                });
            }
        });

        afterAll(async () => {
            // Acme's lines are taxed at the Store's rates again in the suites below
            asGlobal();
            await adminClient.asSuperAdmin();
            await adminClient.query(updateSellerTaxOriginDocument, {
                input: {
                    id: m.acme.id,
                    countryCode: null,
                    taxOrigins: [
                        { marketId: m.outlet.id, countryCode: null },
                        { marketId: m.megaMart.id, countryCode: null },
                    ],
                },
            });
        });

        it('a Seller has a country, and a tax origin per Market that overrides it there', async () => {
            asGlobal();
            const { updateSeller } = await adminClient.query(updateSellerTaxOriginDocument, {
                input: {
                    id: m.acme.id,
                    countryCode: 'AT',
                    taxOrigins: [{ marketId: m.outlet.id, countryCode: 'GB' }],
                },
            });
            expect(updateSeller).toEqual({
                id: m.acme.id,
                countryCode: 'AT',
                taxOrigins: [{ market: { id: m.outlet.id }, countryCode: 'GB' }],
            });
        });

        it("a Seller's line is taxed from its country, in a Market without an override", async () => {
            taxZoneStrategy.origins = [];
            // The shop's own line keeps the zone rate
            await addKettle(m.megaMart.token);
            expect(await activeOrderTax()).toEqual([{ sellerId: null, unitPrice: 2500, taxRate: 20 }]);
            await addKettle(m.megaMart.token, m.acme.id);
            expect(await activeOrderTax()).toEqual([
                { sellerId: m.acme.id, unitPrice: acmeNetPrice, taxRate: 13 },
            ]);
            expect(taxZoneStrategy.origins).toContainEqual({
                sellerId: numericId(m.acme.id),
                countryCode: 'AT',
            });
        });

        it("a Seller's line is taxed from the override, in the Market that has one", async () => {
            await addKettle(m.outlet.token, m.acme.id);
            expect(await activeOrderTax()).toEqual([
                { sellerId: m.acme.id, unitPrice: acmeNetPrice, taxRate: 7 },
            ]);
        });

        it('removing the override taxes the line from the Seller country again', async () => {
            asGlobal();
            const { updateSeller } = await adminClient.query(updateSellerTaxOriginDocument, {
                input: { id: m.acme.id, taxOrigins: [{ marketId: m.outlet.id, countryCode: null }] },
            });
            expect(updateSeller.taxOrigins).toEqual([]);
            expect(updateSeller.countryCode).toBe('AT');
            await addKettle(m.outlet.token, m.acme.id);
            expect(await activeOrderTax()).toEqual([
                { sellerId: m.acme.id, unitPrice: acmeNetPrice, taxRate: 13 },
            ]);
        });

        it('a country code must be the code of a Country, and a Market is given once', async () => {
            asGlobal();
            await expectThrows(
                () =>
                    adminClient.query(updateSellerTaxOriginDocument, {
                        input: { id: m.acme.id, countryCode: 'XX' },
                    }),
                'The countryCode "XX" was not recognized',
            );
            await expectThrows(
                () =>
                    adminClient.query(updateSellerTaxOriginDocument, {
                        input: {
                            id: m.acme.id,
                            taxOrigins: [
                                { marketId: m.outlet.id, countryCode: 'GB' },
                                { marketId: m.outlet.id, countryCode: 'AT' },
                            ],
                        },
                    }),
                'is given more than once',
            );
            const { seller } = await adminClient.query(sellerTaxOriginDocument, { id: m.acme.id });
            expect(seller).toEqual({ id: m.acme.id, countryCode: 'AT', taxOrigins: [] });
        });

        it("a Store admin sets and reads the tax origins of its own Store's Markets only", async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
            await adminClient.query(updateSellerTaxOriginDocument, {
                input: { id: m.acme.id, taxOrigins: [{ marketId: m.outlet.id, countryCode: 'GB' }] },
            });
            await asStoreAdmin(
                'tax-origin@megamart.test',
                [Permission.ReadSeller, Permission.UpdateSeller],
                m.megaMart.id,
            );
            asStore(m.megaMart.token);
            await expectThrows(
                () =>
                    adminClient.query(updateSellerTaxOriginDocument, {
                        input: {
                            id: m.acme.id,
                            taxOrigins: [{ marketId: m.outlet.id, countryCode: 'AT' }],
                        },
                    }),
                `No Market with the id "${numericId(m.outlet.id)}" could be found`,
            );
            // The Outlet's origin is not shown in MegaMart; MegaMart's own Market can be set
            const { updateSeller } = await adminClient.query(updateSellerTaxOriginDocument, {
                input: { id: m.acme.id, taxOrigins: [{ marketId: m.megaMart.id, countryCode: 'GB' }] },
            });
            expect(updateSeller.taxOrigins).toEqual([{ market: { id: m.megaMart.id }, countryCode: 'GB' }]);

            // MegaMart's Store admin cannot overwrite Acme's global base fields (name / countryCode)
            await expectThrows(
                () =>
                    adminClient.query(updateSellerTaxOriginDocument, {
                        input: { id: m.acme.id, countryCode: 'DE' },
                    }),
                'You are not currently authorized to perform this action',
            );

            asGlobal();
            await adminClient.asSuperAdmin();
            const { seller } = await adminClient.query(sellerTaxOriginDocument, { id: m.acme.id });
            expect(requireItem(seller).taxOrigins).toEqual([
                { market: { id: m.outlet.id }, countryCode: 'GB' },
                { market: { id: m.megaMart.id }, countryCode: 'GB' },
            ]);
        });

        it('does not let a Store 1 admin approve or pause a Listing in another Store', async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
            const pendingListings = await listingsOf(m.acme.id);
            const megaMartListing = requireItem(pendingListings.find(l => l.storeId === m.megaMart.id));

            await asStoreAdmin(
                'store1-approver@megamart.test',
                [Permission.ReadProduct, Permission.ApproveListing, Permission.UpdateListing],
                'T_1',
            );
            // The administrator acts in their own Store, where the Listing of another Store is not found
            asStore(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await expectThrows(
                () =>
                    adminClient.query(setListingStatusDocument, {
                        id: megaMartListing.id,
                        status: ListingStatus.PAUSED,
                    }),
                `No Listing with the id "${numericId(megaMartListing.id)}" could be found`,
            );
            asGlobal();
            await adminClient.asSuperAdmin();
            const after = (await listingsOf(m.acme.id)).find(l => l.id === megaMartListing.id);
            expect(after?.status).toBe(megaMartListing.status);
        });

        /** A new cart in MegaMart with a kettle of each Seller, `undefined` for the shop's. */
        async function kettleCart(sellerIds: Array<string | undefined>) {
            asStore(m.megaMart.token);
            await shopClient.asAnonymousUser();
            for (const sellerId of sellerIds) {
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: m.kettle.variantId,
                    quantity: 1,
                    sellerId,
                });
            }
        }

        async function setAcmeCountry(countryCode: string | null) {
            asGlobal();
            await adminClient.asSuperAdmin();
            await adminClient.query(updateSellerTaxOriginDocument, {
                input: {
                    id: m.acme.id,
                    countryCode,
                    taxOrigins: [
                        { marketId: m.outlet.id, countryCode: null },
                        { marketId: m.megaMart.id, countryCode: null },
                    ],
                },
            });
        }

        it("a change of a Seller's origin prices its tax-inclusive cart lines again, and no other lines", async () => {
            // Acme has no origin: its line keeps the gross price at the Store's 20% rate
            await setAcmeCountry(null);
            await kettleCart([undefined, m.acme.id]);
            const before = await activeOrderTax();
            expect(before).toEqual([
                { sellerId: null, unitPrice: 2500, taxRate: 20 },
                { sellerId: m.acme.id, unitPrice: acmeNetPrice, taxRate: 20 },
            ]);

            // Acme moves to Austria while the cart is open
            await setAcmeCountry('AT');
            const { orderItemPriceCalculationStrategy } = server.app.get(ConfigService).orderOptions;
            const calculateUnitPrice = vi.spyOn(orderItemPriceCalculationStrategy, 'calculateUnitPrice');
            try {
                // A new line of Bolt's prices the Order again
                asStore(m.megaMart.token);
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: m.kettle.variantId,
                    quantity: 1,
                    sellerId: m.bolt.id,
                });
                const pricedSellers = new Set(
                    calculateUnitPrice.mock.calls.map(call => String(call[5]?.sellerId ?? null)),
                );
                // Acme's line and Bolt's new one are priced; the shop's line is not
                expect([...pricedSellers].sort((a, b) => a.localeCompare(b))).toEqual(
                    [String(numericId(m.acme.id)), String(numericId(m.bolt.id))].sort((a, b) =>
                        a.localeCompare(b),
                    ),
                );
            } finally {
                calculateUnitPrice.mockRestore();
            }
            // Acme's gross price is now a net price, taxed at Austria's 13%; the shop's line is as it was
            const after = await activeOrderTax();
            expect(after.slice(0, 2)).toEqual([
                before[0],
                { sellerId: m.acme.id, unitPrice: acmeNetPrice, taxRate: 13 },
            ]);
        });

        it("a Seller's ShippingMethod is taxed from the Seller's origin by a calculator that rates from it", async () => {
            await setAcmeCountry('AT');
            const { productVariant } = await adminClient.query(variantTaxCategoryDocument, {
                id: m.kettle.variantId,
            });
            // ConfigArg values are not decoded by the e2e id strategy, so the raw id is passed
            const taxCategoryId = String(numericId(requireItem(productVariant).taxCategory.id));
            const originRateMethod = (code: string) => ({
                ...flatRateShippingMethod(code, 0),
                calculator: {
                    code: originRateShippingCalculator.code,
                    arguments: [
                        { name: 'rate', value: '1000' },
                        { name: 'taxRate', value: '20' },
                        { name: 'taxCategoryId', value: taxCategoryId },
                    ],
                },
            });
            const { createShippingMethod: acmeMethod } = await adminClient.query(
                createShippingMethodDocument,
                {
                    input: {
                        ...originRateMethod('acme-origin-rate'),
                        owner: { kind: OwnerKind.SELLER, sellerId: m.acme.id },
                    },
                },
            );
            asStore(m.megaMart.token);
            const { createShippingMethod: storeMethod } = await adminClient.query(
                createShippingMethodDocument,
                { input: originRateMethod('megamart-origin-rate') },
            );
            try {
                await kettleCart([undefined, m.acme.id]);
                const { eligibleShippingMethods } = await shopClient.query(
                    shopEligibleShippingMethodsDocument,
                );
                const priceOf = (code: string) =>
                    requireItem(eligibleShippingMethods.find(sm => sm.code === code)).priceWithTax;
                // Acme's method at Austria's 13%; the Store's method at its configured 20%
                expect(priceOf('acme-origin-rate')).toBe(1130);
                expect(priceOf('megamart-origin-rate')).toBe(1200);

                const { setOrderShippingMethod } = await shopClient.query(shopSetShippingMethodDocument, {
                    shippingMethods: [
                        { shippingMethodId: storeMethod.id },
                        { shippingMethodId: acmeMethod.id },
                    ],
                });
                if (setOrderShippingMethod.__typename !== 'Order') {
                    throw new Error(JSON.stringify(setOrderShippingMethod));
                }
                expect(
                    setOrderShippingMethod.shippingLines
                        .map(sl => ({ code: sl.shippingMethod.code, priceWithTax: sl.priceWithTax }))
                        .sort((a, b) => a.code.localeCompare(b.code)),
                ).toEqual([
                    { code: 'acme-origin-rate', priceWithTax: 1130 },
                    { code: 'megamart-origin-rate', priceWithTax: 1200 },
                ]);
            } finally {
                asGlobal();
                await adminClient.query(deleteShippingMethodDocument, { id: acmeMethod.id });
                asStore(m.megaMart.token);
                await adminClient.query(deleteShippingMethodDocument, { id: storeMethod.id });
            }
        });
    });

    describe('shipping', () => {
        let megaMartMethodId: string;

        beforeAll(async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
            // Acme's own method, created by a global admin with Acme as its owner
            await adminClient.query(createShippingMethodDocument, {
                input: {
                    ...flatRateShippingMethod('acme-shipping', 500),
                    owner: { kind: OwnerKind.SELLER, sellerId: m.acme.id },
                },
            });
            asStore(m.megaMart.token);
            const { createShippingMethod } = await adminClient.query(createShippingMethodDocument, {
                input: flatRateShippingMethod('megamart-shipping', 300),
            });
            megaMartMethodId = createShippingMethod.id;
        });

        async function newCart(sellerIds: Array<string | undefined>) {
            asStore(m.megaMart.token);
            await shopClient.asAnonymousUser();
            for (const sellerId of sellerIds) {
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: m.kettle.variantId,
                    quantity: 1,
                    sellerId,
                });
            }
            const { eligibleShippingMethods } = await shopClient.query(shopEligibleShippingMethodsDocument);
            return eligibleShippingMethods;
        }

        it("a method is eligible for its owner's lines only", async () => {
            const codes = (methods: Array<{ code: string }>) =>
                methods.map(sm => sm.code).sort((a, b) => a.localeCompare(b));
            // The shop's line and Acme's: the Store's method ships the one, Acme's the other
            expect(codes(await newCart([undefined, m.acme.id]))).toEqual([
                'acme-shipping',
                'megamart-shipping',
            ]);
            // Only Bolt's line: neither ships it
            expect(codes(await newCart([m.bolt.id]))).toEqual([]);
            // Only the shop's line: Acme's method has none of Acme's lines
            expect(codes(await newCart([undefined]))).toEqual(['megamart-shipping']);
        });

        it("a method's calculator sees only the lines it ships", async () => {
            // A rate per order, so the price is the same; the eligibility needs a line of Acme's
            const methods = await newCart([m.acme.id, m.acme.id]);
            expect(methods.map(sm => sm.code)).toEqual(['acme-shipping']);
            expect(methods[0].priceWithTax).toBe(500);
        });

        it("each method's ShippingLine ships its owner's lines", async () => {
            const methods = await newCart([undefined, m.acme.id]);
            const ids = ['megamart-shipping', 'acme-shipping'].map(
                code => requireItem(methods.find(sm => sm.code === code)).id,
            );
            const { setOrderShippingMethod } = await shopClient.query(shopSetShippingMethodDocument, {
                shippingMethods: ids.map(shippingMethodId => ({ shippingMethodId })),
            });
            if (setOrderShippingMethod.__typename !== 'Order') {
                throw new Error(JSON.stringify(setOrderShippingMethod));
            }
            const lines = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(OrderLine)
                .find({
                    where: { order: { id: numericId(setOrderShippingMethod.id) } },
                    relations: { shippingLine: { shippingMethod: true } },
                    order: { id: 'ASC' },
                });
            expect(
                lines.map(l => ({
                    seller: l.sellerId == null ? null : `T_${String(l.sellerId)}`,
                    method: l.shippingLine?.shippingMethod?.code,
                })),
            ).toEqual([
                { seller: null, method: 'megamart-shipping' },
                { seller: m.acme.id, method: 'acme-shipping' },
            ]);
        });

        it("a Store's method available to Sellers ships the Sellers' lines too", async () => {
            asStore(m.megaMart.token);
            await adminClient.asSuperAdmin();
            await adminClient.query(updateShippingMethodDocument, {
                input: { id: megaMartMethodId, availableToSellers: true, translations: [] },
            });
            const methods = await newCart([m.bolt.id]);
            expect(methods.map(sm => sm.code)).toEqual(['megamart-shipping']);
            await adminClient.query(updateShippingMethodDocument, {
                input: { id: megaMartMethodId, availableToSellers: false, translations: [] },
            });
        });

        it('a line which two selected methods ship is charged once, by the method selected first', async () => {
            asStore(m.megaMart.token);
            await adminClient.asSuperAdmin();
            await adminClient.query(updateShippingMethodDocument, {
                input: { id: megaMartMethodId, availableToSellers: true, translations: [] },
            });
            try {
                const select = async (order: string[]) => {
                    const methods = await newCart([m.acme.id]);
                    const ids = order.map(code => requireItem(methods.find(sm => sm.code === code)).id);
                    const { setOrderShippingMethod } = await shopClient.query(shopSetShippingMethodDocument, {
                        shippingMethods: ids.map(shippingMethodId => ({ shippingMethodId })),
                    });
                    if (setOrderShippingMethod.__typename !== 'Order') {
                        throw new Error(JSON.stringify(setOrderShippingMethod));
                    }
                    return {
                        shippingWithTax: setOrderShippingMethod.shippingWithTax,
                        lines: setOrderShippingMethod.shippingLines.map(sl => ({
                            code: sl.shippingMethod?.code,
                            priceWithTax: sl.priceWithTax,
                        })),
                    };
                };
                expect(await select(['acme-shipping', 'megamart-shipping'])).toEqual({
                    shippingWithTax: 500,
                    lines: [{ code: 'acme-shipping', priceWithTax: 500 }],
                });
                expect(await select(['megamart-shipping', 'acme-shipping'])).toEqual({
                    shippingWithTax: 300,
                    lines: [{ code: 'megamart-shipping', priceWithTax: 300 }],
                });
            } finally {
                await adminClient.query(updateShippingMethodDocument, {
                    input: { id: megaMartMethodId, availableToSellers: false, translations: [] },
                });
            }
        });
    });

    describe('promotions', () => {
        const promotionIds: string[] = [];

        beforeAll(async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
            // Acme's "€10 off over €50", created by a global admin with Acme as its owner
            const { createPromotion } = await adminClient.query(createPromotionDocument, {
                input: tenOffOverFifty('Acme 10 off over 50', {
                    kind: OwnerKind.SELLER,
                    sellerId: m.acme.id,
                }),
            });
            if (createPromotion.__typename !== 'Promotion') {
                throw new Error(JSON.stringify(createPromotion));
            }
            expect(createPromotion.owner).toEqual({ kind: 'SELLER', sellerId: m.acme.id });
            promotionIds.push(createPromotion.id);
        });

        afterAll(async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
            for (const id of promotionIds) {
                await adminClient.query(deletePromotionDocument, { id });
            }
        });

        async function addKettles(sellerIds: Array<string | undefined>) {
            for (const sellerId of sellerIds) {
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: m.kettle.variantId,
                    quantity: 1,
                    sellerId,
                });
            }
            const { activeOrder } = await shopClient.query(shopOrderDiscountsDocument);
            return requireItem(activeOrder);
        }

        it("Acme's promotion counts only Acme's lines", async () => {
            asStore(m.megaMart.token);
            await shopClient.asAnonymousUser();
            // 2700 of Acme's, with 3000 of the shop's and 2900 of Bolt's: over €50 in all, not for Acme
            const order = await addKettles([m.acme.id, undefined, m.bolt.id]);
            expect(order.totalWithTax).toBe(2700 + 3000 + 2900);
            expect(order.discounts).toEqual([]);
        });

        it("discounts only Acme's lines once they are over €50, visible on the Order at checkout", async () => {
            // A second kettle of Acme's makes 5400
            const order = await addKettles([m.acme.id]);
            expect(order.discounts).toEqual([{ description: 'Acme 10 off over 50', amountWithTax: -1000 }]);
            expect(order.totalWithTax).toBe(5400 + 3000 + 2900 - 1000);
            expect(
                order.lines.map(l => ({
                    sellerId: l.sellerId,
                    discount: l.discountedLinePriceWithTax - l.linePriceWithTax,
                })),
            ).toEqual([
                { sellerId: m.acme.id, discount: 0 },
                { sellerId: null, discount: 0 },
                { sellerId: m.bolt.id, discount: 0 },
            ]);
            // An order discount is shared over the lines: here only over Acme's
            const prorated = await adminOrderLineDiscounts(order.id);
            expect(prorated).toEqual([
                {
                    sellerId: m.acme.id,
                    discounts: [
                        {
                            description: 'Acme 10 off over 50',
                            amountWithTax: -1000,
                            funder: { kind: 'SELLER', storeId: null, sellerId: m.acme.id },
                        },
                    ],
                },
                { sellerId: null, discounts: [] },
                { sellerId: m.bolt.id, discounts: [] },
            ]);
        });

        async function adminOrderLineDiscounts(orderId: string) {
            asStore(m.megaMart.token);
            await adminClient.asSuperAdmin();
            const { order } = await adminClient.query(adminOrderDiscountsDocument, { id: orderId });
            return requireItem(order).lines.map(l => ({
                sellerId: l.sellerId ?? null,
                discounts: l.discounts,
            }));
        }

        it("a Store's promotion on the Sellers' lines records the Store as the funder", async () => {
            asStore(m.megaMart.token);
            await adminClient.asSuperAdmin();
            const { createPromotion } = await adminClient.query(createPromotionDocument, {
                input: tenOffOverFifty('MegaMart 10 off over 50'),
            });
            if (createPromotion.__typename !== 'Promotion') {
                throw new Error(JSON.stringify(createPromotion));
            }
            promotionIds.push(createPromotion.id);
            // Another kettle of the shop's prices the Order again
            const order = await addKettles([undefined]);
            const lines = await adminOrderLineDiscounts(order.id);
            const storeFunder = { kind: 'STORE', storeId: m.megaMart.id, sellerId: null };
            // Every line has a share of the Store's discount, Bolt's included
            for (const line of lines) {
                expect(line.discounts.find(d => d.description === 'MegaMart 10 off over 50')?.funder).toEqual(
                    storeFunder,
                );
            }
            const shares = lines.flatMap(l => l.discounts).filter(d => d.funder?.kind === 'STORE');
            expect(shares.reduce((sum, d) => sum + d.amountWithTax, 0)).toBe(-1000);
        });

        it('the split keeps each discount, with its funder, on the seller Orders', async () => {
            const { activeOrder } = await shopClient.query(shopOrderDiscountsDocument);
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'shop', salesChannelToken: m.megaMart.token });
            const order = requireItem(
                await server.app.get(OrderService).findOne(ctx, numericId(requireItem(activeOrder).id)),
            );
            const sellerOrders = await server.app.get(OrderSplitter).createSellerOrders(ctx, order);
            const acmeOrder = requireItem(
                sellerOrders.find(o => String(o.sellerId) === String(numericId(m.acme.id))),
            );
            const funders = acmeOrder.lines.flatMap(l => l.adjustments.map(a => a.funder?.kind));
            expect(funders.sort((a, b) => a.localeCompare(b))).toEqual(['SELLER', 'STORE']);
            const boltOrder = requireItem(
                sellerOrders.find(o => String(o.sellerId) === String(numericId(m.bolt.id))),
            );
            expect(boltOrder.lines.flatMap(l => l.adjustments.map(a => a.funder?.kind))).toEqual(['STORE']);
        });
    });

    describe('coupon codes', () => {
        async function create(
            code: string,
            owner?: { kind: OwnerKind; sellerId?: string; storeId?: string },
        ) {
            const { createPromotion } = await adminClient.query(createPromotionDocument, {
                input: { ...tenOffOverFifty(`coupon ${code}`, owner), couponCode: code },
            });
            return createPromotion;
        }

        beforeAll(async () => {
            asGlobal();
            await adminClient.asSuperAdmin();
        });

        it('a coupon code is unique among the promotions of a Store and of its Sellers', async () => {
            const megaMart = { kind: OwnerKind.STORE, storeId: m.megaMart.id };
            expect(await create('KETTLE10', megaMart)).toEqual(
                expect.objectContaining({ __typename: 'Promotion' }),
            );
            // Acme sells in MegaMart; codes are compared case-insensitively
            expect(await create('kettle10', { kind: OwnerKind.SELLER, sellerId: m.acme.id })).toEqual(
                expect.objectContaining({
                    __typename: 'DuplicateCouponCodeError',
                    errorCode: 'DUPLICATE_COUPON_CODE_ERROR',
                }),
            );
            expect(await create('KETTLE10', megaMart)).toEqual(
                expect.objectContaining({ __typename: 'DuplicateCouponCodeError' }),
            );
        });

        it('the same coupon code in two Stores is allowed', async () => {
            expect(await create('KETTLE10', { kind: OwnerKind.STORE, storeId: m.outlet.id })).toEqual(
                expect.objectContaining({ __typename: 'Promotion' }),
            );
        });

        it("a Seller's code is checked in each Store it sells in, also on update", async () => {
            const acmeCode = await create('ACME5', { kind: OwnerKind.SELLER, sellerId: m.acme.id });
            expect(acmeCode).toEqual(expect.objectContaining({ __typename: 'Promotion' }));
            // Acme sells in the Outlet too
            expect(await create('acme5', { kind: OwnerKind.STORE, storeId: m.outlet.id })).toEqual(
                expect.objectContaining({ __typename: 'DuplicateCouponCodeError' }),
            );
            // Bolt sells only in MegaMart, where KETTLE10 is taken
            const boltCode = await create('BOLT5', { kind: OwnerKind.SELLER, sellerId: m.bolt.id });
            if (boltCode.__typename !== 'Promotion') {
                throw new Error(JSON.stringify(boltCode));
            }
            const { updatePromotion } = await adminClient.query(updatePromotionDocument, {
                input: { id: boltCode.id, couponCode: 'Kettle10' },
            });
            expect(updatePromotion).toEqual(
                expect.objectContaining({ __typename: 'DuplicateCouponCodeError' }),
            );
            const { updatePromotion: unchanged } = await adminClient.query(updatePromotionDocument, {
                input: { id: boltCode.id, couponCode: 'BOLT5', usageLimit: 10 },
            });
            expect(unchanged.__typename).toBe('Promotion');
        });

        it("a shopper can apply a Seller's coupon code in a Store the Seller sells in", async () => {
            asStore(m.megaMart.token);
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: m.kettle.variantId,
                quantity: 1,
                sellerId: m.acme.id,
            });
            const { applyCouponCode } = await shopClient.query(shopApplyCouponCodeDocument, {
                couponCode: 'ACME5',
            });
            expect(applyCouponCode).toEqual(expect.objectContaining({ couponCodes: ['ACME5'] }));
            const { applyCouponCode: bolt } = await shopClient.query(shopApplyCouponCodeDocument, {
                couponCode: 'BOLT5',
            });
            expect(bolt).toEqual(expect.objectContaining({ couponCodes: ['ACME5', 'BOLT5'] }));
            // Bolt does not sell in the Outlet
            asStore(m.outlet.token);
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: m.kettle.variantId,
                quantity: 1,
                sellerId: m.acme.id,
            });
            const { applyCouponCode: outlet } = await shopClient.query(shopApplyCouponCodeDocument, {
                couponCode: 'BOLT5',
            });
            expect(outlet).toEqual(expect.objectContaining({ errorCode: 'COUPON_CODE_INVALID_ERROR' }));
        });
    });

    // The multivendor example plugin of the dev-server, on this marketplace: its checker and seller
    // strategy, with core's line assignment and split by the Seller of each line
    describe('the multivendor example plugin', () => {
        const configService = () => server.app.get(ConfigService);
        let previousSellerStrategy: OrderSellerStrategy;
        let orderId: string;

        beforeAll(async () => {
            const { orderOptions } = configService();
            previousSellerStrategy = orderOptions.orderSellerStrategy;
            const sellerStrategy = new MultivendorSellerStrategy();
            // The plugin provides its options; this suite does not install the plugin
            sellerStrategy.init({
                get: (token: unknown) =>
                    token === MULTIVENDOR_PLUGIN_OPTIONS
                        ? { platformFeePercent: 10, platformFeeSKU: 'FEE' }
                        : server.app.get(token as string, { strict: false }),
            } as Injector);
            orderOptions.orderSellerStrategy = sellerStrategy;

            // Each Seller's own method, with the plugin's checker, as the plugin creates them
            asGlobal();
            await adminClient.asSuperAdmin();
            for (const [code, seller] of [
                ['acme-mv-shipping', m.acme],
                ['bolt-mv-shipping', m.bolt],
            ] as const) {
                await adminClient.query(createShippingMethodDocument, {
                    input: {
                        ...flatRateShippingMethod(code, 400),
                        checker: { code: multivendorShippingEligibilityChecker.code, arguments: [] },
                        owner: { kind: OwnerKind.SELLER, sellerId: seller.id },
                    },
                });
            }
            // A Store method with the plugin's checker which ships the Sellers' lines too
            asStore(m.megaMart.token);
            await adminClient.query(createShippingMethodDocument, {
                input: {
                    ...flatRateShippingMethod('megamart-mv-shipping', 250),
                    checker: { code: multivendorShippingEligibilityChecker.code, arguments: [] },
                    availableToSellers: true,
                },
            });
        });

        afterAll(() => {
            configService().orderOptions.orderSellerStrategy = previousSellerStrategy;
        });

        it("offers each Seller's method for the Seller's lines, and assigns it to them", async () => {
            asStore(m.megaMart.token);
            await shopClient.asAnonymousUser();
            for (const sellerId of [m.acme.id, m.bolt.id, undefined]) {
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: m.kettle.variantId,
                    quantity: 1,
                    sellerId,
                });
            }
            const { eligibleShippingMethods } = await shopClient.query(shopEligibleShippingMethodsDocument);
            const codes = eligibleShippingMethods.map(sm => sm.code);
            expect(codes).toEqual(expect.arrayContaining(['acme-mv-shipping', 'bolt-mv-shipping']));

            // The Store's own method ships only the shop's line, each Seller's method the Seller's
            const ids = ['megamart-shipping', 'acme-mv-shipping', 'bolt-mv-shipping'].map(
                code => requireItem(eligibleShippingMethods.find(sm => sm.code === code)).id,
            );
            const { setOrderShippingMethod } = await shopClient.query(shopSetShippingMethodDocument, {
                shippingMethods: ids.map(shippingMethodId => ({ shippingMethodId })),
            });
            if (setOrderShippingMethod.__typename !== 'Order') {
                throw new Error(JSON.stringify(setOrderShippingMethod));
            }
            orderId = setOrderShippingMethod.id;
            const lines = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(OrderLine)
                .find({
                    where: { order: { id: numericId(orderId) } },
                    relations: { shippingLine: { shippingMethod: true } },
                    order: { id: 'ASC' },
                });
            expect(
                lines.map(l => ({
                    seller: l.sellerId == null ? null : `T_${String(l.sellerId)}`,
                    method: l.shippingLine?.shippingMethod?.code,
                })),
            ).toEqual([
                { seller: m.acme.id, method: 'acme-mv-shipping' },
                { seller: m.bolt.id, method: 'bolt-mv-shipping' },
                { seller: null, method: 'megamart-shipping' },
            ]);
        });

        it("a Store method available to Sellers is eligible for a Seller's line, and ships it", async () => {
            asStore(m.megaMart.token);
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: m.kettle.variantId,
                quantity: 1,
                sellerId: m.bolt.id,
            });
            const { eligibleShippingMethods } = await shopClient.query(shopEligibleShippingMethodsDocument);
            const codes = eligibleShippingMethods.map(sm => sm.code);
            expect(codes).toEqual(expect.arrayContaining(['megamart-mv-shipping', 'bolt-mv-shipping']));
            // Acme's method sees none of Acme's lines
            expect(codes).not.toContain('acme-mv-shipping');

            const { setOrderShippingMethod } = await shopClient.query(shopSetShippingMethodDocument, {
                shippingMethods: [
                    {
                        shippingMethodId: requireItem(
                            eligibleShippingMethods.find(sm => sm.code === 'megamart-mv-shipping'),
                        ).id,
                    },
                ],
            });
            if (setOrderShippingMethod.__typename !== 'Order') {
                throw new Error(JSON.stringify(setOrderShippingMethod));
            }
            // The Bolt line is assigned to the Store's method, which charges for it
            expect(setOrderShippingMethod.shippingWithTax).toBe(250);
            const [line] = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(OrderLine)
                .find({
                    where: { order: { id: numericId(setOrderShippingMethod.id) } },
                    relations: { shippingLine: { shippingMethod: true } },
                });
            expect(line.shippingLine?.shippingMethod?.code).toBe('megamart-mv-shipping');
        });

        it("splits the Order into a seller Order per Seller in MegaMart's Store, with the Seller's method", async () => {
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'shop', salesChannelToken: m.megaMart.token });
            const order = requireItem(await server.app.get(OrderService).findOne(ctx, numericId(orderId)));
            const created = await server.app.get(OrderSplitter).createSellerOrders(ctx, order);
            const sellerOrders = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Order)
                .find({
                    where: { id: In(created.map(o => o.id)) },
                    relations: { lines: true, shippingLines: { shippingMethod: true } },
                    order: { id: 'ASC' },
                });

            expect(
                sellerOrders.map(o => ({
                    storeId: String(o.storeId),
                    sellerId: `T_${String(o.sellerId)}`,
                    state: o.state,
                    lines: o.lines.map(l => `T_${String(l.sellerId)}`),
                    shipping: o.shippingLines.map(sl => sl.shippingMethod?.code),
                })),
            ).toEqual([
                {
                    storeId: String(numericId(m.megaMart.id)),
                    sellerId: m.acme.id,
                    state: 'ArrangingPayment',
                    lines: [m.acme.id],
                    shipping: ['acme-mv-shipping'],
                },
                {
                    storeId: String(numericId(m.megaMart.id)),
                    sellerId: m.bolt.id,
                    state: 'ArrangingPayment',
                    lines: [m.bolt.id],
                    shipping: ['bolt-mv-shipping'],
                },
            ]);
        });
    });
});

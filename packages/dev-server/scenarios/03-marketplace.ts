import {
    CurrencyCode,
    LanguageCode,
    ListingStatus,
    OwnerKind,
    StoreGlobalCatalog,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import {
    AddressBasedTaxZoneStrategy,
    CountryService,
    defaultTaxCountryCode,
    isGraphQlErrorResult,
    ListingService,
    Market,
    MarketService,
    mergeConfig,
    Order,
    OrderService,
    ProductService,
    ProductVariant,
    PromotionService,
    RequestContext,
    SalesChannelService,
    SellerService,
    StoreListingService,
    StoreService,
    TaxOrigin,
    TransactionalConnection,
    Zone,
} from '@vendure/core';
import { In, IsNull } from 'typeorm';

import { multivendorShippingEligibilityChecker } from '../example-plugins/multivendor-plugin/config/mv-shipping-eligibility-checker';
import { CONNECTED_PAYMENT_METHOD_CODE } from '../example-plugins/multivendor-plugin/constants';
import { MultivendorPlugin } from '../example-plugins/multivendor-plugin/multivendor.plugin';

import {
    createCountryTaxRate,
    createOwnedShippingMethod,
    createOwnedStockLocation,
    createProductWithVariants,
    createStorePaymentMethod,
    ensureAvailableLanguages,
    getDefaultStoreAndLocation,
    getDefaultZonesAndTaxCategory,
    setVariantStock,
} from './helpers/seed-catalog';
import { createNamedCustomer, fulfillOrderLines, placeScenarioOrder } from './helpers/seed-orders';
import { basePriceOf, createAndPopulatePriceList, setStoreBasePrices } from './helpers/seed-pricing';
import {
    createScopedAdmin,
    ensureRole,
    SELLER_OPERATOR_PERMISSIONS,
    sellerRoleAssignment,
    STANDARD_STORE_MANAGER_PERMISSIONS,
    storeRoleAssignment,
} from './helpers/seed-rbac';
import { summarizeStores } from './helpers/seed-report';
import { DevScenario } from './types';

class MarketplaceOriginTaxZoneStrategy extends AddressBasedTaxZoneStrategy {
    determineTaxCountryCode(
        ctx: RequestContext,
        market: Market,
        activeTaxZone: Zone,
        order?: Order,
        origin?: TaxOrigin,
    ): string | undefined {
        return origin?.countryCode ?? defaultTaxCountryCode(market, activeTaxZone, order);
    }
}

export const marketplaceScenario: DevScenario = {
    id: 'marketplace',
    title: 'Multi-Vendor Marketplace: Sellers, Listings & Split Orders',
    description:
        'Exercises 2 Stores (megamart + outlet), Shop own stock vs. 2 Sellers (Acme Goods & Bolt Hardware) with competing APPROVED/PENDING/PAUSED Listings, Seller base/promo PriceLists, SellerTaxOrigin overrides, and split aggregate/seller Orders.',
    configNote:
        'Requires VENDURE_SCENARIO=marketplace (activates MultivendorPlugin & MarketplaceOriginTaxZoneStrategy).',
    customizeConfig: config => ({
        ...mergeConfig(config, {
            taxOptions: {
                taxZoneStrategy: new MarketplaceOriginTaxZoneStrategy(),
            },
        }),
        plugins: [
            MultivendorPlugin.init({
                platformFeePercent: 10,
                platformFeeSKU: 'FEE',
            }),
            ...(config.plugins ?? []),
        ],
    }),
    seed: async scenario => {
        const storeService = scenario.app.get(StoreService);
        const marketService = scenario.app.get(MarketService);
        const sellerService = scenario.app.get(SellerService);
        const listingService = scenario.app.get(ListingService);
        const productService = scenario.app.get(ProductService);
        const storeListingService = scenario.app.get(StoreListingService);
        const countryService = scenario.app.get(CountryService);
        const salesChannelService = scenario.app.get(SalesChannelService);
        const promotionService = scenario.app.get(PromotionService);
        const orderService = scenario.app.get(OrderService);
        const connection = scenario.app.get(TransactionalConnection);

        await ensureAvailableLanguages(scenario, [LanguageCode.en, LanguageCode.fr]);
        const { europeZone, standardTax } = await getDefaultZonesAndTaxCategory(scenario);
        await createCountryTaxRate(scenario, {
            name: 'Germany Standard VAT (19%)',
            countryCode: 'DE',
            rate: 19,
            categoryId: standardTax.id,
        });
        await createCountryTaxRate(scenario, {
            name: 'France Standard VAT (20%)',
            countryCode: 'FR',
            rate: 20,
            categoryId: standardTax.id,
        });
        await createCountryTaxRate(scenario, {
            name: 'Netherlands Standard VAT (21%)',
            countryCode: 'NL',
            rate: 21,
            categoryId: standardTax.id,
        });
        const { items: countries } = await countryService.findAll(scenario.globalCtx, { take: 300 });
        const deCountry = countries.find(c => c.code === 'DE');
        const frCountry = countries.find(c => c.code === 'FR');

        const { defaultStore, defaultLocation } = await getDefaultStoreAndLocation(scenario);

        // Store 1: megamart (update default store to EUR, DE tax-inclusive)
        const megamart = await storeService.update(scenario.globalCtx, {
            id: defaultStore.id,
            code: 'megamart',
            globalCatalog: StoreGlobalCatalog.ALL,
        });
        if (!megamart.defaultMarketId) {
            throw new Error('Expected megamart to have a defaultMarketId');
        }
        const megamartCtx = await scenario.createAdminCtx({ storeId: megamart.id });

        await marketService.update(megamartCtx, {
            id: megamart.defaultMarketId,
            code: 'megamart-de',
            currencyCode: CurrencyCode.EUR,
            pricesIncludeTax: true,
            taxCountryCode: 'DE',
            defaultTaxZoneId: europeZone.id,
            defaultShippingZoneId: europeZone.id,
            countryIds: deCountry ? [deCountry.id] : [],
        });

        const megamartFr = await marketService.create(megamartCtx, {
            storeId: megamart.id,
            code: 'megamart-fr',
            currencyCode: CurrencyCode.EUR,
            defaultLanguageCode: LanguageCode.en,
            availableLanguageCodes: [LanguageCode.en, LanguageCode.fr],
            pricesIncludeTax: true,
            taxCountryCode: 'FR',
            defaultTaxZoneId: europeZone.id,
            defaultShippingZoneId: europeZone.id,
            countryIds: frCountry ? [frCountry.id] : [],
        });

        // Store 2: outlet (SELECTED catalog, shows a Seller operating across 2 Stores)
        const outlet = await storeService.create(scenario.globalCtx, {
            code: 'outlet',
            token: 'outlet-token',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.EUR,
            pricesIncludeTax: true,
            taxCountryCode: 'DE',
            defaultTaxZoneId: europeZone.id,
            defaultShippingZoneId: europeZone.id,
            globalCatalog: StoreGlobalCatalog.SELECTED,
        });
        const outletCtx = await scenario.createAdminCtx({ storeId: outlet.id });

        // Ensure connected-payment-method exists on outlet too (MultivendorPlugin auto-creates it on store 1)
        await createStorePaymentMethod(scenario, outlet.id, {
            code: CONNECTED_PAYMENT_METHOD_CODE,
            name: 'Connected Payments',
            handlerCode: 'mv-connect-payment-method',
        });

        // Shop's own multivendor shipping method in megamart + platform-fulfilled method available to Sellers
        const shopShipping = await createOwnedShippingMethod(
            scenario,
            {
                code: 'megamart-own-shipping',
                name: 'MegaMart Express (Shop Warehouse)',
                rate: 590,
                owner: { kind: OwnerKind.STORE, storeId: megamart.id },
                checkerCode: multivendorShippingEligibilityChecker.code,
                availableToSellers: false,
            },
            megamartCtx,
        );
        await createOwnedShippingMethod(
            scenario,
            {
                code: 'megamart-platform-fulfill',
                name: 'MegaMart Platform Fulfillment (Seller-Eligible)',
                rate: 390,
                owner: { kind: OwnerKind.STORE, storeId: megamart.id },
                checkerCode: multivendorShippingEligibilityChecker.code,
                availableToSellers: true,
            },
            megamartCtx,
        );
        await createOwnedShippingMethod(
            scenario,
            {
                code: 'outlet-pickup',
                name: 'Outlet Collection Point (Seller-Eligible)',
                rate: 0,
                owner: { kind: OwnerKind.STORE, storeId: outlet.id },
                checkerCode: multivendorShippingEligibilityChecker.code,
                availableToSellers: true,
            },
            outletCtx,
        );
        const outletLocation = await createOwnedStockLocation(scenario, {
            name: 'Outlet Consolidation Depot',
            owner: { kind: OwnerKind.STORE, storeId: outlet.id },
        });

        // Price global products in megamart EUR base list
        const { items: globalProducts } = await productService.findAll(scenario.globalCtx, { take: 15 });
        const globalVariants = await connection.rawConnection.getRepository(ProductVariant).find({
            where: { productId: In(globalProducts.map(p => p.id)), deletedAt: IsNull() },
            order: { id: 'ASC' },
        });
        if (globalProducts.length < 2 || globalVariants.length < 5) {
            throw new Error(
                `Expected at least 2 products and 5 variants in marketplace, found ${globalProducts.length} products and ${globalVariants.length} variants`,
            );
        }
        await setStoreBasePrices(
            scenario,
            megamart.id,
            CurrencyCode.EUR,
            globalVariants.map(v => ({
                productVariantId: v.id,
                price: basePriceOf(v.price),
            })),
        );

        // List first 2 global products in outlet too
        const outletProductIds = new Set(globalProducts.slice(0, 2).map(p => String(p.id)));
        await storeListingService.setProductsStoreListing(scenario.globalCtx, {
            productIds: globalProducts.slice(0, 2).map(p => p.id),
            storeIds: [outlet.id],
            status: StoreListingStatus.LISTED,
        });
        await setStoreBasePrices(
            scenario,
            outlet.id,
            CurrencyCode.EUR,
            globalVariants
                .filter(v => outletProductIds.has(String(v.productId)))
                .map(v => ({ productVariantId: v.id, price: basePriceOf(v.price) })),
        );

        // Create Seller 1: Acme Goods (with FR SellerTaxOrigin override in megamart-fr)
        const acme = await sellerService.create(scenario.globalCtx, {
            name: 'Acme Goods',
            countryCode: 'DE',
            taxOrigins: [{ marketId: megamartFr.id, countryCode: 'FR' }],
            customFields: { connectedAccountId: 'acct_acme_demo_001' } as any,
        });
        const acmeLocation = await createOwnedStockLocation(scenario, {
            name: 'Acme Fulfillment Center',
            owner: { kind: OwnerKind.SELLER, sellerId: acme.id },
        });
        const acmeShipping = await createOwnedShippingMethod(scenario, {
            code: 'acme-parcel',
            name: 'Acme Parcel Delivery',
            rate: 450,
            owner: { kind: OwnerKind.SELLER, sellerId: acme.id },
            checkerCode: multivendorShippingEligibilityChecker.code,
        });

        // Create Seller 2: Bolt Hardware
        const bolt = await sellerService.create(scenario.globalCtx, {
            name: 'Bolt Hardware',
            countryCode: 'NL',
            customFields: { connectedAccountId: 'acct_bolt_demo_002' } as any,
        });
        const boltLocation = await createOwnedStockLocation(scenario, {
            name: 'Bolt Rotterdam Hub',
            owner: { kind: OwnerKind.SELLER, sellerId: bolt.id },
        });
        const boltShipping = await createOwnedShippingMethod(scenario, {
            code: 'bolt-courier',
            name: 'Bolt Courier',
            rate: 650,
            owner: { kind: OwnerKind.SELLER, sellerId: bolt.id },
            checkerCode: multivendorShippingEligibilityChecker.code,
        });

        // Create Seller-owned exclusive product for Acme
        const { variants: acmeOwnedVariants } = await createProductWithVariants(scenario, {
            name: 'Acme Signature Ceramic Kettle',
            slug: 'acme-signature-kettle',
            owner: { kind: OwnerKind.SELLER, sellerId: acme.id },
            taxCategoryId: standardTax.id,
            variants: [{ sku: 'ACME-KETTLE-01', name: 'Acme Ceramic Kettle (Matte Black)' }],
        });

        // Create Listings & Seller Base PriceLists
        const featuredVariants = globalVariants.slice(0, 6);
        const acmePriceEntries: Array<{ productVariantId: string; price: number }> = [];
        const boltPriceEntries: Array<{ productVariantId: string; price: number }> = [];

        // Acme: APPROVED listings in megamart (10% below shop; variant[2] cheapest at €10 but out of stock for fallback UX)
        for (let idx = 0; idx < Math.min(4, featuredVariants.length); idx++) {
            const v = featuredVariants[idx];
            const l = await listingService.create(megamartCtx, {
                productVariantId: v.id,
                storeId: megamart.id,
                sellerId: acme.id,
            });
            await listingService.setStatus(megamartCtx, l.id, ListingStatus.APPROVED);
            // Variant[2] deliberately has 0 stock at Acme while Shop has fallback stock
            await setVariantStock(scenario, v.id, acmeLocation.id, idx === 2 ? 0 : 40);
            acmePriceEntries.push({
                productVariantId: String(v.id),
                price: idx === 2 ? 1000 : Math.round(basePriceOf(v.price) * 0.9),
            });
        }
        // Keep Shop fallback stock on featuredVariants[0..3]
        for (const v of featuredVariants.slice(0, 4)) {
            await setVariantStock(scenario, v.id, defaultLocation.id, 50);
        }
        // Acme also lists in outlet Store
        const outletListing = await listingService.create(outletCtx, {
            productVariantId: featuredVariants[0].id,
            storeId: outlet.id,
            sellerId: acme.id,
        });
        await listingService.setStatus(outletCtx, outletListing.id, ListingStatus.APPROVED);
        // Acme exclusive product listing in megamart
        const acmeOwnedListing = await listingService.create(megamartCtx, {
            productVariantId: acmeOwnedVariants[0].id,
            storeId: megamart.id,
            sellerId: acme.id,
        });
        await listingService.setStatus(megamartCtx, acmeOwnedListing.id, ListingStatus.APPROVED);
        await setVariantStock(scenario, acmeOwnedVariants[0].id, acmeLocation.id, 25);
        acmePriceEntries.push({ productVariantId: String(acmeOwnedVariants[0].id), price: 4200 });

        await createAndPopulatePriceList(scenario, {
            name: 'Acme Base List (EUR)',
            code: 'acme-base-eur',
            currencyCode: CurrencyCode.EUR,
            owner: { kind: OwnerKind.SELLER, sellerId: acme.id },
            pricesIncludeTax: true,
            isBase: true,
            entries: acmePriceEntries,
        });
        await createAndPopulatePriceList(scenario, {
            name: 'Acme France Launch Promo (-10%)',
            code: 'acme-fr-promo',
            currencyCode: CurrencyCode.EUR,
            owner: { kind: OwnerKind.SELLER, sellerId: acme.id },
            marketIds: [megamartFr.id],
            pricesIncludeTax: true,
            priority: 15,
            percentageAdjustment: 10,
        });

        // Store-owned Promotion (funder = Store) & Seller-owned Promotion (funder = Seller)
        await promotionService.createPromotion(megamartCtx, {
            owner: { kind: OwnerKind.STORE, storeId: megamart.id },
            enabled: true,
            couponCode: 'MEGA10',
            conditions: [],
            actions: [{ code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '10' }] }],
            translations: [{ languageCode: LanguageCode.en, name: 'MegaMart 10% Store Discount' }],
        });
        await promotionService.createPromotion(scenario.globalCtx, {
            owner: { kind: OwnerKind.SELLER, sellerId: acme.id },
            enabled: true,
            couponCode: 'ACME15',
            conditions: [],
            actions: [{ code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '15' }] }],
            translations: [{ languageCode: LanguageCode.en, name: 'Acme Goods 15% Seller Discount' }],
        });

        // Bolt: 2 APPROVED competing listings, 2 PENDING awaiting approval, 1 PAUSED
        for (let i = 0; i < Math.min(5, featuredVariants.length); i++) {
            const v = featuredVariants[i];
            const listing = await listingService.create(megamartCtx, {
                productVariantId: v.id,
                storeId: megamart.id,
                sellerId: bolt.id,
            });
            if (i < 2) {
                await listingService.setStatus(megamartCtx, listing.id, ListingStatus.APPROVED);
            } else if (i === 2) {
                await listingService.setStatus(megamartCtx, listing.id, ListingStatus.APPROVED);
                await listingService.setStatus(megamartCtx, listing.id, ListingStatus.PAUSED);
            }
            await setVariantStock(scenario, v.id, boltLocation.id, 30);
            boltPriceEntries.push({
                productVariantId: String(v.id),
                price: Math.round(basePriceOf(v.price) * 0.95),
            });
        }

        await createAndPopulatePriceList(scenario, {
            name: 'Bolt Base List (EUR)',
            code: 'bolt-base-eur',
            currencyCode: CurrencyCode.EUR,
            owner: { kind: OwnerKind.SELLER, sellerId: bolt.id },
            pricesIncludeTax: true,
            isBase: true,
            entries: boltPriceEntries,
        });

        // Place multi-seller orders across megamart-de, megamart-fr, and outlet
        const buyer = await createNamedCustomer(scenario, megamart.id, {
            firstName: 'Mia',
            lastName: 'Marketplace',
            emailAddress: 'mia.buyer@example.com',
            countryCode: 'DE',
        });
        const frBuyer = await createNamedCustomer(scenario, megamart.id, {
            firstName: 'Claire',
            lastName: 'Dupont',
            emailAddress: 'claire.fr@example.com',
            countryCode: 'FR',
            city: 'Lyon',
        });

        const megamartChannel = megamart.defaultSalesChannelId
            ? await salesChannelService.findOne(megamartCtx, megamart.defaultSalesChannelId)
            : undefined;
        const outletChannel = outlet.defaultSalesChannelId
            ? await salesChannelService.findOne(outletCtx, outlet.defaultSalesChannelId)
            : undefined;
        if (!megamartChannel || !outletChannel) {
            throw new Error('Expected default SalesChannels on megamart and outlet');
        }

        // Order 1 (DE): Shop + Acme + Bolt split order with MEGA10 store promotion; Acme ships while Bolt stays PaymentSettled
        const aggOrder1 = await placeScenarioOrder(scenario, {
            salesChannelToken: megamartChannel.token,
            marketCode: 'megamart-de',
            customer: buyer,
            countryCode: 'DE',
            lines: [
                { productVariantId: featuredVariants[3].id, quantity: 1 },
                { productVariantId: featuredVariants[1].id, quantity: 1, sellerId: acme.id },
                { productVariantId: featuredVariants[0].id, quantity: 1, sellerId: bolt.id },
            ],
            shippingMethodIds: [shopShipping.id, acmeShipping.id, boltShipping.id],
            paymentMethodCode: CONNECTED_PAYMENT_METHOD_CODE,
            couponCodes: ['MEGA10'],
        });
        const sellerOrders1 = await orderService.getSellerOrders(megamartCtx, aggOrder1);
        const acmeSo1 = sellerOrders1.find(so => String(so.sellerId) === String(acme.id));
        if (!acmeSo1) {
            throw new Error(`Expected Acme SellerOrder on aggregate order ${aggOrder1.code}`);
        }
        await fulfillOrderLines(scenario, megamartCtx, acmeSo1.id, {
            targetState: 'Shipped',
            trackingCode: 'ACME-DE-1001',
        });

        // Order 2 (FR): Acme (FR SellerTaxOrigin 20% VAT + acme-fr-promo) + Bolt (NL 21% VAT), with cancelled line + pending refund on Bolt
        const aggOrder2 = await placeScenarioOrder(scenario, {
            salesChannelToken: megamartChannel.token,
            marketCode: megamartFr.code,
            customer: frBuyer,
            countryCode: 'FR',
            lines: [
                { productVariantId: featuredVariants[1].id, quantity: 1, sellerId: acme.id },
                { productVariantId: featuredVariants[0].id, quantity: 2, sellerId: bolt.id },
            ],
            shippingMethodIds: [acmeShipping.id, boltShipping.id],
            paymentMethodCode: CONNECTED_PAYMENT_METHOD_CODE,
        });
        const sellerOrders2 = await orderService.getSellerOrders(megamartCtx, aggOrder2);
        const boltSo2 = sellerOrders2.find(so => String(so.sellerId) === String(bolt.id));
        if (!boltSo2) {
            throw new Error(`Expected Bolt SellerOrder on aggregate order ${aggOrder2.code}`);
        }
        const fullBoltSo2 = await orderService.findOne(megamartCtx, boltSo2.id, ['lines', 'payments']);
        const firstLine = fullBoltSo2?.lines[0];
        const payment = fullBoltSo2?.payments[0];
        if (!firstLine || !payment) {
            throw new Error(`Expected line and payment on Bolt SellerOrder ${boltSo2.code}`);
        }
        const cancelRes = await orderService.cancelOrder(megamartCtx, {
            orderId: boltSo2.id,
            lines: [{ orderLineId: firstLine.id, quantity: 1 }],
            reason: 'Partial Rotterdam stock adjustment',
        });
        if (isGraphQlErrorResult(cancelRes)) {
            throw new Error(`cancelOrder failed: ${cancelRes.message}`);
        }
        const refundRes = await orderService.refundOrder(megamartCtx, {
            paymentId: payment.id,
            amount: Math.min(payment.amount, firstLine.unitPriceWithTax),
            lines: [{ orderLineId: firstLine.id, quantity: 1 }],
            reason: 'Refund for cancelled unit',
        });
        if (isGraphQlErrorResult(refundRes)) {
            throw new Error(`refundOrder failed: ${refundRes.message}`);
        }

        // Open FR cart holding Acme-exclusive SKU (ACME-KETTLE-01)
        await placeScenarioOrder(scenario, {
            salesChannelToken: megamartChannel.token,
            marketCode: megamartFr.code,
            customer: frBuyer,
            countryCode: 'FR',
            lines: [{ productVariantId: acmeOwnedVariants[0].id, quantity: 1, sellerId: acme.id }],
            paymentMethodCode: CONNECTED_PAYMENT_METHOD_CODE,
            leaveAsCart: true,
        });

        await setVariantStock(scenario, featuredVariants[0].id, outletLocation.id, 20);
        await placeScenarioOrder(scenario, {
            salesChannelToken: outletChannel.token,
            customer: buyer,
            countryCode: 'DE',
            lines: [{ productVariantId: featuredVariants[0].id, quantity: 1, sellerId: acme.id }],
            shippingMethodIds: [acmeShipping.id],
            paymentMethodCode: CONNECTED_PAYMENT_METHOD_CODE,
        });

        // Scoped Administrators: Marketplace Moderator + Seller Operators
        const modRole = await ensureRole(scenario, {
            code: 'marketplace-moderator',
            description: 'Marketplace Store Moderator',
            permissions: STANDARD_STORE_MANAGER_PERMISSIONS,
        });
        const sellerRole = await ensureRole(scenario, {
            code: 'seller-operator',
            description: 'Third-Party Seller Operator',
            permissions: SELLER_OPERATOR_PERMISSIONS,
        });

        await createScopedAdmin(scenario, {
            firstName: 'Morgan',
            lastName: 'Moderator',
            emailAddress: 'megamart-mod@vendure.local',
            password: 'test',
            roleAssignments: [storeRoleAssignment(modRole.id, megamart.id)],
        });
        await createScopedAdmin(scenario, {
            firstName: 'Ada',
            lastName: 'Acme',
            emailAddress: 'acme@vendure.local',
            password: 'test',
            roleAssignments: [sellerRoleAssignment(sellerRole.id, acme.id)],
        });
        await createScopedAdmin(scenario, {
            firstName: 'Ben',
            lastName: 'Bolt',
            emailAddress: 'bolt@vendure.local',
            password: 'test',
            roleAssignments: [sellerRoleAssignment(sellerRole.id, bolt.id)],
        });

        return {
            stores: await summarizeStores(scenario),
            credentials: [
                { role: 'Global SuperAdmin', email: 'superadmin', password: 'superadmin', scope: 'Global' },
                {
                    role: 'Marketplace Moderator (ApproveListing)',
                    email: 'megamart-mod@vendure.local',
                    password: 'test',
                    scope: 'Store: megamart',
                },
                {
                    role: 'Seller Operator (2 Stores)',
                    email: 'acme@vendure.local',
                    password: 'test',
                    scope: `Seller: ${acme.name}`,
                },
                {
                    role: 'Seller Operator (Pending/Paused)',
                    email: 'bolt@vendure.local',
                    password: 'test',
                    scope: `Seller: ${bolt.name}`,
                },
                {
                    role: 'Customer (DE + outlet)',
                    email: 'mia.buyer@example.com',
                    password: 'test',
                    scope: 'megamart + outlet',
                },
                {
                    role: 'Customer (FR)',
                    email: 'claire.fr@example.com',
                    password: 'test',
                    scope: 'megamart-fr',
                },
            ],
            highlights: [
                `Sign in as acme@vendure.local or bolt@vendure.local to experience Seller-scoped Dashboard UX: "My listings", Seller base & FR promo PriceLists, ACME15 Seller Promotion, Seller StockLocation, and cross-store Orders (megamart + outlet).`,
                `Sign in as megamart-mod@vendure.local to approve Bolt's PENDING Listings, see megamart-platform-fulfill (availableToSellers: true), inspect split Orders (Acme Shipped vs. Bolt PaymentSettled -> PartiallyShipped aggregate; Bolt partial cancel + Pending refund in FR order), and Discount.funder on MEGA10.`,
                `Check MarketplaceOriginTaxZoneStrategy across DE (19%), FR (20% Acme SellerTaxOrigin), and NL (21% Bolt), plus out-of-stock €10 Acme fallback on variant[2].`,
            ],
        };
    },
};

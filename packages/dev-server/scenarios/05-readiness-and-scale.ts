import {
    CurrencyCode,
    LanguageCode,
    ListingStatus,
    OwnerKind,
    PriceListEntryType,
    StoreGlobalCatalog,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import {
    CountryService,
    CustomerPoolService,
    isGraphQlErrorResult,
    ListingService,
    MarketService,
    ProductVariant,
    PromotionService,
    SalesChannelService,
    SellerService,
    StoreListingService,
    StoreReadinessService,
    StoreService,
    TransactionalConnection,
    ZoneService,
} from '@vendure/core';

import { reindexAndSettleSearch } from './helpers/search-settle';
import {
    createOwnedShippingMethod,
    createOwnedStockLocation,
    createStorePaymentMethod,
    getDefaultStoreAndLocation,
    getDefaultZonesAndTaxCategory,
    setVariantStock,
} from './helpers/seed-catalog';
import { createNamedCustomer, placeScenarioOrder } from './helpers/seed-orders';
import { createAndPopulatePriceList, setStoreBasePrices } from './helpers/seed-pricing';
import {
    createScopedAdmin,
    ensureRole,
    STANDARD_STORE_MANAGER_PERMISSIONS,
    storeRoleAssignment,
} from './helpers/seed-rbac';
import { summarizeStores } from './helpers/seed-report';
import { DevScenario } from './types';

export const readinessAndScaleScenario: DevScenario = {
    id: 'readiness-and-scale',
    title: 'Store Readiness Gaps & High-Cardinality Scale',
    description:
        'Combines misconfigured Stores (broken-store ERRORs/WARNINGs + warning-only-store WARNINGs) for StoreReadinessService testing with 21 Stores, 3 CustomerPools, and 12 Sellers for ScopeSwitcher/table pagination.',
    settlesSearchInSeed: true,
    seed: async scenario => {
        const storeService = scenario.app.get(StoreService);
        const marketService = scenario.app.get(MarketService);
        const salesChannelService = scenario.app.get(SalesChannelService);
        const customerPoolService = scenario.app.get(CustomerPoolService);
        const sellerService = scenario.app.get(SellerService);
        const listingService = scenario.app.get(ListingService);
        const promotionService = scenario.app.get(PromotionService);
        const connection = scenario.app.get(TransactionalConnection);
        const storeListingService = scenario.app.get(StoreListingService);
        const storeReadinessService = scenario.app.get(StoreReadinessService);
        const countryService = scenario.app.get(CountryService);
        const zoneService = scenario.app.get(ZoneService);

        const { europeZone, americasZone, asiaZone } = await getDefaultZonesAndTaxCategory(scenario);
        const { defaultStore, defaultLocation } = await getDefaultStoreAndLocation(scenario);
        const { items: countries } = await countryService.findAll(scenario.globalCtx, { take: 300 });
        const chCountry = countries.find(c => c.code === 'CH');
        if (!chCountry) {
            throw new Error('Expected country CH to exist for broken-store readiness check');
        }
        // Intentionally load all non-deleted global variants so ALL-catalog regional stores price
        // the full seed catalog across both Markets.
        const variants = await connection.rawConnection
            .getRepository(ProductVariant)
            .createQueryBuilder('variant')
            .innerJoin('variant.product', 'product')
            .where('variant.deletedAt IS NULL')
            .andWhere('product.deletedAt IS NULL')
            .andWhere('product.ownerStoreId IS NULL')
            .andWhere('product.ownerSellerId IS NULL')
            .orderBy('variant.id', 'ASC')
            .getMany();
        if (!variants.length) {
            throw new Error('Expected at least 1 global ProductVariant in readiness-and-scale');
        }
        const selectedProductVariants = variants.filter(
            v => String(v.productId) === String(variants[0].productId),
        );

        // 1. Keep default store healthy
        const healthyStore = await storeService.update(scenario.globalCtx, {
            id: defaultStore.id,
            code: 'healthy-flagship',
        });

        // 2. Create broken-store with intentional StoreReadiness ERROR + WARNING gaps
        const brokenStore = await storeService.create(scenario.globalCtx, {
            code: 'broken-store',
            token: 'broken-store-token',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.CHF,
            pricesIncludeTax: true,
            taxCountryCode: 'CH',
            defaultTaxZoneId: europeZone.id,
            defaultShippingZoneId: europeZone.id,
            globalCatalog: StoreGlobalCatalog.ALL,
        });
        const brokenCtx = await scenario.createAdminCtx({ storeId: brokenStore.id });

        // Store-owned unrated CH Zone + empty Zone -> triggers store.tax.no-rate, store.tax.inclusive-rate-unknown, store.zone.no-enabled-country
        const unratedChZone = await zoneService.create(brokenCtx, {
            name: 'Switzerland (Unrated)',
            owner: { kind: OwnerKind.STORE, storeId: brokenStore.id },
            memberIds: [chCountry.id],
        });
        await zoneService.create(brokenCtx, {
            name: 'Empty Shipping Zone',
            owner: { kind: OwnerKind.STORE, storeId: brokenStore.id },
            memberIds: [],
        });

        const locA = await createOwnedStockLocation(scenario, {
            name: 'Broken Store North Depot',
            owner: { kind: OwnerKind.STORE, storeId: brokenStore.id },
        });
        const locB = await createOwnedStockLocation(scenario, {
            name: 'Broken Store South Depot',
            owner: { kind: OwnerKind.STORE, storeId: brokenStore.id },
        });

        if (!brokenStore.defaultMarketId) {
            throw new Error('Expected brokenStore to have a defaultMarketId');
        }
        await marketService.update(brokenCtx, {
            id: brokenStore.defaultMarketId,
            defaultTaxZoneId: unratedChZone.id,
            stockLocationIds: [locA.id],
        });
        await salesChannelService.create(brokenCtx, {
            storeId: brokenStore.id,
            code: 'broken-kiosk',
            token: 'broken-kiosk-token',
            stockLocationIds: [locB.id],
        });

        // Create Clashing Seller + its SUMMER20 promotion BEFORE creating Stores' SUMMER20 promotions or Listings
        // (approving a Listing does not block an existing coupon clash, which triggers store.seller-coupon-code-clash)
        const clashSeller = await sellerService.create(scenario.globalCtx, {
            name: 'Clashing Seller Ltd',
            countryCode: 'CH',
        });
        const sellerSummerPromo = await promotionService.createPromotion(scenario.globalCtx, {
            owner: { kind: OwnerKind.SELLER, sellerId: clashSeller.id },
            enabled: true,
            couponCode: 'SUMMER20',
            conditions: [],
            actions: [{ code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '10' }] }],
            translations: [{ languageCode: LanguageCode.en, name: 'Seller Summer 20 Clash' }],
        });
        if (isGraphQlErrorResult(sellerSummerPromo)) {
            throw new Error(`Failed to create clashSeller SUMMER20: ${sellerSummerPromo.message}`);
        }
        const brokenSummerPromo = await promotionService.createPromotion(brokenCtx, {
            owner: { kind: OwnerKind.STORE, storeId: brokenStore.id },
            enabled: true,
            couponCode: 'SUMMER20',
            conditions: [],
            actions: [{ code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '20' }] }],
            translations: [{ languageCode: LanguageCode.en, name: 'Store Summer 20' }],
        });
        if (isGraphQlErrorResult(brokenSummerPromo)) {
            throw new Error(`Failed to create brokenStore SUMMER20: ${brokenSummerPromo.message}`);
        }
        const clashListing = await listingService.create(brokenCtx, {
            productVariantId: variants[0].id,
            storeId: brokenStore.id,
            sellerId: clashSeller.id,
        });
        await listingService.setStatus(brokenCtx, clashListing.id, ListingStatus.APPROVED);

        // 2b. Create warning-only-store (ready: true, WARNINGs only, zero ERRORs)
        const warningStore = await storeService.create(scenario.globalCtx, {
            code: 'warning-only-store',
            token: 'warning-only-store-token',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.EUR,
            pricesIncludeTax: false,
            // US taxCountryCode is outside defaultTaxZone (europeZone) -> store.market.tax-country-outside-default-zone WARNING
            taxCountryCode: 'US',
            defaultTaxZoneId: europeZone.id,
            defaultShippingZoneId: europeZone.id,
            globalCatalog: StoreGlobalCatalog.SELECTED,
        });
        const warningCtx = await scenario.createAdminCtx({ storeId: warningStore.id });
        const warningLoc = await createOwnedStockLocation(scenario, {
            name: 'Warning Store Depot',
            owner: { kind: OwnerKind.STORE, storeId: warningStore.id },
        });
        await createStorePaymentMethod(scenario, warningStore.id, {
            code: 'warning-payment',
            name: 'Standard Payment',
            handlerCode: 'dummy-payment-handler',
        });
        await createOwnedShippingMethod(
            scenario,
            {
                code: 'warning-express',
                name: 'Warning Store Express',
                rate: 500,
                owner: { kind: OwnerKind.STORE, storeId: warningStore.id },
            },
            warningCtx,
        );
        const warnSummerPromo = await promotionService.createPromotion(warningCtx, {
            owner: { kind: OwnerKind.STORE, storeId: warningStore.id },
            enabled: true,
            couponCode: 'SUMMER20',
            conditions: [],
            actions: [{ code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '15' }] }],
            translations: [{ languageCode: LanguageCode.en, name: 'Warning Store Summer 20' }],
        });
        if (isGraphQlErrorResult(warnSummerPromo)) {
            throw new Error(`Failed to create warningStore SUMMER20: ${warnSummerPromo.message}`);
        }
        await storeListingService.setProductsStoreListing(scenario.globalCtx, {
            productIds: [variants[0].productId],
            storeIds: [warningStore.id],
            status: StoreListingStatus.LISTED,
        });
        await setVariantStock(scenario, variants[0].id, warningLoc.id, 100);
        await setStoreBasePrices(scenario, warningStore.id, CurrencyCode.EUR, [
            { productVariantId: variants[0].id, price: 2999 },
        ]);
        // Price rises with quantity -> store.price-rises-with-quantity WARNING
        await createAndPopulatePriceList(
            scenario,
            {
                name: 'Inverted Tier Anomaly List',
                code: 'warning-rising-qty',
                currencyCode: CurrencyCode.EUR,
                owner: { kind: OwnerKind.STORE, storeId: warningStore.id },
                pricesIncludeTax: false,
                priority: 10,
                entries: [
                    {
                        productVariantId: variants[0].id,
                        type: PriceListEntryType.FIXED_PRICE,
                        price: 2500,
                        minQuantity: 1,
                    },
                    {
                        productVariantId: variants[0].id,
                        type: PriceListEntryType.FIXED_PRICE,
                        price: 3900,
                        minQuantity: 10,
                    },
                ],
            },
            warningCtx,
        );
        // Approve clashSeller with EUR base price AFTER Promotions -> emits SUMMER20 clash WARNING cleanly
        await createAndPopulatePriceList(scenario, {
            name: 'Clashing Seller Base (EUR)',
            code: 'clash-seller-base-eur',
            currencyCode: CurrencyCode.EUR,
            owner: { kind: OwnerKind.SELLER, sellerId: clashSeller.id },
            pricesIncludeTax: false,
            isBase: true,
            entries: [{ productVariantId: variants[0].id, price: 2799 }],
        });
        const warnSellerListing = await listingService.create(warningCtx, {
            productVariantId: variants[0].id,
            storeId: warningStore.id,
            sellerId: clashSeller.id,
        });
        await listingService.setStatus(warningCtx, warnSellerListing.id, ListingStatus.APPROVED);

        // 3. Scale: 2 extra CustomerPools, 18 additional healthy Stores (21 total) with 2 Markets + 2 SalesChannels each
        const emeaPool = await customerPoolService.create(scenario.globalCtx, { code: 'emea-pool' });
        const apacPool = await customerPoolService.create(scenario.globalCtx, { code: 'apac-pool' });
        const pools = [undefined, emeaPool.id, apacPool.id];
        const zones = [americasZone.id, europeZone.id, asiaZone.id];
        const currencies = [CurrencyCode.USD, CurrencyCode.EUR, CurrencyCode.JPY];
        const taxCountries = ['US', 'DE', 'JP'];
        const regionalStoreIds: Array<string | number> = [];

        for (let i = 1; i <= 18; i++) {
            const idx = i % 3;
            const b2bCurrency = currencies[(idx + 1) % 3];
            const code = `region-store-${String(i).padStart(2, '0')}`;
            const s = await storeService.create(scenario.globalCtx, {
                code,
                token: `${code}-web`,
                poolId: pools[idx],
                defaultLanguageCode: LanguageCode.en,
                currencyCode: currencies[idx],
                pricesIncludeTax: idx !== 0,
                taxCountryCode: taxCountries[idx],
                defaultTaxZoneId: zones[idx],
                defaultShippingZoneId: zones[idx],
                globalCatalog: i % 2 === 0 ? StoreGlobalCatalog.ALL : StoreGlobalCatalog.SELECTED,
            });
            regionalStoreIds.push(s.id);
            const sCtx = await scenario.createAdminCtx({ storeId: s.id });
            await marketService.create(sCtx, {
                storeId: s.id,
                code: `${code}-b2b`,
                currencyCode: b2bCurrency,
                defaultLanguageCode: LanguageCode.en,
                pricesIncludeTax: false,
                taxCountryCode: taxCountries[idx],
                defaultTaxZoneId: zones[idx],
                defaultShippingZoneId: zones[idx],
            });
            await salesChannelService.create(sCtx, {
                storeId: s.id,
                code: `${code}-app`,
                token: `${code}-app-token`,
            });
            const rLoc = await createOwnedStockLocation(scenario, {
                name: `${code} Warehouse`,
                owner: { kind: OwnerKind.STORE, storeId: s.id },
            });
            await createStorePaymentMethod(scenario, s.id, {
                code: `${code}-payment`,
                name: 'Standard Payment',
                handlerCode: 'dummy-payment-handler',
            });
            await createOwnedShippingMethod(
                scenario,
                {
                    code: `${code}-shipping`,
                    name: `${code} Standard Shipping`,
                    rate: 750,
                    owner: { kind: OwnerKind.STORE, storeId: s.id },
                },
                sCtx,
            );
            const isAllCatalog = i % 2 === 0;
            if (!isAllCatalog) {
                await storeListingService.setProductsStoreListing(scenario.globalCtx, {
                    productIds: [variants[0].productId],
                    storeIds: [s.id],
                    status: StoreListingStatus.LISTED,
                });
            }
            const priceVariants = isAllCatalog ? variants : selectedProductVariants;
            const stockVariants = isAllCatalog ? [variants[0]] : selectedProductVariants;
            for (const v of stockVariants) {
                await setVariantStock(scenario, v.id, rLoc.id, 100);
            }
            await setStoreBasePrices(
                scenario,
                s.id,
                currencies[idx],
                priceVariants.map(v => ({ productVariantId: v.id, price: 3500 })),
            );
            await setStoreBasePrices(
                scenario,
                s.id,
                b2bCurrency,
                priceVariants.map(v => ({ productVariantId: v.id, price: 3200 })),
            );
            if (i <= 3) {
                if (!s.defaultSalesChannelId) {
                    throw new Error(`Expected defaultSalesChannelId on ${code}`);
                }
                const ch = await salesChannelService.findOne(sCtx, s.defaultSalesChannelId);
                if (!ch) {
                    throw new Error(`Expected SalesChannel on ${code}`);
                }
                const rBuyer = await createNamedCustomer(scenario, s.id, {
                    firstName: `Buyer${i}`,
                    lastName: 'Regional',
                    emailAddress: `buyer.${code}@example.com`,
                    countryCode: taxCountries[idx],
                });
                await placeScenarioOrder(scenario, {
                    salesChannelToken: ch.token,
                    customer: rBuyer,
                    countryCode: taxCountries[idx],
                    lines: [{ productVariantId: variants[0].id, quantity: 1 }],
                    paymentMethodCode: `${code}-payment`,
                    settlePayment: true,
                });
            }
        }

        // Regional non-superadmin assigned to 12 region-stores for multi-store ScopeSwitcher UX
        const emeaOpsRole = await ensureRole(scenario, {
            code: 'regional-store-ops',
            description: 'Regional Operations Manager (12 Assigned Stores)',
            permissions: STANDARD_STORE_MANAGER_PERMISSIONS,
        });
        await createScopedAdmin(scenario, {
            firstName: 'Elena',
            lastName: 'Regional',
            emailAddress: 'emea-ops@vendure.local',
            password: 'test',
            roleAssignments: regionalStoreIds.slice(0, 12).map(id => storeRoleAssignment(emeaOpsRole.id, id)),
        });

        // 11 more Sellers (12 total)
        for (let i = 1; i <= 11; i++) {
            await sellerService.create(scenario.globalCtx, {
                name: `Vendor Partner ${String(i).padStart(2, '0')}`,
                countryCode: i % 2 === 0 ? 'DE' : 'US',
            });
        }

        // Populate a few historical orders in healthyStore so order lists aren't empty
        const healthyChannel = healthyStore.defaultSalesChannelId
            ? await salesChannelService.findOne(
                  await scenario.createAdminCtx({ storeId: healthyStore.id }),
                  healthyStore.defaultSalesChannelId,
              )
            : undefined;
        if (!healthyChannel) {
            throw new Error('Expected healthy-flagship to have a default SalesChannel');
        }
        await setVariantStock(scenario, variants[0].id, defaultLocation.id, 200);
        const buyer = await createNamedCustomer(scenario, healthyStore.id, {
            firstName: 'Scale',
            lastName: 'Tester',
            emailAddress: 'scale.tester@example.com',
            countryCode: 'US',
        });
        await createOwnedShippingMethod(
            scenario,
            {
                code: 'healthy-express',
                name: 'Flagship Express',
                rate: 900,
                owner: { kind: OwnerKind.STORE, storeId: healthyStore.id },
            },
            await scenario.createAdminCtx({ storeId: healthyStore.id }),
        );
        for (let i = 0; i < 5; i++) {
            await placeScenarioOrder(scenario, {
                salesChannelToken: healthyChannel.token,
                customer: buyer,
                countryCode: 'US',
                lines: [{ productVariantId: variants[i % variants.length].id, quantity: 1 }],
                paymentMethodCode: 'standard-payment',
            });
        }

        await reindexAndSettleSearch(scenario);

        const brokenReadiness = await storeReadinessService.check(scenario.globalCtx, {
            storeIds: [brokenStore.id],
        });
        const warningReadiness = await storeReadinessService.check(scenario.globalCtx, {
            storeIds: [warningStore.id],
        });

        const allStores = await summarizeStores(scenario);
        return {
            stores: allStores.slice(0, 6),
            credentials: [
                {
                    role: 'Global SuperAdmin',
                    email: 'superadmin',
                    password: 'superadmin',
                    scope: `Global (${allStores.length} Stores, 12 Sellers)`,
                },
                {
                    role: 'Regional Ops Manager',
                    email: 'emea-ops@vendure.local',
                    password: 'test',
                    scope: '12 Assigned Stores (region-store-01..12)',
                },
            ],
            highlights: [
                `Total seeded: ${allStores.length} Stores across 3 CustomerPools, 12 Sellers.`,
                `Store "broken-store" (ready=${String(brokenReadiness.ready)}) generated ${brokenReadiness.findings.length} findings: [${brokenReadiness.findings.map(f => f.code).join(', ')}].`,
                `Store "warning-only-store" (ready=${String(warningReadiness.ready)}) generated ${warningReadiness.findings.length} findings: [${warningReadiness.findings.map(f => f.code).join(', ')}].`,
                `Sign in as superadmin (21 Stores, 12 Sellers) or emea-ops@vendure.local (12 Stores) to test ScopeSwitcher pagination and setup checklists.`,
            ],
        };
    },
};

import {
    CurrencyCode,
    LanguageCode,
    OwnerKind,
    Permission,
    AssortmentMode,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import {
    ApiKeyService,
    CollectionService,
    CustomerPoolService,
    CustomerService,
    FacetService,
    isGraphQlErrorResult,
    mergeConfig,
    ProductService,
    ProductVariant,
    PromotionService,
    RoleService,
    SalesChannelService,
    StoreListingService,
    StoreService,
    TaxRateService,
    TransactionalConnection,
    ZoneService,
} from '@vendure/core';
import { In, IsNull } from 'typeorm';

import {
    createOwnedShippingMethod,
    createOwnedStockLocation,
    createProductWithVariants,
    createStorePaymentMethod,
    getDefaultStoreAndLocation,
    getDefaultZonesAndTaxCategory,
    setVariantStock,
} from './helpers/seed-catalog';
import { createNamedCustomer, placeScenarioOrder } from './helpers/seed-orders';
import { basePriceOf, setStoreBasePrices } from './helpers/seed-pricing';
import {
    createScopedAdmin,
    ensureRole,
    STANDARD_STORE_MANAGER_PERMISSIONS,
    storeRoleAssignment,
} from './helpers/seed-rbac';
import { summarizeStores } from './helpers/seed-report';
import { DevScenario } from './types';

export const multiBrandPoolsScenario: DevScenario = {
    id: 'multi-brand-pools',
    title: 'Multi-Brand Stores, CustomerPools & Scoped RBAC',
    description:
        'Exercises 3 Stores across 2 CustomerPools (shared retail pool vs. isolated B2B pool), ALL_EXCEPT vs. ONLY catalogs & Collections, partial variant pausing, shared StockLocations, Store-owned Zones/TaxRates/Roles/Facets, Store-scoped custom fields, same-email across pools, guest Customers, and scoped ApiKeys.',
    configNote: 'Requires VENDURE_SCENARIO=multi-brand-pools (enables Store-scoped custom fields).',
    customizeConfig: config =>
        mergeConfig(config, {
            customFields: {
                Product: [
                    {
                        name: 'storeBadge',
                        type: 'string',
                        scope: 'store',
                        label: [{ languageCode: LanguageCode.en, value: 'Store merchandising badge' }],
                    },
                ],
                Collection: [
                    {
                        name: 'storeBannerText',
                        type: 'string',
                        scope: 'store',
                        label: [{ languageCode: LanguageCode.en, value: 'Store banner text' }],
                    },
                ],
                Customer: [
                    {
                        name: 'storeLoyaltyTier',
                        type: 'string',
                        scope: 'store',
                        label: [{ languageCode: LanguageCode.en, value: 'Store loyalty tier' }],
                    },
                ],
            },
        }),
    seed: async scenario => {
        const storeService = scenario.app.get(StoreService);
        const customerPoolService = scenario.app.get(CustomerPoolService);
        const storeListingService = scenario.app.get(StoreListingService);
        const productService = scenario.app.get(ProductService);
        const collectionService = scenario.app.get(CollectionService);
        const facetService = scenario.app.get(FacetService);
        const promotionService = scenario.app.get(PromotionService);
        const roleService = scenario.app.get(RoleService);
        const salesChannelService = scenario.app.get(SalesChannelService);
        const zoneService = scenario.app.get(ZoneService);
        const taxRateService = scenario.app.get(TaxRateService);
        const customerService = scenario.app.get(CustomerService);
        const apiKeyService = scenario.app.get(ApiKeyService);
        const connection = scenario.app.get(TransactionalConnection);

        const { europeZone, americasZone, standardTax } = await getDefaultZonesAndTaxCategory(scenario);
        const { defaultStore, defaultLocation } = await getDefaultStoreAndLocation(scenario);

        // Store 1: brand-alpha (default pool, globalCatalog: ALL_EXCEPT)
        const alphaStore = await storeService.update(scenario.globalCtx, {
            id: defaultStore.id,
            code: 'brand-alpha',
            globalCatalog: AssortmentMode.ALL_EXCEPT,
        });

        // Store 2: brand-beta (same default CustomerPool, globalCatalog: ONLY)
        const betaStore = await storeService.create(scenario.globalCtx, {
            code: 'brand-beta',
            token: 'brand-beta-token',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.EUR,
            pricesIncludeTax: true,
            taxCountryCode: 'DE',
            defaultTaxZoneId: europeZone.id,
            defaultShippingZoneId: europeZone.id,
            globalCatalog: AssortmentMode.ONLY,
        });

        // Separate CustomerPool for Store 3
        const b2bPool = await customerPoolService.create(scenario.globalCtx, {
            code: 'b2b-pool',
        });

        // Store 3: trade-portal (isolated b2b-pool, globalCatalog: ONLY)
        const tradeStore = await storeService.create(scenario.globalCtx, {
            code: 'trade-portal',
            token: 'trade-portal-token',
            poolId: b2bPool.id,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            taxCountryCode: 'US',
            defaultTaxZoneId: americasZone.id,
            defaultShippingZoneId: americasZone.id,
            globalCatalog: AssortmentMode.ONLY,
        });

        const alphaCtx = await scenario.createAdminCtx({ storeId: alphaStore.id });
        const betaCtx = await scenario.createAdminCtx({ storeId: betaStore.id });
        const tradeCtx = await scenario.createAdminCtx({ storeId: tradeStore.id });

        // Store-owned Zone + TaxRate in trade-portal (0% tax-exempt wholesale zone)
        const tradeZone = await zoneService.create(tradeCtx, {
            name: 'Trade Tax-Exempt Zone',
            owner: { kind: OwnerKind.STORE, storeId: tradeStore.id },
        });
        await taxRateService.create(tradeCtx, {
            name: 'Trade Exempt 0%',
            enabled: true,
            value: 0,
            categoryId: standardTax.id,
            zoneId: tradeZone.id,
            owner: { kind: OwnerKind.STORE, storeId: tradeStore.id },
        });

        // Stock locations: dedicated per Store + 1 shared hub assigned to BOTH brand-alpha and brand-beta
        const betaWarehouse = await createOwnedStockLocation(scenario, {
            name: 'Beta EU Warehouse',
            owner: { kind: OwnerKind.STORE, storeId: betaStore.id },
        });
        const tradeWarehouse = await createOwnedStockLocation(scenario, {
            name: 'Trade Bulk Depot',
            owner: { kind: OwnerKind.STORE, storeId: tradeStore.id },
        });
        const sharedHub = await createOwnedStockLocation(scenario, {
            name: 'Shared Retail Distribution Hub',
            description: 'Serves both brand-alpha and brand-beta',
            owner: { kind: OwnerKind.STORE, storeId: alphaStore.id },
            assignToStoreIds: [betaStore.id],
        });

        await createOwnedShippingMethod(
            scenario,
            {
                code: 'beta-eu-courier',
                name: 'Beta EU Courier',
                rate: 750,
                owner: { kind: OwnerKind.STORE, storeId: betaStore.id },
            },
            betaCtx,
        );
        await createOwnedShippingMethod(
            scenario,
            {
                code: 'trade-freight',
                name: 'Trade Pallet Freight',
                rate: 2500,
                owner: { kind: OwnerKind.STORE, storeId: tradeStore.id },
            },
            tradeCtx,
        );

        await createStorePaymentMethod(scenario, betaStore.id, {
            code: 'beta-card',
            name: 'Beta Card Payment',
        });
        await createStorePaymentMethod(scenario, tradeStore.id, {
            code: 'trade-invoice',
            name: 'Trade Net-30 Invoice',
        });

        // Global Products & Collections listings across Stores
        const { items: globalProducts } = await productService.findAll(scenario.globalCtx, { take: 20 });
        const { items: globalCollections } = await collectionService.findAll(scenario.globalCtx, {
            take: 20,
        });
        if (globalProducts.length < 6) {
            throw new Error(
                `Expected at least 6 global products in multi-brand-pools, found ${globalProducts.length}`,
            );
        }
        if (globalCollections.length < 3) {
            throw new Error(
                `Expected at least 3 global collections in multi-brand-pools, found ${globalCollections.length}`,
            );
        }

        await storeListingService.setProductsStoreListing(scenario.globalCtx, {
            productIds: globalProducts.slice(0, 5).map(p => p.id),
            storeIds: [betaStore.id],
            status: StoreListingStatus.LISTED,
        });
        await storeListingService.setProductsStoreListing(scenario.globalCtx, {
            productIds: globalProducts.slice(0, 3).map(p => p.id),
            storeIds: [tradeStore.id],
            status: StoreListingStatus.LISTED,
        });
        // Pause product #6 in brand-alpha (ALL catalog opt-out row)
        await storeListingService.setProductsStoreListing(scenario.globalCtx, {
            productIds: [globalProducts[5].id],
            storeIds: [alphaStore.id],
            status: StoreListingStatus.PAUSED,
        });

        // Write different Store-scoped custom field values on the same global Product in alpha vs. beta
        await productService.update(alphaCtx, {
            id: globalProducts[0].id,
            customFields: { storeBadge: 'Alpha Best Seller' } as any,
        });
        await productService.update(betaCtx, {
            id: globalProducts[0].id,
            customFields: { storeBadge: 'Beta Staff Pick' } as any,
        });

        await storeListingService.setCollectionsStoreListing(scenario.globalCtx, {
            collectionIds: globalCollections.slice(0, 3).map(c => c.id),
            storeIds: [betaStore.id],
            status: StoreListingStatus.LISTED,
        });
        await storeListingService.setCollectionsStoreListing(scenario.globalCtx, {
            collectionIds: globalCollections.slice(0, 2).map(c => c.id),
            storeIds: [tradeStore.id],
            status: StoreListingStatus.LISTED,
        });
        await collectionService.update(alphaCtx, {
            id: globalCollections[0].id,
            customFields: { storeBannerText: 'Alpha Seasonal Picks' } as any,
        });
        await collectionService.update(betaCtx, {
            id: globalCollections[0].id,
            customFields: { storeBannerText: 'Beta Curated Tech' } as any,
        });

        const listedGlobalVariants = await connection.rawConnection.getRepository(ProductVariant).find({
            where: { productId: In(globalProducts.slice(0, 5).map(p => p.id)), deletedAt: IsNull() },
            order: { id: 'ASC' },
        });
        if (!listedGlobalVariants.length) {
            throw new Error('Expected at least 1 listed global variant in multi-brand-pools');
        }
        // Pause 1 variant of globalProducts[0] in brand-beta so variant counts show mixed listed/paused
        const firstProductVariants = listedGlobalVariants.filter(
            v => String(v.productId) === String(globalProducts[0].id),
        );
        if (firstProductVariants.length < 2) {
            throw new Error(
                `Expected product "${globalProducts[0].name}" to have at least 2 variants for partial variant pausing`,
            );
        }
        await storeListingService.setProductVariantsStoreListing(scenario.globalCtx, {
            productVariantIds: [firstProductVariants[1].id],
            storeIds: [betaStore.id],
            status: StoreListingStatus.PAUSED,
        });

        for (const variant of listedGlobalVariants) {
            await setVariantStock(scenario, variant.id, betaWarehouse.id, 30);
            await setVariantStock(scenario, variant.id, sharedHub.id, 40);
            await setVariantStock(scenario, variant.id, tradeWarehouse.id, 100);
        }

        await setStoreBasePrices(
            scenario,
            betaStore.id,
            CurrencyCode.EUR,
            listedGlobalVariants.map(v => ({
                productVariantId: v.id,
                price: Math.max(500, Math.round(basePriceOf(v.price, 1000) * 0.92)),
            })),
        );
        await setStoreBasePrices(
            scenario,
            tradeStore.id,
            CurrencyCode.USD,
            listedGlobalVariants.map(v => ({
                productVariantId: v.id,
                price: Math.max(500, Math.round(basePriceOf(v.price, 1000) * 0.75)),
            })),
        );

        // Store-owned Facets & Collections
        await facetService.create(betaCtx, {
            code: 'beta-edition',
            isPrivate: false,
            values: [{ code: 'limited', translations: [{ languageCode: LanguageCode.en, name: 'Limited' }] }],
            translations: [{ languageCode: LanguageCode.en, name: 'Beta Edition' }],
        });
        await collectionService.create(betaCtx, {
            filters: [],
            translations: [
                {
                    languageCode: LanguageCode.en,
                    name: 'Beta Store Exclusives',
                    slug: 'beta-store-exclusives',
                    description: 'Collection owned by brand-beta.',
                },
            ],
        });
        await collectionService.create(tradeCtx, {
            filters: [],
            translations: [
                {
                    languageCode: LanguageCode.en,
                    name: 'Trade Bulk Packs',
                    slug: 'trade-bulk-packs',
                    description: 'Collection owned by trade-portal.',
                },
            ],
        });

        // Store-owned exclusive products
        const { variants: alphaExclusive } = await createProductWithVariants(
            scenario,
            {
                name: 'Alpha Flagship Jacket',
                slug: 'alpha-flagship-jacket',
                owner: { kind: OwnerKind.STORE, storeId: alphaStore.id },
                taxCategoryId: standardTax.id,
                variants: [{ sku: 'ALPHA-JKT-01', name: 'Alpha Flagship Jacket', price: 12900 }],
            },
            alphaCtx,
        );
        await setVariantStock(scenario, alphaExclusive[0].id, defaultLocation.id, 20);

        await createProductWithVariants(
            scenario,
            {
                name: 'Beta Studio Lamp',
                slug: 'beta-studio-lamp',
                owner: { kind: OwnerKind.STORE, storeId: betaStore.id },
                taxCategoryId: standardTax.id,
                variants: [
                    {
                        sku: 'BETA-LAMP-01',
                        name: 'Beta Studio Lamp',
                        price: 8900,
                        stockLevels: [{ stockLocationId: betaWarehouse.id, stockOnHand: 15 }],
                    },
                ],
            },
            betaCtx,
        );

        await createProductWithVariants(
            scenario,
            {
                name: 'Trade Bulk Pallet (50 Units)',
                slug: 'trade-bulk-pallet',
                owner: { kind: OwnerKind.STORE, storeId: tradeStore.id },
                taxCategoryId: standardTax.id,
                variants: [
                    {
                        sku: 'TRADE-PALLET-50',
                        name: 'Trade Bulk Pallet',
                        price: 49900,
                        stockLevels: [{ stockLocationId: tradeWarehouse.id, stockOnHand: 12 }],
                    },
                ],
            },
            tradeCtx,
        );

        // Store-owned promotions
        await promotionService.createPromotion(alphaCtx, {
            owner: { kind: OwnerKind.STORE, storeId: alphaStore.id },
            enabled: true,
            couponCode: 'ALPHA10',
            conditions: [],
            actions: [{ code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '10' }] }],
            translations: [{ languageCode: LanguageCode.en, name: 'Alpha 10% Off' }],
        });
        await promotionService.createPromotion(betaCtx, {
            owner: { kind: OwnerKind.STORE, storeId: betaStore.id },
            enabled: true,
            couponCode: 'BETA15',
            conditions: [],
            actions: [{ code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '15' }] }],
            translations: [{ languageCode: LanguageCode.en, name: 'Beta 15% Off' }],
        });

        // Customers across shared vs. isolated pools + Store-scoped custom fields + same-email + guest
        const sharedCustomer = await createNamedCustomer(scenario, alphaStore.id, {
            firstName: 'Dana',
            lastName: 'Shared',
            emailAddress: 'shared.shopper@example.com',
            countryCode: 'DE',
        });
        await createNamedCustomer(scenario, alphaStore.id, {
            firstName: 'Alex',
            lastName: 'AlphaOnly',
            emailAddress: 'alpha.only@example.com',
            countryCode: 'US',
        });
        // Same email address in BOTH default pool (brand-alpha) AND b2b-pool (trade-portal)
        await createNamedCustomer(scenario, alphaStore.id, {
            firstName: 'Jordan',
            lastName: 'RetailPool',
            emailAddress: 'jordan.dual@example.com',
            countryCode: 'US',
        });
        await createNamedCustomer(scenario, tradeStore.id, {
            firstName: 'Jordan',
            lastName: 'B2bPool',
            emailAddress: 'jordan.dual@example.com',
            countryCode: 'US',
        });
        const tradeCustomer = await createNamedCustomer(scenario, tradeStore.id, {
            firstName: 'Terry',
            lastName: 'Trade',
            emailAddress: 'trade.buyer@example.com',
            countryCode: 'US',
        });
        // Guest Customer (no User, like Shop guest checkout)
        const guestCustomer = await customerService.createOrUpdate(alphaCtx, {
            firstName: 'Guest',
            lastName: 'Checkout',
            emailAddress: 'guest.customer@example.com',
        });
        if (isGraphQlErrorResult(guestCustomer)) {
            throw new Error(`Failed to create guest.customer@example.com: ${guestCustomer.message}`);
        }

        const alphaSalesChannel = alphaStore.defaultSalesChannelId
            ? await salesChannelService.findOne(alphaCtx, alphaStore.defaultSalesChannelId)
            : undefined;
        if (!alphaSalesChannel) {
            throw new Error('Expected brand-alpha to have a default SalesChannel');
        }
        await placeScenarioOrder(scenario, {
            salesChannelToken: alphaSalesChannel.token,
            customer: sharedCustomer,
            countryCode: 'US',
            lines: [{ productVariantId: alphaExclusive[0].id, quantity: 1 }],
            paymentMethodCode: 'standard-payment',
            settlePayment: true,
        });
        await placeScenarioOrder(scenario, {
            salesChannelToken: 'brand-beta-token',
            customer: sharedCustomer,
            countryCode: 'DE',
            lines: [{ productVariantId: listedGlobalVariants[0].id, quantity: 1 }],
            paymentMethodCode: 'beta-card',
            settlePayment: true,
        });
        await placeScenarioOrder(scenario, {
            salesChannelToken: 'trade-portal-token',
            customer: tradeCustomer,
            countryCode: 'US',
            lines: [{ productVariantId: listedGlobalVariants[0].id, quantity: 5 }],
            paymentMethodCode: 'trade-invoice',
            settlePayment: true,
        });

        // Write Store-scoped Customer loyalty tier in alpha vs. beta for sharedCustomer
        await customerService.update(alphaCtx, {
            id: sharedCustomer.id,
            customFields: { storeLoyaltyTier: 'Alpha Gold' },
        });
        await customerService.update(betaCtx, {
            id: sharedCustomer.id,
            customFields: { storeLoyaltyTier: 'Beta Silver' },
        });

        // Scoped Roles (global + Store-owned) & Administrators + Scoped ApiKeys
        const delegatedAlphaRole = await ensureRole(
            scenario,
            {
                code: 'alpha-store-owner-role',
                description: 'Store-Owned Manager Role for brand-alpha',
                permissions: [
                    // ReadCountry and ReadTaxCategory are global-only permissions
                    ...STANDARD_STORE_MANAGER_PERMISSIONS.filter(
                        p => p !== Permission.ReadCountry && p !== Permission.ReadTaxCategory,
                    ),
                    Permission.CreateAdministrator,
                    Permission.UpdateAdministrator,
                    Permission.CreateApiKey,
                    Permission.ReadApiKey,
                    Permission.UpdateApiKey,
                    Permission.ImpersonateCustomer,
                ],
            },
            alphaCtx,
        );
        const storeManagerRole = await ensureRole(scenario, {
            code: 'store-manager',
            description: 'Full Store Manager',
            permissions: STANDARD_STORE_MANAGER_PERMISSIONS,
        });
        const poolSupportRole = await ensureRole(scenario, {
            code: 'pool-support',
            description: 'Customer Support with Pool Visibility',
            permissions: [
                Permission.ReadOrder,
                Permission.UpdateOrder,
                Permission.ReadCustomer,
                Permission.ReadPoolCustomers,
                Permission.ReadCatalog,
            ],
        });
        const { items: roles } = await roleService.findAll(scenario.globalCtx, {
            filter: { code: { eq: 'inventory-manager' } },
        });
        const inventoryRole = roles[0] ?? storeManagerRole;

        await createScopedAdmin(scenario, {
            firstName: 'Alice',
            lastName: 'Alpha',
            emailAddress: 'alpha-manager@vendure.local',
            password: 'test',
            roleAssignments: [storeRoleAssignment(delegatedAlphaRole.id, alphaStore.id)],
        });
        await createScopedAdmin(scenario, {
            firstName: 'Bruno',
            lastName: 'Beta',
            emailAddress: 'beta-merchandiser@vendure.local',
            password: 'test',
            roleAssignments: [storeRoleAssignment(inventoryRole.id, betaStore.id)],
        });
        await createScopedAdmin(scenario, {
            firstName: 'Sam',
            lastName: 'Support',
            emailAddress: 'retail-support@vendure.local',
            password: 'test',
            roleAssignments: [
                storeRoleAssignment(poolSupportRole.id, alphaStore.id),
                storeRoleAssignment(poolSupportRole.id, betaStore.id),
            ],
        });
        await createScopedAdmin(scenario, {
            firstName: 'Tara',
            lastName: 'Trade',
            emailAddress: 'trade-admin@vendure.local',
            password: 'test',
            roleAssignments: [storeRoleAssignment(storeManagerRole.id, tradeStore.id)],
        });

        // Scoped ApiKeys (1 single-Store, 1 multi-Store)
        await apiKeyService.create(
            scenario.globalCtx,
            {
                translations: [{ languageCode: LanguageCode.en, name: 'Brand Alpha ERP Sync' }],
                roleAssignments: [storeRoleAssignment(inventoryRole.id, alphaStore.id)],
            },
            scenario.superAdminUser.id,
        );
        await apiKeyService.create(
            scenario.globalCtx,
            {
                translations: [{ languageCode: LanguageCode.en, name: 'Retail Support Integration' }],
                roleAssignments: [
                    storeRoleAssignment(poolSupportRole.id, alphaStore.id),
                    storeRoleAssignment(poolSupportRole.id, betaStore.id),
                ],
            },
            scenario.superAdminUser.id,
        );

        return {
            stores: await summarizeStores(scenario),
            credentials: [
                {
                    role: 'Global SuperAdmin',
                    email: 'superadmin',
                    password: 'superadmin',
                    scope: 'Global (All Stores)',
                },
                {
                    role: 'Store Manager (Store-owned Role + Delegated RBAC)',
                    email: 'alpha-manager@vendure.local',
                    password: 'test',
                    scope: 'Store: brand-alpha',
                },
                {
                    role: 'Inventory Merchandiser',
                    email: 'beta-merchandiser@vendure.local',
                    password: 'test',
                    scope: 'Store: brand-beta',
                },
                {
                    role: 'Multi-Store Support (+ReadPoolCustomers)',
                    email: 'retail-support@vendure.local',
                    password: 'test',
                    scope: 'Stores: brand-alpha & brand-beta',
                },
                {
                    role: 'B2B Pool Store Manager',
                    email: 'trade-admin@vendure.local',
                    password: 'test',
                    scope: 'Store: trade-portal (b2b-pool)',
                },
                {
                    role: 'Shared Pool Customer',
                    email: 'shared.shopper@example.com',
                    password: 'test',
                    scope: 'Linked to brand-alpha & brand-beta',
                },
                {
                    role: 'Dual-Pool Same Email',
                    email: 'jordan.dual@example.com',
                    password: 'test',
                    scope: 'Separate accounts in default & b2b-pool',
                },
                {
                    role: 'Isolated Pool Customer',
                    email: 'trade.buyer@example.com',
                    password: 'test',
                    scope: 'b2b-pool (trade-portal)',
                },
            ],
            highlights: [
                `Store-scoped custom fields (storeBadge, storeBannerText, storeLoyaltyTier) differ for the same global Product/Collection/Customer in brand-alpha vs. brand-beta.`,
                `brand-beta has curated Collections, a Store-owned Facet/Collection, and 1 paused variant on a multi-variant global product (mixed listed/paused counts).`,
                `trade-portal owns a Store-owned Zone & 0% TaxRate ("Trade Tax-Exempt Zone"); brand-alpha & brand-beta share "Shared Retail Distribution Hub".`,
                `alpha-manager holds a Store-owned Role with CreateAdministrator/UpdateAdministrator/ApiKey/ImpersonateCustomer; try editing retail-support to test grant-refusal UX.`,
                `jordan.dual@example.com exists independently in both default and b2b-pool; guest.customer@example.com has no User (impersonation refusal case).`,
            ],
        };
    },
};

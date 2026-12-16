import {
    CurrencyCode,
    LanguageCode,
    OwnerKind,
    Permission,
    PriceListEntryType,
    StoreGlobalCatalog,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import {
    BuyerVisibilityService,
    CustomerGroupService,
    MarketService,
    OrderService,
    Product,
    ProductVariant,
    PUBLIC_BUYER_TARGET_TYPE,
    SalesChannelService,
    StockReservationService,
    StoreListingService,
    StoreService,
    TransactionalConnection,
} from '@vendure/core';
import { In, IsNull } from 'typeorm';

import {
    createProductWithVariants,
    createStorePaymentMethod,
    ensureAvailableLanguages,
    getDefaultStoreAndLocation,
    getDefaultZonesAndTaxCategory,
    setVariantStock,
} from './helpers/seed-catalog';
import {
    createDraftScenarioOrder,
    createNamedCustomer,
    fulfillOrderLines,
    placeScenarioOrder,
} from './helpers/seed-orders';
import { basePriceOf, createAndPopulatePriceList, setStoreBasePrices } from './helpers/seed-pricing';
import { createScopedAdmin, ensureRole, storeRoleAssignment } from './helpers/seed-rbac';
import { summarizeStores } from './helpers/seed-report';
import {
    B2bKitComponent,
    B2bScenarioPlugin,
    B2bTradeCatalog,
    B2bTradeCatalogVariant,
} from './plugins/b2b-scenario.plugin';
import { DevScenario } from './types';

export const b2bPricingVisibilityScenario: DevScenario = {
    id: 'b2b-pricing-visibility',
    title: 'B2B Wholesale: Contract PriceLists, Buyer Visibility & Kits',
    description:
        'Exercises hierarchical PriceLists (base, CustomerGroup contract with minQuantity tier breaks, Customer override, active vs. expired promo, Market-specific list), BuyerVisibilityStrategy hiding OEM-only SKUs, and VariantComponentStrategy kits (OrderLineGroup).',
    configNote: 'Requires VENDURE_SCENARIO=b2b-pricing-visibility (activates B2bScenarioPlugin).',
    customizeConfig: config => ({
        ...config,
        plugins: [B2bScenarioPlugin, ...(config.plugins ?? [])],
    }),
    seed: async scenario => {
        const storeService = scenario.app.get(StoreService);
        const marketService = scenario.app.get(MarketService);
        const customerGroupService = scenario.app.get(CustomerGroupService);
        const storeListingService = scenario.app.get(StoreListingService);
        const buyerVisibilityService = scenario.app.get(BuyerVisibilityService);
        const salesChannelService = scenario.app.get(SalesChannelService);
        const stockReservationService = scenario.app.get(StockReservationService);
        const orderService = scenario.app.get(OrderService);
        const connection = scenario.app.get(TransactionalConnection);

        await ensureAvailableLanguages(scenario, [LanguageCode.en, LanguageCode.de]);
        const { europeZone, standardTax } = await getDefaultZonesAndTaxCategory(scenario);
        const { defaultStore, defaultLocation } = await getDefaultStoreAndLocation(scenario);

        const store = await storeService.update(scenario.globalCtx, {
            id: defaultStore.id,
            code: 'wholesale',
            globalCatalog: StoreGlobalCatalog.ALL,
        });
        const storeCtx = await scenario.createAdminCtx({ storeId: store.id });

        // B2B credit payment terms (unsettled until invoice paid)
        await createStorePaymentMethod(scenario, store.id, {
            code: 'net-30-invoice',
            name: 'Net 30 Invoice (B2B Credit)',
            automaticSettle: false,
        });

        // Default Market is USD; add EUR B2B Market
        const eurMarket = await marketService.create(storeCtx, {
            storeId: store.id,
            code: 'wholesale-eu',
            currencyCode: CurrencyCode.EUR,
            defaultLanguageCode: LanguageCode.en,
            availableLanguageCodes: [LanguageCode.en, LanguageCode.de],
            pricesIncludeTax: false,
            taxCountryCode: 'DE',
            defaultTaxZoneId: europeZone.id,
            defaultShippingZoneId: europeZone.id,
        });

        // Keep first 6 global products active in wholesale and pause the rest
        const globalProducts = await connection.rawConnection.getRepository(Product).find({
            where: { ownerStoreId: IsNull(), ownerSellerId: IsNull(), deletedAt: IsNull() },
            take: 60,
            order: { id: 'ASC' },
        });
        const selectedProducts = globalProducts.slice(0, 6);
        const pausedProducts = globalProducts.slice(6);
        if (pausedProducts.length) {
            await storeListingService.setProductsStoreListing(scenario.globalCtx, {
                productIds: pausedProducts.map(p => p.id),
                storeIds: [store.id],
                status: StoreListingStatus.PAUSED,
            });
        }

        const publicVariants = await connection.rawConnection.getRepository(ProductVariant).find({
            where: { productId: In(selectedProducts.map(p => p.id)), deletedAt: IsNull() },
            order: { id: 'ASC' },
        });
        if (publicVariants.length < 2) {
            throw new Error(
                `Expected at least 2 public variants in b2b-pricing-visibility, found ${publicVariants.length}`,
            );
        }

        // Create 2 OEM-only private-label products + 1 Workstation Kit product
        const { variants: oemVariants } = await createProductWithVariants(
            scenario,
            {
                name: 'OEM Private-Label Chassis',
                slug: 'oem-private-label-chassis',
                description: 'Restricted to Tier-OEM contract accounts via BuyerVisibilityStrategy.',
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                taxCategoryId: standardTax.id,
                variants: [
                    { sku: 'OEM-PRIVATE-01', name: 'OEM Chassis Standard', price: 24000 },
                    { sku: 'OEM-PRIVATE-02', name: 'OEM Chassis Rackmount', price: 32000 },
                ],
            },
            storeCtx,
        );

        const { variants: kitVariants } = await createProductWithVariants(
            scenario,
            {
                name: 'Pro Workstation Kit (1x Unit + 2x Accessory)',
                slug: 'pro-workstation-kit',
                description: 'Bundle kit expanding into OrderLineGroup component lines.',
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                taxCategoryId: standardTax.id,
                variants: [{ sku: 'KIT-WORKSTATION-01', name: 'Pro Workstation Kit', price: 145000 }],
            },
            storeCtx,
        );

        for (const v of [...oemVariants, ...publicVariants.slice(0, 4)]) {
            await setVariantStock(scenario, v.id, defaultLocation.id, 200);
        }

        const allVariants = [...publicVariants, ...oemVariants, ...kitVariants];
        await setStoreBasePrices(
            scenario,
            store.id,
            CurrencyCode.USD,
            allVariants.map(v => ({ productVariantId: v.id, price: basePriceOf(v.price, 4500) })),
        );
        await setStoreBasePrices(
            scenario,
            store.id,
            CurrencyCode.EUR,
            allVariants.map(v => ({
                productVariantId: v.id,
                price: Math.round(basePriceOf(v.price, 4500) * 0.92),
            })),
        );

        // Register Kit components (uses first 2 public variants)
        await connection.rawConnection.getRepository(B2bKitComponent).save([
            new B2bKitComponent({
                kitVariantId: kitVariants[0].id,
                componentVariantId: publicVariants[0].id,
                quantity: 1,
            }),
            new B2bKitComponent({
                kitVariantId: kitVariants[0].id,
                componentVariantId: publicVariants[1].id,
                quantity: 2,
            }),
        ]);

        // CustomerGroups & Customers
        const goldGroup = await customerGroupService.create(storeCtx, { name: 'tier-gold' });
        const oemGroup = await customerGroupService.create(storeCtx, { name: 'tier-oem' });

        const vipCustomer = await createNamedCustomer(scenario, store.id, {
            firstName: 'Vera',
            lastName: 'OEM',
            emailAddress: 'vip@oem-corp.test',
            countryCode: 'US',
        });
        const goldCustomer = await createNamedCustomer(scenario, store.id, {
            firstName: 'Gabe',
            lastName: 'Gold',
            emailAddress: 'buyer@gold-retail.test',
            countryCode: 'DE',
        });
        await createNamedCustomer(scenario, store.id, {
            firstName: 'Stan',
            lastName: 'Standard',
            emailAddress: 'guest@standard.test',
            countryCode: 'US',
        });

        await customerGroupService.addCustomersToGroup(storeCtx, {
            customerGroupId: oemGroup.id,
            customerIds: [vipCustomer.id],
        });
        await customerGroupService.addCustomersToGroup(storeCtx, {
            customerGroupId: goldGroup.id,
            customerIds: [vipCustomer.id, goldCustomer.id],
        });

        // PriceList Hierarchy
        // 1) Tier-Gold Contract (priority 10): 15% fallback + tiered minQuantity breaks on first variant
        await createAndPopulatePriceList(
            scenario,
            {
                name: 'Tier Gold Contract (Volume Breaks)',
                code: 'tier-gold-contract',
                currencyCode: CurrencyCode.USD,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                priority: 10,
                percentageAdjustment: 15,
                targets: [{ type: 'customerGroup', targetId: String(goldGroup.id) }],
                entries: publicVariants[0]
                    ? [
                          {
                              productVariantId: publicVariants[0].id,
                              type: PriceListEntryType.PERCENTAGE_DISCOUNT,
                              percentage: 10,
                              minQuantity: 1,
                          },
                          {
                              productVariantId: publicVariants[0].id,
                              type: PriceListEntryType.PERCENTAGE_DISCOUNT,
                              percentage: 20,
                              minQuantity: 10,
                          },
                          {
                              productVariantId: publicVariants[0].id,
                              type: PriceListEntryType.FIXED_PRICE,
                              price: 49900,
                              minQuantity: 50,
                          },
                      ]
                    : [],
            },
            storeCtx,
        );

        // 2) VIP Customer Override (priority 20): 30% off first 2 variants + OEM variants
        await createAndPopulatePriceList(
            scenario,
            {
                name: 'OEM Corp VIP Contract',
                code: 'oem-vip-contract',
                currencyCode: CurrencyCode.USD,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                priority: 20,
                targets: [{ type: 'customer', targetId: String(vipCustomer.id) }],
                entries: [...publicVariants.slice(0, 2), ...oemVariants].map(v => ({
                    productVariantId: v.id,
                    type: PriceListEntryType.PERCENTAGE_DISCOUNT,
                    percentage: 30,
                    minQuantity: 1,
                })),
            },
            storeCtx,
        );

        // 3) Active Time-Boxed EU Market Promo (priority 15)
        const now = Date.now();
        await createAndPopulatePriceList(
            scenario,
            {
                name: 'EU Q4 Wholesale Promo (Active)',
                code: 'eu-q4-promo',
                currencyCode: CurrencyCode.EUR,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                marketIds: [eurMarket.id],
                priority: 15,
                validFrom: new Date(now - 24 * 60 * 60 * 1000),
                validUntil: new Date(now + 14 * 24 * 60 * 60 * 1000),
                percentageAdjustment: 12,
            },
            storeCtx,
        );

        // 4) Expired Promo (priority 50 — verifies validity filtering)
        await createAndPopulatePriceList(
            scenario,
            {
                name: 'Expired Flash Sale (Should Not Apply)',
                code: 'expired-flash-sale',
                currencyCode: CurrencyCode.USD,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                priority: 50,
                validFrom: new Date(now - 10 * 24 * 60 * 60 * 1000),
                validUntil: new Date(now - 1 * 24 * 60 * 60 * 1000),
                percentageAdjustment: 75,
            },
            storeCtx,
        );

        // 5) Future Scheduled Promo (starts +7 days)
        await createAndPopulatePriceList(
            scenario,
            {
                name: 'Scheduled Q1 Contract Rebate (+7d)',
                code: 'scheduled-q1-rebate',
                currencyCode: CurrencyCode.USD,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                priority: 25,
                validFrom: new Date(now + 7 * 24 * 60 * 60 * 1000),
                validUntil: new Date(now + 37 * 24 * 60 * 60 * 1000),
                percentageAdjustment: 18,
            },
            storeCtx,
        );

        // 6) Disabled Draft PriceList
        await createAndPopulatePriceList(
            scenario,
            {
                name: 'Draft Wholesale Price List (Disabled)',
                code: 'draft-wholesale-disabled',
                currencyCode: CurrencyCode.USD,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                enabled: false,
                priority: 30,
                percentageAdjustment: 22,
            },
            storeCtx,
        );

        // 7) Multi-Target Preferred Tiers List (tier-gold + tier-oem)
        await createAndPopulatePriceList(
            scenario,
            {
                name: 'Preferred Tiers Baseline (Gold + OEM)',
                code: 'preferred-tiers-baseline',
                currencyCode: CurrencyCode.USD,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                priority: 8,
                percentageAdjustment: 8,
                targets: [
                    { type: 'customerGroup', targetId: String(goldGroup.id) },
                    { type: 'customerGroup', targetId: String(oemGroup.id) },
                ],
            },
            storeCtx,
        );

        // Quote stock reservation hold (no Dashboard UI yet)
        await stockReservationService.holdStock(storeCtx, {
            holder: 'quote:Q-2026-001',
            expiresAt: new Date(now + 7 * 24 * 60 * 60 * 1000),
            lines: [{ productVariantId: publicVariants[0].id, quantity: 5 }],
        });

        // Buyer Visibility Catalogs
        const catalogRepo = connection.rawConnection.getRepository(B2bTradeCatalog);
        const catalogVariantRepo = connection.rawConnection.getRepository(B2bTradeCatalogVariant);

        const publicCatalog = await catalogRepo.save(
            new B2bTradeCatalog({
                storeId: store.id,
                name: 'Public Wholesale Catalog',
                targets: [{ type: PUBLIC_BUYER_TARGET_TYPE, targetId: '' }],
                version: 1,
            }),
        );
        const oemCatalog = await catalogRepo.save(
            new B2bTradeCatalog({
                storeId: store.id,
                name: 'OEM Exclusive Catalog',
                targets: [{ type: 'customerGroup', targetId: String(oemGroup.id) }],
                version: 1,
            }),
        );

        await catalogVariantRepo.save([
            ...[...publicVariants, ...kitVariants].map(
                v =>
                    new B2bTradeCatalogVariant({
                        catalogKey: String(publicCatalog.id),
                        productVariantId: v.id,
                    }),
            ),
            ...oemVariants.map(
                v =>
                    new B2bTradeCatalogVariant({
                        catalogKey: String(oemCatalog.id),
                        productVariantId: v.id,
                    }),
            ),
        ]);
        await buyerVisibilityService.invalidate(storeCtx, { storeId: store.id });

        // Place B2B Kit Order (settled + partially shipped), USD volume-break order, EUR market order, and Draft Quote
        const defaultChannel = store.defaultSalesChannelId
            ? await salesChannelService.findOne(storeCtx, store.defaultSalesChannelId)
            : undefined;
        if (!defaultChannel) {
            throw new Error('Expected wholesale Store to have a default SalesChannel');
        }
        const vipOrder = await placeScenarioOrder(scenario, {
            salesChannelToken: defaultChannel.token,
            customer: vipCustomer,
            countryCode: 'US',
            lines: [
                { productVariantId: kitVariants[0].id, quantity: 1 },
                { productVariantId: oemVariants[0].id, quantity: 2 },
            ],
            paymentMethodCode: 'standard-payment',
            settlePayment: true,
        });
        const vipOrderFull = await orderService.findOne(storeCtx, vipOrder.id, ['lines']);
        const firstVipLine = vipOrderFull?.lines[0];
        if (!firstVipLine) {
            throw new Error(`Expected line on VIP order ${vipOrder.code}`);
        }
        await fulfillOrderLines(scenario, storeCtx, vipOrder.id, {
            lines: [{ orderLineId: firstVipLine.id, quantity: firstVipLine.quantity }],
            targetState: 'Shipped',
            trackingCode: 'B2B-KIT-1001',
        });

        // USD qty-10 order so tier-gold-contract (minQuantity: 10 -> 20% off) triggers on Net 30 invoice
        await placeScenarioOrder(scenario, {
            salesChannelToken: defaultChannel.token,
            customer: goldCustomer,
            countryCode: 'US',
            lines: [{ productVariantId: publicVariants[0].id, quantity: 10 }],
            paymentMethodCode: 'net-30-invoice',
            settlePayment: false,
        });

        // EUR qty-10 order in wholesale-eu so eu-q4-promo applies
        await placeScenarioOrder(scenario, {
            salesChannelToken: defaultChannel.token,
            marketCode: eurMarket.code,
            customer: goldCustomer,
            countryCode: 'DE',
            lines: [{ productVariantId: publicVariants[0].id, quantity: 10 }],
            paymentMethodCode: 'standard-payment',
            settlePayment: true,
        });

        // B2B Draft Order Quote awaiting customer confirmation
        await createDraftScenarioOrder(scenario, {
            storeId: store.id,
            customer: vipCustomer,
            countryCode: 'US',
            lines: [
                { productVariantId: kitVariants[0].id, quantity: 1 },
                { productVariantId: oemVariants[0].id, quantity: 5 },
            ],
        });

        // B2B Sales Rep role (read-only PriceLists + Draft Orders + Customer Impersonation)
        const salesRepRole = await ensureRole(scenario, {
            code: 'b2b-sales-rep',
            description: 'B2B Sales Representative (Quotes, Read-Only PriceLists & Impersonation)',
            permissions: [
                Permission.Authenticated,
                Permission.ReadStore,
                Permission.ReadMarket,
                Permission.ReadSalesChannel,
                Permission.ReadCatalog,
                Permission.ReadPriceList,
                Permission.ReadCustomer,
                Permission.ReadCustomerGroup,
                Permission.ReadOrder,
                Permission.CreateOrder,
                Permission.UpdateOrder,
                Permission.ReadShippingMethod,
                Permission.ReadPaymentMethod,
                Permission.ReadStockLocation,
                Permission.ImpersonateCustomer,
            ],
        });
        await createScopedAdmin(scenario, {
            firstName: 'Sam',
            lastName: 'SalesRep',
            emailAddress: 'sales-rep@vendure.local',
            password: 'test',
            roleAssignments: [storeRoleAssignment(salesRepRole.id, store.id)],
        });

        return {
            stores: await summarizeStores(scenario),
            credentials: [
                { role: 'Global SuperAdmin', email: 'superadmin', password: 'superadmin', scope: 'Global' },
                {
                    role: 'B2B Sales Rep (Quotes & Impersonation)',
                    email: 'sales-rep@vendure.local',
                    password: 'test',
                    scope: 'Store: wholesale',
                },
                {
                    role: 'VIP OEM Buyer (Sees OEM SKUs + 30% VIP)',
                    email: 'vip@oem-corp.test',
                    password: 'test',
                    scope: 'tier-oem + tier-gold',
                },
                {
                    role: 'Gold Buyer (Volume Breaks, no OEM SKUs)',
                    email: 'buyer@gold-retail.test',
                    password: 'test',
                    scope: 'tier-gold',
                },
                {
                    role: 'Standard Buyer (Public Catalog only)',
                    email: 'guest@standard.test',
                    password: 'test',
                    scope: 'No CustomerGroup (Public Catalog only)',
                },
            ],
            highlights: [
                `Inspect PriceLists: base USD/EUR lists, tier-gold-contract (minQuantity 1/10/50 breaks exercised on buyer@gold-retail.test USD qty-10 order), oem-vip-contract (Customer target), eu-q4-promo (active Market list), scheduled-q1-rebate (+7d), draft-wholesale-disabled, preferred-tiers-baseline (multi-target), and expired-flash-sale.`,
                `Inspect Orders: vip@oem-corp.test settled + partially shipped OrderLineGroup kit order, Net 30 PaymentAuthorized USD volume-break order, EUR market order, and Draft Quote.`,
                `Sign in as sales-rep@vendure.local to manage B2B quotes with read-only PriceLists and Customer Impersonation, or check StockReservation holder quote:Q-2026-001.`,
            ],
        };
    },
};

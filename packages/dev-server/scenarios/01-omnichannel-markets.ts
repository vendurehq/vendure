import {
    CurrencyCode,
    LanguageCode,
    OwnerKind,
    SalesChannelAssortment,
} from '@vendure/common/lib/generated-types';
import {
    AddressBasedTaxZoneStrategy,
    CollectionService,
    CountryService,
    MarketService,
    mergeConfig,
    ProductService,
    ProductVariantService,
    SalesChannelService,
    StockLocationService,
} from '@vendure/core';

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
import { summarizeStores } from './helpers/seed-report';
import { DevScenario } from './types';

export const omnichannelMarketsScenario: DevScenario = {
    id: 'omnichannel-markets',
    title: 'Single Store: Multi-Market & Multi-SalesChannel',
    description:
        'Exercises 1 Store with 3 Markets (EUR/GBP/USD with country tax rates, de/fr translations, and exclusions), 3 SalesChannels (Web, curated Mobile App + SalesChannel PriceList, Berlin POS), 4 StockLocations, and fulfilled/partial/cart orders.',
    configNote: 'Requires VENDURE_SCENARIO=omnichannel-markets (activates AddressBasedTaxZoneStrategy).',
    customizeConfig: config =>
        mergeConfig(config, {
            taxOptions: {
                taxZoneStrategy: new AddressBasedTaxZoneStrategy(),
            },
        }),
    seed: async scenario => {
        const marketService = scenario.app.get(MarketService);
        const salesChannelService = scenario.app.get(SalesChannelService);
        const stockLocationService = scenario.app.get(StockLocationService);
        const countryService = scenario.app.get(CountryService);
        const productService = scenario.app.get(ProductService);
        const productVariantService = scenario.app.get(ProductVariantService);
        const collectionService = scenario.app.get(CollectionService);

        await ensureAvailableLanguages(scenario, [LanguageCode.en, LanguageCode.de, LanguageCode.fr]);
        const { europeZone, americasZone, standardTax } = await getDefaultZonesAndTaxCategory(scenario);
        const { items: allCountries } = await countryService.findAll(scenario.globalCtx, { take: 300 });
        const countryByCode = (code: string) =>
            allCountries.find(c => c.code.toUpperCase() === code.toUpperCase());

        const { defaultStore: store, defaultLocation } = await getDefaultStoreAndLocation(scenario);
        if (!store.defaultMarketId || !store.defaultSalesChannelId) {
            throw new Error('Expected default store with default market and sales channel');
        }
        const storeCtx = await scenario.createAdminCtx({ storeId: store.id });

        // Country-specific VAT / sales tax rates (used by AddressBasedTaxZoneStrategy)
        await createCountryTaxRate(scenario, {
            name: 'DE VAT 19%',
            countryCode: 'DE',
            rate: 19,
            categoryId: standardTax.id,
        });
        await createCountryTaxRate(scenario, {
            name: 'FR TVA 20%',
            countryCode: 'FR',
            rate: 20,
            categoryId: standardTax.id,
        });
        await createCountryTaxRate(scenario, {
            name: 'NL BTW 21%',
            countryCode: 'NL',
            rate: 21,
            categoryId: standardTax.id,
        });
        await createCountryTaxRate(scenario, {
            name: 'GB VAT 20%',
            countryCode: 'GB',
            rate: 20,
            categoryId: standardTax.id,
        });
        await createCountryTaxRate(scenario, {
            name: 'US Sales Tax 8%',
            countryCode: 'US',
            rate: 8,
            categoryId: standardTax.id,
        });

        // Rename default warehouse as EU Central Warehouse and create UK, US, and Berlin POS locations
        const euWarehouse = await stockLocationService.update(storeCtx, {
            id: defaultLocation.id,
            name: 'EU Central Warehouse (Frankfurt)',
            description: 'Primary EU fulfillment hub',
        });
        const ukWarehouse = await createOwnedStockLocation(scenario, {
            name: 'London UK Warehouse',
            description: 'UK fulfillment hub for uk-gbp Market',
            owner: { kind: OwnerKind.STORE, storeId: store.id },
        });
        const usWarehouse = await createOwnedStockLocation(scenario, {
            name: 'New Jersey US Warehouse',
            description: 'US East fulfillment hub for us-usd Market',
            owner: { kind: OwnerKind.STORE, storeId: store.id },
        });
        const berlinLocation = await createOwnedStockLocation(scenario, {
            name: 'Berlin Retail Store',
            description: 'Physical stockroom for Berlin POS channel',
            owner: { kind: OwnerKind.STORE, storeId: store.id },
        });

        // Update the Store's default Market to be EU EUR (tax-inclusive)
        const euCountryIds = ['DE', 'FR', 'NL', 'AT', 'ES', 'IT']
            .map(c => countryByCode(c)?.id)
            .filter(id => id != null)
            .map(id => String(id));

        const euMarket = await marketService.update(storeCtx, {
            id: store.defaultMarketId,
            code: 'eu-eur',
            currencyCode: CurrencyCode.EUR,
            defaultLanguageCode: LanguageCode.en,
            availableLanguageCodes: [LanguageCode.en, LanguageCode.de, LanguageCode.fr],
            pricesIncludeTax: true,
            taxCountryCode: 'DE',
            defaultTaxZoneId: europeZone.id,
            defaultShippingZoneId: europeZone.id,
            countryIds: euCountryIds,
            stockLocationIds: [euWarehouse.id, berlinLocation.id],
        });

        // Create UK GBP Market
        const gbCountry = countryByCode('GB');
        const ukMarket = await marketService.create(storeCtx, {
            storeId: store.id,
            code: 'uk-gbp',
            currencyCode: CurrencyCode.GBP,
            defaultLanguageCode: LanguageCode.en,
            availableLanguageCodes: [LanguageCode.en],
            pricesIncludeTax: true,
            taxCountryCode: 'GB',
            defaultTaxZoneId: europeZone.id,
            defaultShippingZoneId: europeZone.id,
            countryIds: gbCountry ? [gbCountry.id] : [],
            stockLocationIds: [ukWarehouse.id],
        });

        // Create US USD Market (tax-exclusive)
        const usCountry = countryByCode('US');
        const usMarket = await marketService.create(storeCtx, {
            storeId: store.id,
            code: 'us-usd',
            currencyCode: CurrencyCode.USD,
            defaultLanguageCode: LanguageCode.en,
            availableLanguageCodes: [LanguageCode.en],
            pricesIncludeTax: false,
            taxCountryCode: 'US',
            defaultTaxZoneId: americasZone.id,
            defaultShippingZoneId: americasZone.id,
            countryIds: usCountry ? [usCountry.id] : [],
            stockLocationIds: [usWarehouse.id],
        });

        // Grab imported products, variants, and collections
        const { items: products } = await productService.findAll(storeCtx, { take: 50 });
        const { items: variants } = await productVariantService.findAll(storeCtx, { take: 100 });
        const { items: collections } = await collectionService.findAll(storeCtx, { take: 20 });
        if (products.length < 5 || variants.length < 11) {
            throw new Error(
                `Expected at least 5 products and 11 variants in omnichannel-markets, found ${products.length} products and ${variants.length} variants`,
            );
        }

        // Add partial de/fr translations on first 5 products & 2 collections (leaving some untranslated in fr)
        for (let i = 0; i < Math.min(5, products.length); i++) {
            const p = products[i];
            const translations = [
                {
                    languageCode: LanguageCode.de,
                    name: `${p.name} (DE)`,
                    slug: `${p.slug}-de`,
                    description: `${p.description || p.name} — deutsche Beschreibung.`,
                },
                ...(i < 3
                    ? [
                          {
                              languageCode: LanguageCode.fr,
                              name: `${p.name} (FR)`,
                              slug: `${p.slug}-fr`,
                              description: `${p.description || p.name} — description française.`,
                          },
                      ]
                    : []),
            ];
            await productService.update(storeCtx, { id: p.id, translations });
        }
        for (const c of collections.slice(0, 2)) {
            await collectionService.update(storeCtx, {
                id: c.id,
                translations: [
                    {
                        languageCode: LanguageCode.de,
                        name: `${c.name} (DE)`,
                        slug: `${c.slug}-de`,
                        description: c.description ?? '',
                    },
                ],
            });
        }

        // Add a POS-only gift-wrap item so Web channel can exclude it via ALL_EXCEPT
        const { product: posProduct, variants: posVariants } = await createProductWithVariants(
            scenario,
            {
                name: 'In-Store Gift Wrapping Service',
                slug: 'in-store-gift-wrap',
                description: 'Available exclusively at physical POS registers.',
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                taxCategoryId: standardTax.id,
                variants: [
                    {
                        sku: 'POS-GIFT-WRAP',
                        name: 'In-Store Gift Wrapping',
                        price: 499,
                        stockLevels: [{ stockLocationId: berlinLocation.id, stockOnHand: 500 }],
                    },
                ],
            },
            storeCtx,
        );

        // Distribute uneven regional stock across UK, US, and Berlin Retail Store:
        // - EU Central Warehouse keeps 100 from CSV import on all imported variants
        // - UK Warehouse stocks variants[0] at low stock (2) to exercise CartHoldStockReservationStrategy,
        //   variants[1,4..19] at 35, and leaves variants[2] & variants[3] at 0 (out of stock in UK)
        // - US Warehouse stocks variants[1..19] at 45 and leaves variants[0] at 0 (out of stock in US)
        // - Berlin Retail Store stocks first 6 variants at 25
        for (let i = 0; i < Math.min(20, variants.length); i++) {
            const variant = variants[i];
            if (i === 0) {
                await setVariantStock(scenario, variant.id, ukWarehouse.id, 2);
            } else if (i !== 2 && i !== 3) {
                await setVariantStock(scenario, variant.id, ukWarehouse.id, 35);
            }
            if (i !== 0) {
                await setVariantStock(scenario, variant.id, usWarehouse.id, 45);
            }
            if (i < 6) {
                await setVariantStock(scenario, variant.id, berlinLocation.id, 25);
            }
        }

        // Populate EUR, GBP, and USD base price lists for imported variants
        const allVariants = [...variants, ...posVariants];
        await setStoreBasePrices(
            scenario,
            store.id,
            CurrencyCode.EUR,
            allVariants.map(v => ({ productVariantId: v.id, price: basePriceOf(v.price, 499) })),
        );
        await setStoreBasePrices(
            scenario,
            store.id,
            CurrencyCode.GBP,
            allVariants.map(v => ({
                productVariantId: v.id,
                price: Math.round(basePriceOf(v.price, 499) * 0.85),
            })),
        );
        await setStoreBasePrices(
            scenario,
            store.id,
            CurrencyCode.USD,
            allVariants.map(v => ({
                productVariantId: v.id,
                price: Math.round(basePriceOf(v.price, 499) * 1.1),
            })),
        );

        // Exclude last product + 1 specific variant from Markets
        const euOnlyProduct = products[products.length - 1];
        if (!euOnlyProduct) {
            throw new Error('Expected at least 1 imported product for Market exclusion');
        }
        await marketService.addExclusions(storeCtx, {
            marketId: usMarket.id,
            productIds: [euOnlyProduct.id],
        });
        await marketService.addExclusions(storeCtx, {
            marketId: ukMarket.id,
            productVariantIds: [variants[3].id],
        });

        // Market-specific promotional price list for US Market
        await createAndPopulatePriceList(
            scenario,
            {
                name: 'US Launch 15% Off',
                code: 'us-launch-15',
                currencyCode: CurrencyCode.USD,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                marketIds: [usMarket.id],
                priority: 10,
                percentageAdjustment: 15,
            },
            storeCtx,
        );

        // Configure SalesChannels (online channels draw from regional warehouses, not Berlin shelf)
        const onlineWarehouses = [euWarehouse.id, ukWarehouse.id, usWarehouse.id];
        const webChannel = await salesChannelService.update(storeCtx, {
            id: store.defaultSalesChannelId,
            code: 'web-storefront',
            defaultMarketId: euMarket.id,
            assortment: SalesChannelAssortment.ALL_EXCEPT,
            stockLocationIds: onlineWarehouses,
        });
        await salesChannelService.addToAssortment(storeCtx, {
            salesChannelId: webChannel.id,
            productIds: [posProduct.id],
        });

        const mobileChannel = await salesChannelService.create(storeCtx, {
            storeId: store.id,
            code: 'mobile-app',
            token: 'mobile-app-token',
            defaultMarketId: euMarket.id,
            assortment: SalesChannelAssortment.ONLY,
            stockLocationIds: onlineWarehouses,
        });
        await salesChannelService.addToAssortment(storeCtx, {
            salesChannelId: mobileChannel.id,
            productIds: products.slice(0, 4).map(p => p.id),
            productVariantIds: variants[10] ? [variants[10].id] : [],
        });

        // SalesChannel-targeted PriceList for mobile app (5% off in EUR)
        await createAndPopulatePriceList(
            scenario,
            {
                name: 'Mobile App 5% Exclusive',
                code: 'mobile-app-5',
                currencyCode: CurrencyCode.EUR,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
                priority: 8,
                percentageAdjustment: 5,
                targets: [{ type: 'salesChannel', targetId: String(mobileChannel.id) }],
            },
            storeCtx,
        );

        const posChannel = await salesChannelService.create(storeCtx, {
            storeId: store.id,
            code: 'berlin-pos',
            token: 'berlin-pos-token',
            defaultMarketId: euMarket.id,
            allowedMarketIds: [euMarket.id],
            stockLocationIds: [berlinLocation.id],
        });

        // Regional & POS shipping methods
        const posPickupMethod = await createOwnedShippingMethod(
            scenario,
            {
                code: 'berlin-pos-pickup',
                name: 'Berlin In-Store Pickup (€0)',
                rate: 0,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
            },
            storeCtx,
        );
        await createOwnedShippingMethod(
            scenario,
            {
                code: 'uk-royal-mail',
                name: 'UK Tracked Courier',
                rate: 495,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
            },
            storeCtx,
        );
        await createOwnedShippingMethod(
            scenario,
            {
                code: 'us-ground',
                name: 'US Ground Shipping',
                rate: 895,
                owner: { kind: OwnerKind.STORE, storeId: store.id },
            },
            storeCtx,
        );

        // Market-restricted payment methods (sepa-eu-instant keeps automaticSettle: false so FR Mobile stays PaymentAuthorized)
        await createStorePaymentMethod(scenario, store.id, {
            code: 'sepa-eu-instant',
            name: 'SEPA Instant (EU Market Only)',
            marketIds: [euMarket.id],
            automaticSettle: false,
        });
        await createStorePaymentMethod(scenario, store.id, {
            code: 'us-ach-wire',
            name: 'ACH Bank Transfer (US Market Only)',
            marketIds: [usMarket.id],
        });

        // Customers and Orders across Markets, SalesChannels, and lifecycle states
        const clara = await createNamedCustomer(scenario, store.id, {
            firstName: 'Clara',
            lastName: 'Weber',
            emailAddress: 'clara.eu@example.com',
            countryCode: 'DE',
            city: 'Berlin',
        });
        const sam = await createNamedCustomer(scenario, store.id, {
            firstName: 'Sam',
            lastName: 'Miller',
            emailAddress: 'sam.us@example.com',
            countryCode: 'US',
            city: 'Austin',
        });

        // Settled & Delivered EU Web Order
        const webOrder = await placeScenarioOrder(scenario, {
            salesChannelToken: webChannel.token,
            marketCode: euMarket.code,
            customer: clara,
            countryCode: 'DE',
            lines: [{ productVariantId: variants[0].id, quantity: 1 }],
            paymentMethodCode: 'standard-payment',
            settlePayment: true,
        });
        await fulfillOrderLines(scenario, storeCtx, webOrder.id, { targetState: 'Delivered' });

        // Settled & Delivered Berlin POS Order using €0 Pickup
        const posOrder = await placeScenarioOrder(scenario, {
            salesChannelToken: posChannel.token,
            marketCode: euMarket.code,
            customer: clara,
            countryCode: 'DE',
            lines: [
                { productVariantId: variants[0].id, quantity: 1 },
                { productVariantId: posVariants[0].id, quantity: 1 },
            ],
            shippingMethodIds: [posPickupMethod.id],
            paymentMethodCode: 'standard-payment',
            settlePayment: true,
        });
        await fulfillOrderLines(scenario, storeCtx, posOrder.id, { targetState: 'Delivered' });

        // Partially Shipped US Mobile Order (2 units ordered, 1 shipped)
        const usOrder = await placeScenarioOrder(scenario, {
            salesChannelToken: mobileChannel.token,
            marketCode: usMarket.code,
            customer: sam,
            countryCode: 'US',
            lines: [{ productVariantId: variants[1].id, quantity: 2 }],
            paymentMethodCode: 'us-ach-wire',
            settlePayment: true,
        });
        if (!usOrder.lines[0]) {
            throw new Error(`Expected line on US Mobile Order ${usOrder.code}`);
        }
        await fulfillOrderLines(scenario, storeCtx, usOrder.id, {
            lines: [{ orderLineId: usOrder.lines[0].id, quantity: 1 }],
            targetState: 'Shipped',
        });

        // Authorized (unsettled) EU Mobile Order using mobile-app-5 PriceList
        await placeScenarioOrder(scenario, {
            salesChannelToken: mobileChannel.token,
            marketCode: euMarket.code,
            customer: clara,
            countryCode: 'FR',
            lines: [{ productVariantId: variants[1].id, quantity: 1 }],
            paymentMethodCode: 'sepa-eu-instant',
            settlePayment: false,
        });

        // Open cart in UK Market on low-stock variants[0] (UK stock = 2)
        await placeScenarioOrder(scenario, {
            salesChannelToken: webChannel.token,
            marketCode: ukMarket.code,
            customer: clara,
            countryCode: 'GB',
            lines: [{ productVariantId: variants[0].id, quantity: 1 }],
            paymentMethodCode: 'standard-payment',
            leaveAsCart: true,
        });

        return {
            stores: await summarizeStores(scenario),
            credentials: [
                { role: 'SuperAdmin', email: 'superadmin', password: 'superadmin', scope: 'Global' },
                {
                    role: 'Customer (EU)',
                    email: 'clara.eu@example.com',
                    password: 'test',
                    scope: `Store ${store.code}`,
                },
                {
                    role: 'Customer (US)',
                    email: 'sam.us@example.com',
                    password: 'test',
                    scope: `Store ${store.code}`,
                },
            ],
            shopHeadersExample: {
                'vendure-sales-channel-token': posChannel.token,
                'vendure-market': euMarket.code,
            },
            highlights: [
                `MarketPicker switches between eu-eur (EUR, en/de/fr), uk-gbp (GBP), and us-usd (USD); first 5 products carry de/fr translations.`,
                `4 StockLocations with Store x Market x SalesChannel narrowing and uneven stock (UK=2 on variants[0], US=0 on variants[0], UK=0 on variants[2..3]).`,
                `SalesChannels: web-storefront (${webChannel.token}) excludes POS-GIFT-WRAP; mobile-app (mobile-app-token) has ONLY assortment + mobile-app-5 PriceList; berlin-pos (berlin-pos-token) allows only eu-eur + Berlin Retail Store.`,
                `\`buyerPrice\` and \`buyerPrices\` on the Shop API and Cart/Order totals apply SalesChannel PriceLists. \`ProductVariant.priceWithTax\` and Search return the Market price.`,
                `Market exclusions: "${euOnlyProduct?.name ?? 'last product'}" excluded from us-usd; variant ${variants[3]?.sku ?? ''} excluded from uk-gbp.`,
                `Orders span Delivered (Web & POS), PartiallyShipped (US Mobile), PaymentAuthorized (FR Mobile), and an active UK cart.`,
            ],
        };
    },
};

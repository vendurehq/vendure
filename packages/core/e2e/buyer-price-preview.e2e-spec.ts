import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    GlobalFlag,
    LanguageCode,
    ListingStatus,
    OwnerKind,
    Permission,
    PriceListEntryType,
} from '@vendure/common/lib/generated-types';
import {
    AddressBasedTaxZoneStrategy,
    Buyer,
    CacheService,
    ConfigService,
    defaultBuyerTargetStrategies,
    EventBus,
    getRequestId,
    mergeConfig,
    PriceListEntry,
    PriceListEvent,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import {
    createMarket,
    createSalesChannel,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
} from '@vendure/testing';
import { randomUUID } from 'crypto';
import gql from 'graphql-tag';
import path from 'path';
import { filter, firstValueFrom, timeout } from 'rxjs';
import { Logger as TypeOrmLogger } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TestBuyerVisibilityPlugin } from './fixtures/test-plugins/buyer-visibility-test-plugin';
import { getTaxCategoryListDocument } from './graphql/admin-definitions';
import {
    createAdministratorDocument,
    createProductDocument,
    createProductVariantsDocument,
    createRoleDocument,
    createTaxRateDocument,
    getCountryListDocument,
    getCustomerListDocument,
    getZonesDocument,
} from './graphql/shared-definitions';
import {
    createListingDocument,
    createPriceListDocument,
    createSellerDocument,
    setListingStatusDocument,
    upsertEntriesDocument,
} from './utils/marketplace-fixture';
import { findBaseList } from './utils/price-list-test-data';
import { storeScope } from './utils/role-scope';

const previewDocument = gql`
    query Preview($input: BuyerPricePreviewInput!) {
        previewBuyerPrices(input: $input) {
            storeId
            marketId
            salesChannelId
            productVariantId
            sellerId
            currencyCode
            quantity
            destinationCountryCode
            current {
                ...price
            }
            proposed {
                ...price
            }
        }
    }
    fragment price on BuyerPricePreviewResult {
        status
        isPurchasable
        reason
        source
        priceListId
        minQuantity
        amount
        pricesIncludeTax
        price
        taxStatus
        taxCountryCode
        taxZoneId
        includedTaxRate
        applicableTaxRate
        estimatedPriceWithTax
    }
`;

const amount = (productVariantId: string, price: number, minQuantity = 1) => ({
    productVariantId,
    price,
    minQuantity,
    type: PriceListEntryType.FIXED_PRICE,
});

const FORBIDDEN = 'You are not currently authorized to perform this action';

describe('Admin buyer price preview', () => {
    let customerId: string;
    let otherCustomerId: string;
    const companyTargets = vi.fn(async (ctx: RequestContext, buyer: Buyer) => {
        // A probe that carries the administrator or trusts the claimed Company would
        // accidentally grant both Customers access to these negotiated prices.
        if (ctx.activeUserId != null || (await buyer.getCompany())) {
            return [71, 72];
        }
        return String(await buyer.getCustomerId()) === customerId?.slice(2) ? [71] : [];
    });
    const measuredRequestId = randomUUID();
    const queries: string[] = [];
    const logger: TypeOrmLogger = {
        logQuery: sql => {
            // Collection jobs from fixture creation also run SQL while the preview is pending.
            if (getRequestId() === measuredRequestId) {
                queries.push(sql);
            }
        },
        logQueryError: () => undefined,
        logQuerySlow: () => undefined,
        logSchemaBuild: () => undefined,
        logMigration: () => undefined,
        log: () => undefined,
    };
    const config = mergeConfig(testConfig(), {
        plugins: [TestBuyerVisibilityPlugin],
        catalogOptions: {
            buyerTargetStrategies: [
                ...defaultBuyerTargetStrategies,
                { type: 'company', entityIds: true, getTargetIds: companyTargets, hasTarget: () => true },
            ],
        },
        taxOptions: { taxZoneStrategy: new AddressBasedTaxZoneStrategy() },
    });
    const { server, adminClient, shopClient } = createTestEnvironment({
        ...config,
        dbConnectionOptions: { ...config.dbConnectionOptions, logging: ['query'], logger },
    });
    let storeId: string;
    let salesChannelId: string;
    let baseId: string;
    let de: string;
    let at: string;
    let combined: string;
    let ch: string;

    const selection = (marketId: string, productVariantId = 'T_1') => ({
        storeId,
        marketId,
        salesChannelId,
        productVariantId,
    });
    async function preview(selections: object[], changes = {}) {
        const { previewBuyerPrices } = await adminClient.query(previewDocument, {
            input: { selections, ...changes },
        });
        return previewBuyerPrices;
    }
    async function measurePreview(selections: object[], changes: object) {
        queries.length = 0;
        adminClient.setHeader('x-request-id', measuredRequestId);
        try {
            const rows = await preview(selections, changes);
            expect(queries.length).toBeGreaterThan(0);
            expect(
                queries.filter(sql =>
                    /^\s*(INSERT|UPDATE|DELETE|BEGIN|START TRANSACTION|ROLLBACK)\b/i.test(sql),
                ),
            ).toEqual([]);
            return rows;
        } finally {
            adminClient.setHeader('x-request-id', null);
        }
    }
    async function storeList(code: string, priority: number, options = {}) {
        // The default buyer strategy invalidates its active target types on the post-commit
        // event. The mutation response can arrive before that event is delivered.
        const created = firstValueFrom(
            server.app
                .get(EventBus)
                .ofType(PriceListEvent)
                .pipe(
                    filter(event => event.entity.code === code),
                    timeout(5000),
                ),
        );
        const { createPriceList } = await adminClient.query(createPriceListDocument, {
            input: {
                name: code,
                code,
                currencyCode: CurrencyCode.EUR,
                owner: { kind: OwnerKind.STORE, storeId },
                pricesIncludeTax: true,
                priority,
                ...options,
            },
        });
        await created;
        return createPriceList.id;
    }

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                collections: [],
                countries: [...initialData.countries, { name: 'Germany', code: 'DE', zone: 'Europe' }],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 2,
        });
        await adminClient.asSuperAdmin();
        const { activeScope } = await adminClient.query(gql`
            query {
                activeScope {
                    store {
                        id
                    }
                    salesChannel {
                        id
                    }
                }
            }
        `);
        storeId = activeScope.store.id;
        salesChannelId = activeScope.salesChannel.id;
        const { customers } = await adminClient.query(getCustomerListDocument, { options: { take: 2 } });
        customerId = customers.items[0].id;
        otherCustomerId = customers.items[1].id;
        const { countries } = await adminClient.query(getCountryListDocument, {});
        const country = Object.fromEntries(countries.items.map(c => [c.code, c.id]));
        const { zones } = await adminClient.query(getZonesDocument, {});
        const europe = zones.items.find(z => z.name === 'Europe');
        const { taxCategories } = await adminClient.query(getTaxCategoryListDocument);
        const standard = taxCategories.items.find(c => c.name === 'Standard Tax');
        if (!standard || !europe) {
            throw new Error('Missing fixture tax category or Zone');
        }
        await adminClient.query(createTaxRateDocument, {
            input: {
                name: 'DE standard',
                enabled: true,
                value: 19,
                categoryId: standard.id,
                regionId: country.DE,
            },
        });
        const market = (code: string, countryIds: string[], taxCountryCode: string) =>
            createMarket(adminClient, {
                storeId,
                code,
                countryIds,
                taxCountryCode,
                currencyCode: CurrencyCode.EUR,
                defaultTaxZoneId: europe.id,
                pricesIncludeTax: true,
            });
        de = (await market('de', [country.DE], 'DE')).id;
        at = (await market('at', [country.AT], 'AT')).id;
        combined = (await market('combined', [country.DE, country.AT], 'DE')).id;
        ch = (
            await createMarket(adminClient, {
                storeId,
                code: 'ch',
                currencyCode: CurrencyCode.CHF,
                defaultTaxZoneId: europe.id,
            })
        ).id;
        const dataSource = server.app.get(TransactionalConnection).rawConnection;
        baseId = `T_${(await findBaseList(dataSource, storeId.slice(2))).id}`;
        await adminClient.query(upsertEntriesDocument, {
            priceListId: baseId,
            entries: [
                amount('T_1', 10000),
                amount('T_2', 9999),
                amount('T_3', 8800, 5),
                amount('T_4', 10000),
            ],
        });
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(() => server.destroy());

    let firstMarketPrice: Record<string, unknown>;
    let atListId: string;
    let atEntryId: string;

    it('previews a first Market price through the public catalog path without writing it', async () => {
        const selections = [selection(de), selection(at), selection(at), selection(ch)];
        const newMarketPrices = [
            { storeId, marketId: at, productVariantId: 'T_1', price: 10900, pricesIncludeTax: true },
        ];
        const entries = server.app.get(TransactionalConnection).rawConnection.getRepository(PriceListEntry);
        const count = await entries.count();
        const rows = await measurePreview(selections, { newMarketPrices });
        expect(rows.map((r: { marketId: string }) => r.marketId)).toEqual([de, at, at, ch]);
        expect(rows[0].proposed).toEqual(rows[0].current);
        expect(rows[1].current).toMatchObject({
            amount: 10000,
            source: 'PRICE_LIST_ENTRY',
            priceListId: baseId,
            minQuantity: 1,
        });
        expect(rows[1].proposed).toMatchObject({
            amount: 10900,
            source: 'NEW_MARKET_PRICE',
            priceListId: null,
            minQuantity: 1,
            estimatedPriceWithTax: 10900,
            isPurchasable: true,
        });
        expect(rows[2]).toEqual(rows[1]);
        expect(rows[3]).toMatchObject({
            currencyCode: 'CHF',
            current: { status: 'MISSING', reason: 'PRICE_MISSING', amount: null },
            proposed: { status: 'MISSING', reason: 'PRICE_MISSING', amount: null },
        });
        expect(await entries.count()).toBe(count);
        expect((await preview([selection(at)]))[0].current).toEqual(rows[1].current);
        shopClient.setMarketCode('at');
        const { buyerPrice } = await shopClient.query(gql`
            query {
                buyerPrice(productVariantId: "T_1") {
                    priceWithTax
                }
            }
        `);
        expect(buyerPrice.priceWithTax).toBe(10000);
        firstMarketPrice = rows[1].proposed;
    });

    it('matches the saved price once the first Market price is saved on a list', async () => {
        atListId = await storeList('at-public', 1, { marketIds: [at] });
        const { upsertPriceListEntries } = await adminClient.query(upsertEntriesDocument, {
            priceListId: atListId,
            entries: [amount('T_1', 10900)],
        });
        atEntryId = upsertPriceListEntries[0].id;
        const saved = (await preview([selection(at)]))[0].current;
        expect(saved).toEqual({ ...firstMarketPrice, priceListId: atListId, source: 'PRICE_LIST_ENTRY' });
    });

    it('previews a shared price change under a Market exception and a wholesale discount', async () => {
        const edit = { priceListId: baseId, entry: amount('T_1', 12000) };
        const wholesale = await storeList('wholesale', 3, {
            percentageAdjustment: 20,
            targets: [{ type: 'customer', targetId: customerId }],
        });
        const selectionsWithBuyer = [
            selection(de),
            selection(at),
            { ...selection(de), buyer: { customerId } },
            { ...selection(at), buyer: { customerId } },
        ];
        const edited = await measurePreview(selectionsWithBuyer, { upserts: [edit] });
        expect(edited.map((r: { proposed: { amount: number } }) => r.proposed.amount)).toEqual([
            12000, 10900, 9600, 9600,
        ]);
        expect(edited[2].proposed).toMatchObject({
            source: 'PRICE_LIST_ADJUSTMENT',
            priceListId: wholesale,
            minQuantity: null,
        });
        await adminClient.query(upsertEntriesDocument, { priceListId: baseId, entries: [edit.entry] });
        const after = await preview(selectionsWithBuyer);
        for (const [i, row] of after.entries()) {
            expect(row.current).toEqual(edited[i].proposed);
        }
    });

    it('reveals the fallback price when the Market entry is removed', async () => {
        const [removal] = await measurePreview([selection(at)], {
            removals: [{ priceListId: atListId, productVariantId: 'T_1' }],
        });
        expect(removal.proposed).toMatchObject({ priceListId: baseId, amount: 12000 });
        await adminClient.query(
            gql`
                mutation ($list: ID!, $ids: [ID!]!) {
                    deletePriceListEntries(priceListId: $list, ids: $ids) {
                        result
                    }
                }
            `,
            { list: atListId, ids: [atEntryId] },
        );
        expect((await preview([selection(at)]))[0].current).toEqual(removal.proposed);
    });

    it('isolates destination tax in a combined Market and two separate EUR Markets', async () => {
        const rows = await preview([
            { ...selection(combined, 'T_2'), destinationCountryCode: 'AT' },
            { ...selection(combined, 'T_2'), destinationCountryCode: 'DE' },
            selection(at, 'T_2'),
            selection(de, 'T_2'),
        ]);
        expect(rows[0].current).toMatchObject({
            amount: 9999,
            pricesIncludeTax: true,
            taxStatus: 'ESTIMATED',
            taxCountryCode: 'AT',
            includedTaxRate: 19,
            applicableTaxRate: 20,
            price: 8403,
            estimatedPriceWithTax: 10084,
        });
        for (const row of rows.slice(1)) {
            expect(row.current).toMatchObject({ amount: 9999, estimatedPriceWithTax: 9999 });
        }
        expect(rows[1].current.taxCountryCode).toBe('DE');
        expect(rows[2].current.includedTaxRate).toBe(20);
        expect(rows[3].current.includedTaxRate).toBe(19);
    });

    it('keeps prices and taxes isolated across concurrent proposals, quantities, buyers and input order', async () => {
        const priceListId = await storeList('combined-tier', 5, {
            marketIds: [combined],
            targets: [{ type: 'customer', targetId: otherCustomerId }],
        });
        const guest = { ...selection(combined, 'T_2'), destinationCountryCode: 'AT' };
        const customer = { ...guest, buyer: { customerId: otherCustomerId } };
        const selections = [
            guest,
            { ...customer, quantity: 7 },
            { ...guest, quantity: 7 },
            { ...customer, destinationCountryCode: 'DE', quantity: 7 },
            { ...guest, destinationCountryCode: 'DE' },
            { ...customer, quantity: 7 },
        ];
        const changes = (tier: number) => ({
            upserts: [
                { priceListId: baseId, entry: amount('T_2', 11900) },
                { priceListId: baseId, entry: amount('T_2', 5950, 7) },
                { priceListId, entry: amount('T_2', tier, 7) },
            ],
        });
        const reversed = [...selections].reverse();
        const [first, second, reordered] = await Promise.all([
            preview(selections, changes(3570)),
            preview(reversed, changes(2380)),
            preview(reversed, changes(3570)),
        ]);
        expect(reordered).toEqual([...first].reverse());
        const unchanged = await preview(selections);
        const other = [...second].reverse();
        const expected = [12000, 3600, 6000, 3570, 11900, 3600];
        const alternate = [12000, 2400, 6000, 2380, 11900, 2400];
        for (const [i, row] of first.entries()) {
            expect(row.current).toEqual(unchanged[i].current);
            expect(other[i].current).toEqual(row.current);
            expect(row.current.amount).toBe(9999);
            expect(row.proposed.estimatedPriceWithTax).toBe(expected[i]);
            expect(other[i].proposed.estimatedPriceWithTax).toBe(alternate[i]);
        }
        expect(first[1].proposed).toMatchObject({ priceListId, minQuantity: 7 });
        expect(first[2].proposed).toMatchObject({ priceListId: baseId, minQuantity: 7 });
    });

    it('does not let the missing single-unit price hide a tier, zero, or a removal', async () => {
        const one = selection(de, 'T_3');
        const five = { ...one, quantity: 5 };
        const [missing, tier] = await preview([one, five], {
            upserts: [{ priceListId: baseId, entry: amount('T_3', 0) }],
        });
        expect(missing.current.reason).toBe('PRICE_MISSING');
        expect(missing.proposed).toMatchObject({ amount: 0, estimatedPriceWithTax: 0, isPurchasable: true });
        expect(tier.current).toMatchObject({ amount: 8800, minQuantity: 5, isPurchasable: true });
        expect(tier.proposed).toEqual(tier.current);
        const [removed] = await preview([five], {
            removals: [{ priceListId: baseId, productVariantId: 'T_3', minQuantity: 5 }],
        });
        expect(removed.proposed).toMatchObject({ status: 'MISSING', reason: 'PRICE_MISSING' });
    });

    it('rechecks the Store-wide price gate for the first and last price and checks stock at quantity', async () => {
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                owner: { kind: OwnerKind.GLOBAL },
                translations: [
                    { languageCode: LanguageCode.en, name: 'Socks', slug: 'socks', description: '' },
                ],
            },
        });
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'SOCKS',
                    translations: [{ languageCode: LanguageCode.en, name: 'Socks' }],
                    stockOnHand: 2,
                    trackInventory: GlobalFlag.TRUE,
                },
            ],
        });
        const [variant] = createProductVariants;
        if (!variant) {
            throw new Error('The variant was not created');
        }
        const id = variant.id;
        const one = selection(de, id);
        const [germany, austria] = await preview([one, selection(at, id)], {
            newMarketPrices: [
                { storeId, marketId: at, productVariantId: id, price: 10900, pricesIncludeTax: true },
            ],
        });
        expect(germany.current.reason).toBe('NOT_LISTED');
        expect(germany.proposed).toMatchObject({ reason: 'PRICE_MISSING', amount: null });
        expect(austria.current.reason).toBe('NOT_LISTED');
        expect(austria.proposed).toMatchObject({
            isPurchasable: true,
            source: 'NEW_MARKET_PRICE',
            amount: 10900,
        });
        const entry = amount(id, 700);
        const [first, short] = await preview([one, { ...one, quantity: 3 }], {
            upserts: [{ priceListId: baseId, entry }],
        });
        expect(first.current).toMatchObject({ reason: 'NOT_LISTED', price: null });
        expect(first.proposed).toMatchObject({ isPurchasable: true, amount: 700 });
        expect(short.proposed).toMatchObject({ reason: 'OUT_OF_STOCK', isPurchasable: false });
        await adminClient.query(upsertEntriesDocument, { priceListId: baseId, entries: [entry] });
        const [last] = await preview([one], {
            removals: [{ priceListId: baseId, productVariantId: id }],
        });
        expect(last.current).toEqual(first.proposed);
        expect(last.proposed).toEqual(first.current);

        const { createPriceList: shared } = await adminClient.query(createPriceListDocument, {
            input: {
                name: 'Shared',
                code: 'shared',
                owner: { kind: OwnerKind.GLOBAL },
                currencyCode: CurrencyCode.EUR,
                pricesIncludeTax: true,
            },
        });
        await adminClient.query(upsertEntriesDocument, {
            priceListId: shared.id,
            entries: [amount(id, 850)],
        });
        const [inherited] = await preview([one], {
            removals: [{ priceListId: baseId, productVariantId: id }],
        });
        expect(inherited.current.amount).toBe(700);
        expect(inherited.proposed).toMatchObject({ priceListId: shared.id, amount: 850 });
    });

    it('applies discounts at the selected tier and respects priority, time and older ties', async () => {
        const list = await storeList('tier-discount', 2, { marketIds: [de] });
        const scheduled = await storeList('scheduled', 10, {
            validFrom: new Date(Date.now() + 86400000).toISOString(),
        });
        const entry = {
            productVariantId: 'T_4',
            minQuantity: 3,
            type: PriceListEntryType.PERCENTAGE_DISCOUNT,
            percentage: 12.5,
        };
        const four = selection(de, 'T_4');
        const [low, high] = await preview([four, { ...four, quantity: 3 }], {
            upserts: [
                { priceListId: list, entry },
                { priceListId: scheduled, entry: amount('T_4', 1) },
            ],
            newMarketPrices: [
                { storeId, marketId: de, productVariantId: 'T_4', price: 7000, pricesIncludeTax: true },
            ],
        });
        expect(low.proposed.amount).toBe(7000);
        expect(high.proposed).toMatchObject({ amount: 8750, priceListId: list, minQuantity: 3 });
        await adminClient.query(upsertEntriesDocument, { priceListId: list, entries: [entry] });
        expect((await preview([{ ...four, quantity: 3 }]))[0].current).toEqual(high.proposed);
        const tie = await storeList('existing-public', 1, { marketIds: [de] });
        await adminClient.query(upsertEntriesDocument, { priceListId: tie, entries: [amount('T_4', 7000)] });
        const [equal] = await preview([four], {
            newMarketPrices: [
                { storeId, marketId: de, productVariantId: 'T_4', price: 7000, pricesIncludeTax: false },
            ],
        });
        expect(equal.proposed).toEqual(equal.current);
        expect(equal.proposed.priceListId).toBe(tie);
        for (const price of [6900, 7100]) {
            const [conflict] = await preview([four], {
                newMarketPrices: [
                    { storeId, marketId: de, productVariantId: 'T_4', price, pricesIncludeTax: true },
                ],
            });
            expect(conflict.proposed.amount).toBe(Math.min(7000, price));
            expect(conflict.proposed.priceListId).toBe(price < 7000 ? null : tie);
        }
    });

    it('uses the same number of SQL queries for one item and a full batch in one context', async () => {
        const count = async (rows: object[]) => {
            const changes = { upserts: [{ priceListId: baseId, entry: amount('T_1', 42) }] };
            await preview(rows, changes);
            await measurePreview(rows, changes);
            return queries.length;
        };
        const one = await count([{ ...selection(de), quantity: 6 }]);
        const many = await count(
            Array.from({ length: 100 }, (_, i) => ({
                ...selection(de, `T_${1 + (i % 4)}`),
                quantity: 6 + (Math.floor(i / 4) % 20),
            })),
        );
        expect(many).toBe(one);
    });

    it('rejects disallowed combinations, ambiguous edits, missing buyers and invalid inputs', async () => {
        const pos = await createSalesChannel(adminClient, { storeId, code: 'pos', allowedMarketIds: [at] });
        const invalidSelections: Array<[object, string]> = [
            [{ salesChannelId: pos.id }, FORBIDDEN],
            [{ salesChannelId: 'T_99999' }, FORBIDDEN],
            [{ marketId: 'T_99999' }, FORBIDDEN],
            [{ destinationCountryCode: 'AT' }, FORBIDDEN],
            [{ productVariantId: 'T_99999' }, FORBIDDEN],
            [{ sellerId: 'T_99999' }, FORBIDDEN],
            [{ buyer: { customerId: 'T_99999' } }, FORBIDDEN],
            [{ buyer: { customerId, companyId: 'T_99999' } }, FORBIDDEN],
            [{ quantity: 0 }, 'The quantity for the buyer price must be a positive integer'],
        ];
        for (const [invalid, message] of invalidSelections) {
            await expect(preview([selection(de), { ...selection(de), ...invalid }])).rejects.toThrow(message);
        }
        const upsert = { priceListId: baseId, entry: amount('T_1', 1) };
        const repeated = 'The entries repeat the variant';
        const invalidChanges: Array<[object, string]> = [
            [{ upserts: [upsert, upsert] }, repeated],
            [{ upserts: [upsert], removals: [{ priceListId: baseId, productVariantId: 'T_1' }] }, repeated],
            // No selection prices T_2, so the change has no context the caller may preview.
            [{ upserts: [{ priceListId: baseId, entry: amount('T_2', 1) }] }, FORBIDDEN],
            [
                { upserts: [{ priceListId: baseId, entry: amount('T_1', -1) }] },
                'A FIXED_PRICE entry needs a price of 0 or more',
            ],
            [
                { removals: [{ priceListId: baseId, productVariantId: 'T_1', minQuantity: 9999 }] },
                'None of the given entries belong to this price list',
            ],
        ];
        for (const [invalid, message] of invalidChanges) {
            await expect(preview([selection(de)], invalid)).rejects.toThrow(message);
        }
        await expect(preview([])).rejects.toThrow('A buyer price preview needs at least one selection');
        await expect(preview(Array(101).fill(selection(at)))).rejects.toThrow(
            'A buyer price preview accepts at most 100 selections',
        );
    });

    it('keeps the Seller listing gate separate from the shop and responds to Seller-only edits', async () => {
        const { createSeller: seller } = await adminClient.query(createSellerDocument, {
            input: { name: 'Preview Seller' },
        });
        const { createListing: listing } = await adminClient.query(createListingDocument, {
            input: { productVariantId: 'T_2', storeId, sellerId: seller.id },
        });
        const { createPriceList: list } = await adminClient.query(createPriceListDocument, {
            input: {
                name: 'Seller EUR',
                code: 'seller-eur',
                currencyCode: CurrencyCode.EUR,
                pricesIncludeTax: true,
                owner: { kind: OwnerKind.SELLER, sellerId: seller.id },
                isBase: true,
            },
        });
        await adminClient.query(upsertEntriesDocument, {
            priceListId: list.id,
            entries: [amount('T_2', 6800)],
        });
        const selectors = [selection(at, 'T_2'), { ...selection(at, 'T_2'), sellerId: seller.id }];
        const [shop, denied] = await preview(selectors);
        expect(shop.current.amount).toBe(9999);
        expect(denied.current).toMatchObject({ reason: 'NOT_LISTED', priceListId: null, amount: null });
        await adminClient.query(setListingStatusDocument, { id: listing.id, status: ListingStatus.APPROVED });
        const [unchanged, approved] = await preview(selectors, {
            upserts: [{ priceListId: list.id, entry: amount('T_2', 6500) }],
        });
        expect(unchanged.proposed).toEqual(shop.current);
        expect(approved.current).toMatchObject({ amount: 6800, priceListId: list.id });
        expect(approved.proposed).toMatchObject({ amount: 6500, priceListId: list.id });
    });

    it('honors custom pricing, passes no administrator identity, and never infers a source from metadata', async () => {
        const options = server.app.get(ConfigService).catalogOptions;
        const strategy = options.productVariantBuyerPriceStrategy;
        const calculate = vi.fn(async () => ({
            price: 3456,
            priceIncludesTax: false,
            metadata: { appliedPriceList: { id: 'hidden', code: 'hidden' }, private: 'secret' },
        }));
        options.productVariantBuyerPriceStrategy = { calculateUnitPrice: calculate };
        try {
            const [custom, duplicate] = await preview([selection(de), selection(de)], {
                upserts: [{ priceListId: baseId, entry: amount('T_1', 15000) }],
            });
            expect(duplicate).toEqual(custom);
            expect(calculate).toHaveBeenCalledTimes(1);
            expect(calculate).toHaveBeenCalledWith(
                expect.objectContaining({ activeUserId: undefined }),
                expect.anything(),
                expect.objectContaining({ quantity: 1 }),
            );
            expect(custom.current).toMatchObject({
                price: 3456,
                source: 'UNKNOWN',
                priceListId: null,
                minQuantity: null,
            });
            expect(custom.proposed).toMatchObject({ status: 'UNKNOWN', price: null, isPurchasable: null });
            expect(JSON.stringify(custom)).not.toContain('secret');
        } finally {
            options.productVariantBuyerPriceStrategy = strategy;
        }
    });

    it('does not pass a partial Order to a custom tax strategy or assume a rate for a destination', async () => {
        const options = server.app.get(ConfigService).taxOptions;
        const strategy = options.taxZoneStrategy;
        const determineTaxZone = vi.fn(
            (ctx: RequestContext) => ctx.requireMarket().defaultTaxZone ?? undefined,
        );
        options.taxZoneStrategy = { determineTaxZone };
        try {
            const item = selection(combined, 'T_2');
            const [specified, omitted] = await preview([{ ...item, destinationCountryCode: 'AT' }, item], {
                upserts: [{ priceListId: baseId, entry: amount('T_2', 12345) }],
            });
            for (const result of [specified.current, specified.proposed]) {
                expect(result).toMatchObject({
                    status: 'UNKNOWN',
                    isPurchasable: null,
                    taxStatus: 'UNKNOWN',
                    estimatedPriceWithTax: null,
                });
            }
            expect(omitted.current.estimatedPriceWithTax).toBe(9999);
            expect(omitted.proposed.estimatedPriceWithTax).toBe(12345);
            expect(determineTaxZone).toHaveBeenCalledTimes(2);
            expect(determineTaxZone).toHaveBeenCalledWith(
                expect.objectContaining({ apiType: 'shop' }),
                expect.anything(),
                expect.anything(),
                undefined,
            );
        } finally {
            options.taxZoneStrategy = strategy;
        }
    });

    it('verifies Company membership for the Customer alone in the selected sessionless Shop context', async () => {
        const companyId = 'T_71';
        const list = await storeList('company', 5, {
            marketIds: [at],
            targets: [{ type: 'company', targetId: companyId }],
        });
        await adminClient.query(upsertEntriesDocument, {
            priceListId: list,
            entries: [amount('T_2', 5050)],
        });
        const item = selection(at, 'T_2');
        companyTargets.mockClear();
        const [member] = await preview([{ ...item, buyer: { customerId, companyId } }]);
        const [probe, identity] = companyTargets.mock.calls[0];
        expect(probe.apiType).toBe('shop');
        expect(probe.session).toBeUndefined();
        expect(probe.activeUserId).toBeUndefined();
        expect([probe.storeId, probe.marketId, probe.salesChannelId].map(id => `T_${id}`)).toEqual([
            storeId,
            at,
            salesChannelId,
        ]);
        expect(`T_${await identity.getCustomerId()}`).toBe(customerId);
        expect(await identity.getCompany()).toBeUndefined();
        expect(member.current).toMatchObject({ amount: 5050, priceListId: list });
        expect(companyTargets.mock.calls.length).toBeGreaterThan(1);
        expect(String((await companyTargets.mock.calls[1][1].getCompany())?.id)).toBe('71');

        for (const buyer of [
            { customerId: otherCustomerId, companyId },
            { customerId, companyId: 'T_72' },
        ]) {
            companyTargets.mockClear();
            await expect(preview([{ ...item, buyer }])).rejects.toThrow(FORBIDDEN);
            expect(companyTargets).toHaveBeenCalledTimes(1);
            const [context, customer] = companyTargets.mock.calls[0];
            expect(context.activeUserId).toBeUndefined();
            expect(await customer.getCompany()).toBeUndefined();
        }
    });

    it('resolves visibility independently of the shared Shop cache in every Market and channel', async () => {
        const channel = await createSalesChannel(adminClient, { storeId, code: 'counter' });
        await adminClient.query(
            gql`
                mutation ($input: SetTestBuyerCatalogInput!) {
                    setTestBuyerCatalog(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    name: 'Restricted buyer',
                    productVariantIds: ['T_3'],
                    targets: [{ type: 'customer', targetId: otherCustomerId.slice(2) }],
                },
            },
        );
        const cache = server.app.get(CacheService);
        const read = vi.spyOn(cache, 'get');
        const write = vi.spyOn(cache, 'set');
        const [strategy] = server.app.get(ConfigService).catalogOptions.buyerVisibilityStrategies;
        const visibility = vi.spyOn(strategy, 'getVisibility');
        try {
            const buyer = { customerId: otherCustomerId };
            const selections = [
                selection(de, 'T_2'),
                selection(at, 'T_2'),
                { ...selection(de, 'T_2'), buyer },
                { ...selection(at, 'T_2'), buyer },
                { ...selection(de, 'T_2'), buyer, salesChannelId: channel.id },
            ];
            const edits = { upserts: [{ priceListId: baseId, entry: amount('T_2', 14000) }] };
            const first = await preview(selections, edits);
            const reverse = await preview([...selections].reverse(), edits);
            expect(reverse).toEqual([...first].reverse());
            for (const i of [2, 3, 4]) {
                for (const result of [first[i].current, first[i].proposed]) {
                    expect(result).toMatchObject({
                        reason: 'NOT_VISIBLE_TO_BUYER',
                        isPurchasable: false,
                        priceListId: null,
                        amount: null,
                    });
                }
            }
            for (const i of [0, 1]) {
                expect(first[i].current.isPurchasable).toBe(true);
                expect(first[i].proposed.amount).toBe(14000);
            }
            expect(visibility).toHaveBeenCalled();
            for (const [ctx, input] of visibility.mock.calls) {
                expect(ctx.session).toBeUndefined();
                expect(input.sellerId).toBeUndefined();
            }
            expect(read.mock.calls.some(([key]) => key.startsWith('buyer-visibility:'))).toBe(false);
            expect(write.mock.calls.some(([key]) => key.startsWith('buyer-visibility:'))).toBe(false);
        } finally {
            visibility.mockRestore();
            read.mockRestore();
            write.mockRestore();
        }
    });

    it('checks Market, channel and buyer visibility before returning any price or negotiation details', async () => {
        const pos = await createSalesChannel(adminClient, { storeId, code: 'limited', assortment: 'ONLY' });
        await adminClient.query(
            gql`
                mutation ($input: MarketExclusionsInput!) {
                    addMarketExclusions(input: $input) {
                        id
                    }
                }
            `,
            { input: { marketId: de, productVariantIds: ['T_4'] } },
        );
        await adminClient.query(
            gql`
                mutation ($input: SetTestBuyerCatalogInput!) {
                    setTestBuyerCatalog(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    name: 'One product',
                    productVariantIds: ['T_1'],
                    targets: [{ type: 'customer', targetId: customerId.slice(2) }],
                },
            },
        );
        const buyer = { customerId };
        const [market, channel, hidden, guest] = await preview([
            { ...selection(de, 'T_4'), salesChannelId: pos.id, buyer },
            { ...selection(at, 'T_4'), salesChannelId: pos.id, buyer },
            { ...selection(at, 'T_4'), buyer },
            selection(at, 'T_4'),
        ]);
        expect(market.current.reason).toBe('MARKET_EXCLUDED');
        expect(channel.current.reason).toBe('NOT_IN_SALES_CHANNEL');
        expect(hidden.current).toMatchObject({
            reason: 'NOT_VISIBLE_TO_BUYER',
            isPurchasable: false,
            amount: null,
            price: null,
            priceListId: null,
        });
        expect(guest.current.isPurchasable).toBe(true);
    });

    it('keeps two Store roles scoped and requires both list and buyer access', async () => {
        const { createCustomerPool } = await adminClient.query(gql`
            mutation {
                createCustomerPool(input: { code: "separate" }) {
                    id
                }
            }
        `);
        const other = await createStore(adminClient, {
            code: 'unrelated',
            globalCatalog: 'ALL_EXCEPT',
            poolId: createCustomerPool.id,
        });
        const channel = await createSalesChannel(adminClient, {
            storeId: other.storeId,
            code: 'unrelated-web',
        });
        const outside = {
            ...selection(other.defaultMarketId),
            storeId: other.storeId,
            salesChannelId: channel.id,
        };
        expect((await preview([outside]))[0].storeId).toBe(other.storeId);
        await expect(preview([{ ...outside, buyer: { customerId } }])).rejects.toThrow(FORBIDDEN);
        const password = randomUUID();
        const emailAddress = `${randomUUID()}@example.com`;
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'preview-reader',
                description: 'Preview public prices',
                permissions: [
                    Permission.ReadStore,
                    Permission.ReadProduct,
                    Permission.ReadMarket,
                    Permission.ReadSalesChannel,
                    Permission.ReadPriceList,
                ],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                emailAddress,
                password,
                firstName: 'Preview',
                lastName: 'Reader',
                roleAssignments: [storeId, other.storeId].map(id => ({
                    roleId: createRole.id,
                    scope: storeScope(id),
                })),
            },
        });
        await adminClient.asUserWithCredentials(emailAddress, password);
        adminClient.setStoreHeader(storeId);
        try {
            expect((await preview([selection(de)]))[0].current).toMatchObject({
                status: 'PRICED',
                taxZoneId: null,
                applicableTaxRate: null,
                includedTaxRate: null,
            });
            await expect(preview([{ ...selection(de), buyer: { customerId } }])).rejects.toThrow(FORBIDDEN);
            await expect(preview([selection(de), outside])).rejects.toThrow(FORBIDDEN);
            await expect(
                preview([selection(de)], {
                    upserts: [{ priceListId: baseId, entry: amount('T_1', 99) }],
                }),
            ).rejects.toThrow(FORBIDDEN);
            await expect(
                preview([selection(de)], {
                    newMarketPrices: [
                        { storeId, marketId: de, productVariantId: 'T_1', price: 99, pricesIncludeTax: true },
                    ],
                }),
            ).rejects.toThrow(FORBIDDEN);
            adminClient.setStoreHeader(other.storeId);
            expect((await preview([outside]))[0].storeId).toBe(other.storeId);
            await expect(preview([selection(de)])).rejects.toThrow(FORBIDDEN);
        } finally {
            adminClient.setStoreHeader(undefined);
            await adminClient.asSuperAdmin();
        }
    });
});

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    GlobalFlag,
    LanguageCode,
    OwnerKind,
    PriceListEntryType,
} from '@vendure/common/lib/generated-types';
import { AddressBasedTaxZoneStrategy, EventBus, mergeConfig, PriceListEvent } from '@vendure/core';
import { createMarket, createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { filter, firstValueFrom, timeout } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getTaxCategoryListDocument } from './graphql/admin-definitions';
import {
    createProductDocument,
    createProductVariantsDocument,
    createTaxRateDocument,
    getCountryListDocument,
    getCustomerListDocument,
    getZonesDocument,
} from './graphql/shared-definitions';
import { createPriceListDocument, upsertEntriesDocument } from './utils/marketplace-fixture';

/**
 * The Dashboard sets one Market's price of a variant with a dedicated list of the Store: public,
 * undated, for that one Market, at priority 1, with a code made of the Market, the currency and the
 * tax basis. It creates the list on the first save and then only writes entries into it, through
 * savePriceListEntryChanges with the entry it read as the expectation.
 *
 * These tests hold the server to what that convention relies on:
 * - a Store list at priority 1 beats the price the variant falls back to, also when that comes
 *   from a global list at a higher priority, and the shared price keeps the other Markets;
 * - the code is unique per owner, so concurrent first saves end with one list;
 * - expectations make concurrent first saves of the entry fail instead of overwrite;
 * - a preview of a new Market price shows what the saved list then charges.
 */

const priceFields = `
    status
    isPurchasable
    source
    priceListId
    amount
    pricesIncludeTax
    taxStatus
    taxCountryCode
    applicableTaxRate
    estimatedPriceWithTax
`;

const previewDocument = gql`
    query MarketPricePreview($input: BuyerPricePreviewInput!) {
        previewBuyerPrices(input: $input) {
            marketId
            destinationCountryCode
            current {
                ${priceFields}
            }
            proposed {
                ${priceFields}
            }
        }
    }
`;

const saveDocument = gql`
    mutation SaveMarketPrice($input: PriceListEntryChangesInput!) {
        savePriceListEntryChanges(input: $input) {
            saved
            entries {
                id
                priceListId
                price
            }
            failures {
                kind
                index
                priceListId
                code
            }
        }
    }
`;

const listsDocument = gql`
    query MarketPriceLists($options: PriceListListOptions) {
        priceLists(options: $options) {
            items {
                id
                code
                priority
                marketIds
                validFrom
                validUntil
                enabled
                pricesIncludeTax
                owner {
                    kind
                    storeId
                }
                targets {
                    type
                    targetId
                }
            }
        }
    }
`;

const entryDocument = gql`
    query MarketPriceEntry($priceListId: ID!, $options: PriceListEntryListOptions) {
        priceListEntries(priceListId: $priceListId, options: $options) {
            items {
                id
                updatedAt
                type
                price
            }
        }
    }
`;

const amount = (productVariantId: string, price: number) => ({
    productVariantId,
    price,
    minQuantity: 1,
    type: PriceListEntryType.FIXED_PRICE,
});

// The tests run in order, like the operator's work: each one builds on the dedicated list and the
// price that the tests before it created and saved.
describe('A Market price in a dedicated Store list', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), { taxOptions: { taxZoneStrategy: new AddressBasedTaxZoneStrategy() } }),
    );
    let storeId: string;
    let salesChannelId: string;
    let customerId: string;
    let de: string;
    let at: string;
    let lamp: string;
    let laptop: string;
    let sharedId: string;
    let marketListId: string;
    let firstPrice: Record<string, unknown>;

    const selection = (marketId: string, productVariantId = lamp) => ({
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

    function save(input: object) {
        return adminClient.query(saveDocument, { input }).then(result => result.savePriceListEntryChanges);
    }

    async function marketEntry(productVariantId = lamp) {
        const { priceListEntries } = await adminClient.query(entryDocument, {
            priceListId: marketListId,
            options: { filter: { productVariantId: { eq: productVariantId }, minQuantity: { eq: 1 } } },
        });
        return priceListEntries.items[0];
    }

    const asRead = (entry: { id: string; updatedAt: string; type: string; price: number }) => ({
        exists: true,
        id: entry.id,
        updatedAt: entry.updatedAt,
        type: entry.type,
        price: entry.price,
    });

    /** The default buyer strategy learns of new target types on the post-commit event. */
    function created(code: string) {
        return firstValueFrom(
            server.app
                .get(EventBus)
                .ofType(PriceListEvent)
                .pipe(
                    filter(event => event.type === 'created' && event.entity.code === code),
                    timeout(5000),
                ),
        );
    }

    async function storeList(code: string, priority: number, options = {}) {
        const event = created(code);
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
        await event;
        return createPriceList.id;
    }

    // What the Dashboard creates on the first save of the Austrian price.
    const marketListInput = () => ({
        owner: { kind: OwnerKind.STORE, storeId },
        name: 'Market price · at · EUR incl. tax',
        code: `market-price-${at}-eur-incl-tax`,
        currencyCode: CurrencyCode.EUR,
        marketIds: [at],
        pricesIncludeTax: true,
        priority: 1,
        enabled: true,
        targets: [{ type: 'public' }],
    });

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                collections: [],
                countries: [...initialData.countries, { name: 'Germany', code: 'DE', zone: 'Europe' }],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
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
        const { customers } = await adminClient.query(getCustomerListDocument, { options: { take: 1 } });
        customerId = customers.items[0].id;
        const { countries } = await adminClient.query(getCountryListDocument, {});
        const country = Object.fromEntries(countries.items.map(c => [c.code, c.id]));
        const { zones } = await adminClient.query(getZonesDocument, {});
        const europe = zones.items.find(z => z.name === 'Europe');
        const { taxCategories } = await adminClient.query(getTaxCategoryListDocument);
        const standard = taxCategories.items.find(c => c.name === 'Standard Tax');
        if (!standard || !europe) {
            throw new Error('Missing fixture tax category or Zone');
        }
        // Austria keeps the Europe rate of 20%. Germany gets its own 19%.
        await adminClient.query(createTaxRateDocument, {
            input: {
                name: 'DE standard',
                enabled: true,
                value: 19,
                categoryId: standard.id,
                regionId: country.DE,
            },
        });
        const market = (code: string, countryId: string, taxCountryCode: string) =>
            createMarket(adminClient, {
                storeId,
                code,
                countryIds: [countryId],
                taxCountryCode,
                currencyCode: CurrencyCode.EUR,
                defaultTaxZoneId: europe.id,
                pricesIncludeTax: true,
            });
        de = (await market('de', country.DE, 'DE')).id;
        at = (await market('at', country.AT, 'AT')).id;

        // A global product, priced for every Store by a global list at a priority above 0.
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                owner: { kind: OwnerKind.GLOBAL },
                translations: [
                    { languageCode: LanguageCode.en, name: 'Lamp', slug: 'lamp', description: '' },
                ],
            },
        });
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'LAMP',
                    translations: [{ languageCode: LanguageCode.en, name: 'Lamp' }],
                    trackInventory: GlobalFlag.FALSE,
                },
            ],
        });
        const [variant] = createProductVariants;
        if (!variant) {
            throw new Error('The variant was not created');
        }
        lamp = variant.id;
        // A variant of the imported catalogue, without a price in the shared list.
        const { productVariants } = await adminClient.query(
            gql`
                query ($sku: String!) {
                    productVariants(options: { filter: { sku: { eq: $sku } } }) {
                        items {
                            id
                        }
                    }
                }
            `,
            { sku: 'L2201308' },
        );
        laptop = productVariants.items[0].id;
        const event = created('shared-eur');
        const { createPriceList: shared } = await adminClient.query(createPriceListDocument, {
            input: {
                name: 'Shared EUR',
                code: 'shared-eur',
                owner: { kind: OwnerKind.GLOBAL },
                currencyCode: CurrencyCode.EUR,
                pricesIncludeTax: true,
                priority: 5,
            },
        });
        await event;
        sharedId = shared.id;
        await adminClient.query(upsertEntriesDocument, {
            priceListId: sharedId,
            entries: [amount(lamp, 10000)],
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(() => server.destroy());

    it('previews the Austrian price before saving and keeps Germany on the shared price', async () => {
        const [germany, austria] = await preview([selection(de), selection(at)], {
            newMarketPrices: [
                { storeId, marketId: at, productVariantId: lamp, price: 10900, pricesIncludeTax: true },
            ],
        });
        expect(germany.current).toMatchObject({
            isPurchasable: true,
            source: 'PRICE_LIST_ENTRY',
            priceListId: sharedId,
            amount: 10000,
            taxCountryCode: 'DE',
            applicableTaxRate: 19,
            estimatedPriceWithTax: 10000,
        });
        expect(germany.proposed).toEqual(germany.current);
        expect(austria.current).toMatchObject({
            priceListId: sharedId,
            amount: 10000,
            applicableTaxRate: 20,
        });
        expect(austria.proposed).toMatchObject({
            isPurchasable: true,
            source: 'NEW_MARKET_PRICE',
            priceListId: null,
            amount: 10900,
            taxCountryCode: 'AT',
            applicableTaxRate: 20,
            estimatedPriceWithTax: 10900,
        });
        firstPrice = austria.proposed;
    });

    it('creates one dedicated list when two first saves race', async () => {
        const event = created(marketListInput().code);
        const results = await Promise.allSettled([
            adminClient.query(createPriceListDocument, { input: marketListInput() }),
            adminClient.query(createPriceListDocument, { input: marketListInput() }),
        ]);
        await event;
        const fulfilled = results.filter(r => r.status === 'fulfilled');
        expect(fulfilled).toHaveLength(1);
        expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
        const { priceLists } = await adminClient.query(listsDocument, {
            options: { filter: { code: { eq: marketListInput().code } } },
        });
        expect(priceLists.items).toHaveLength(1);
        marketListId = priceLists.items[0].id;
        expect(priceLists.items[0]).toMatchObject({
            priority: 1,
            marketIds: [at],
            validFrom: null,
            validUntil: null,
            enabled: true,
            pricesIncludeTax: true,
            owner: { kind: 'STORE', storeId },
            targets: [{ type: 'public', targetId: null }],
        });
    });

    it('saves exactly one of two first prices, and the other after a retry on what is saved', async () => {
        const first = (price: number) =>
            save({
                upserts: [
                    { priceListId: marketListId, entry: amount(lamp, price), expected: { exists: false } },
                ],
            });
        const results = await Promise.all([first(10950), first(10900)]);
        expect(results.filter(r => r.saved)).toHaveLength(1);
        const [loser] = results.filter(r => !r.saved);
        expect(loser.failures).toEqual([
            expect.objectContaining({
                kind: 'UPSERT',
                index: 0,
                priceListId: marketListId,
                code: 'ENTRY_EXISTS',
            }),
        ]);
        const saved = await marketEntry();
        const retry = await save({
            upserts: [{ priceListId: marketListId, entry: amount(lamp, 10900), expected: asRead(saved) }],
        });
        expect(retry.saved).toBe(true);
        expect((await marketEntry()).price).toBe(10900);
    });

    it('charges in Austria what the preview showed, ahead of the global list at priority 5', async () => {
        const [germany, austria] = await preview([selection(de), selection(at)]);
        // If the resolver ranked a global list by its own priority, the shared 10000 would win here.
        expect(austria.current).toEqual({
            ...firstPrice,
            source: 'PRICE_LIST_ENTRY',
            priceListId: marketListId,
        });
        expect(germany.current).toMatchObject({ priceListId: sharedId, amount: 10000 });
    });

    it('keeps the Austrian price when the shared price changes', async () => {
        await adminClient.query(upsertEntriesDocument, {
            priceListId: sharedId,
            entries: [amount(lamp, 12000)],
        });
        const [germany, austria] = await preview([selection(de), selection(at)]);
        expect(germany.current).toMatchObject({
            priceListId: sharedId,
            amount: 12000,
            taxCountryCode: 'DE',
            applicableTaxRate: 19,
            estimatedPriceWithTax: 12000,
        });
        expect(austria.current).toMatchObject({
            priceListId: marketListId,
            amount: 10900,
            taxCountryCode: 'AT',
            applicableTaxRate: 20,
            estimatedPriceWithTax: 10900,
        });
    });

    it('beats the Store base list too', async () => {
        const { priceLists } = await adminClient.query(listsDocument, {
            options: { filter: { isBase: { eq: true }, currencyCode: { eq: CurrencyCode.EUR } } },
        });
        const base = priceLists.items.find(
            (list: { owner: { kind: string; storeId: string | null } }) =>
                list.owner.kind === 'STORE' && list.owner.storeId === storeId,
        );
        if (!base) {
            throw new Error('The Store has no EUR base list');
        }
        const baseId = base.id;
        await adminClient.query(upsertEntriesDocument, {
            priceListId: baseId,
            entries: [amount(laptop, 10000)],
        });
        const [, austria] = await preview([selection(de, laptop), selection(at, laptop)], {
            upserts: [{ priceListId: marketListId, entry: amount(laptop, 10900) }],
        });
        expect(austria.current).toMatchObject({ priceListId: baseId, amount: 10000 });
        expect(austria.proposed).toMatchObject({ priceListId: marketListId, amount: 10900 });
    });

    it('leaves a wholesale list and a running promotion in charge for their buyers', async () => {
        // Both lists beat the Market price. Delete them also when an assertion fails, so that the
        // next tests do not fail for the wrong reason.
        const extra: string[] = [];
        try {
            const wholesale = await storeList('wholesale', 10, {
                targets: [{ type: 'customer', targetId: customerId }],
            });
            extra.push(wholesale);
            await adminClient.query(upsertEntriesDocument, {
                priceListId: wholesale,
                entries: [amount(lamp, 9000)],
            });
            const buyer = { ...selection(at), buyer: { customerId } };
            const [guest, customer] = await preview([selection(at), buyer]);
            expect(guest.current).toMatchObject({ priceListId: marketListId, amount: 10900 });
            expect(customer.current).toMatchObject({ priceListId: wholesale, amount: 9000 });

            const promotion = await storeList('winter-sale', 5, {
                validFrom: new Date(Date.now() - 86400000).toISOString(),
                validUntil: new Date(Date.now() + 86400000).toISOString(),
            });
            extra.push(promotion);
            await adminClient.query(upsertEntriesDocument, {
                priceListId: promotion,
                entries: [amount(lamp, 9500)],
            });
            const [during] = await preview([selection(at)]);
            expect(during.current).toMatchObject({ priceListId: promotion, amount: 9500 });

            // A save of the Market price changes only its own entry, and never raises the list's priority.
            const saved = await marketEntry();
            const result = await save({
                upserts: [{ priceListId: marketListId, entry: amount(lamp, 10800), expected: asRead(saved) }],
            });
            expect(result.saved).toBe(true);
            const { priceLists } = await adminClient.query(listsDocument, {
                options: {
                    filter: { id: { in: [marketListId, promotion, wholesale] } },
                    sort: { priority: 'ASC' },
                },
            });
            expect(priceLists.items.map((list: { priority: number }) => list.priority)).toEqual([1, 5, 10]);
            expect((await preview([selection(at)]))[0].current).toMatchObject({
                priceListId: promotion,
                amount: 9500,
            });
        } finally {
            for (const id of extra) {
                await adminClient.query(
                    gql`
                        mutation ($id: ID!) {
                            deletePriceList(id: $id) {
                                result
                            }
                        }
                    `,
                    { id },
                );
            }
        }
    });

    it('falls back to the shared price when the Austrian price is removed', async () => {
        const [planned] = await preview([selection(at)], {
            removals: [{ priceListId: marketListId, productVariantId: lamp, minQuantity: 1 }],
        });
        expect(planned.current).toMatchObject({ priceListId: marketListId, amount: 10800 });
        expect(planned.proposed).toMatchObject({ priceListId: sharedId, amount: 12000 });
        const saved = await marketEntry();
        const result = await save({
            removals: [
                {
                    priceListId: marketListId,
                    productVariantId: lamp,
                    minQuantity: 1,
                    expected: asRead(saved),
                },
            ],
        });
        expect(result.saved).toBe(true);
        expect((await preview([selection(at)]))[0].current).toEqual(planned.proposed);
    });
});

import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    Channel,
    mergeConfig,
    migrateChannelsToStores,
    migrateProductVariantPricesToPriceLists,
    PriceList,
    PriceListEntry,
    removeLegacyProductVariantPriceTable,
    TransactionalConnection,
} from '@vendure/core';
import { ensureProductVariantPricesMigrated } from '@vendure/core/dist/migration-utils/v4_0_stores_prices';
import { DataSource, IsNull, QueryRunner, Table } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { LoadedFixture, loadFixture, touchpoints, v3ChannelFixtures } from './fixtures/v3-channels';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import { addItemToOrderDocument, removeAllOrderLinesDocument } from './graphql/shop-definitions';
import { inCurrencyMarket } from './utils/currency-market';

const getShopPricesDocument = shopGraphql(`
    query GetMigrationShopPrices {
        products(options: { take: 100 }) {
            items {
                variants {
                    sku
                    price
                    priceWithTax
                    currencyCode
                }
            }
        }
    }
`);

const getVariantIdsDocument = shopGraphql(`
    query GetMigrationVariantIds {
        products(options: { take: 100 }) {
            items {
                slug
                variants {
                    id
                }
            }
        }
    }
`);

const silentLog = { info: () => undefined, warn: () => undefined };

interface V3PriceRow {
    createdAt: Date;
    updatedAt: Date;
    price: number;
    channelId: string;
    currencyCode: CurrencyCode;
    variantId: string;
    customFieldsNote: string | null;
}

/**
 * Rewinds the prices to v3: a `product_variant_price` row for each price of each Channel, and no
 * PriceList entries or global default lists. Returns the rows and the number of deleted global lists.
 */
async function moveEntriesToV3Table(
    rawConnection: DataSource,
): Promise<{ rows: V3PriceRow[]; globalLists: number }> {
    const queryRunner = rawConnection.createQueryRunner();
    try {
        const dateType = rawConnection.options.type === 'postgres' ? 'timestamp' : 'datetime';
        await queryRunner.createTable(
            new Table({
                name: 'product_variant_price',
                columns: [
                    {
                        name: 'id',
                        type: 'integer',
                        isPrimary: true,
                        isGenerated: true,
                        generationStrategy: 'increment',
                    },
                    { name: 'createdAt', type: dateType },
                    { name: 'updatedAt', type: dateType },
                    { name: 'price', type: 'integer' },
                    { name: 'channelId', type: 'integer', isNullable: true },
                    { name: 'currencyCode', type: 'varchar' },
                    { name: 'variantId', type: 'integer', isNullable: true },
                    { name: 'customFieldsNote', type: 'varchar', length: '255', isNullable: true },
                ],
            }),
        );
    } finally {
        await queryRunner.release();
    }
    const channels = await rawConnection.getRepository(Channel).find();
    const defaultChannel = channels.find(c => c.code === DEFAULT_CHANNEL_CODE) as Channel;
    const entries = await rawConnection.getRepository(PriceListEntry).find({
        where: { minQuantity: 1, priceList: { ownerSellerId: IsNull() } },
        relations: { priceList: true },
    });
    const rows: V3PriceRow[] = [];
    for (const entry of entries) {
        const list = entry.priceList;
        const channelId =
            list.ownerStoreId == null && list.code.startsWith('default-')
                ? defaultChannel.id
                : list.isBase
                  ? list.ownerStoreId
                  : undefined;
        if (channelId != null) {
            rows.push({
                createdAt: entry.createdAt,
                updatedAt: entry.updatedAt,
                price: entry.price as number,
                channelId: String(channelId),
                currencyCode: list.currencyCode,
                variantId: String(entry.productVariantId),
                customFieldsNote: `v3 ${String(entry.productVariantId)}`,
            });
        }
    }
    await insertV3Rows(rawConnection, rows);
    await rawConnection.getRepository(PriceListEntry).delete({ minQuantity: 1 });
    const { affected } = await rawConnection
        .getRepository(PriceList)
        .delete({ ownerStoreId: IsNull(), ownerSellerId: IsNull(), isBase: false });
    return { rows, globalLists: affected ?? 0 };
}

async function insertV3Rows(rawConnection: DataSource, rows: V3PriceRow[]) {
    await rawConnection
        .createQueryBuilder()
        .insert()
        .into('product_variant_price', Object.keys(rows[0]))
        .values(rows)
        .execute();
}

async function withQueryRunner<T>(rawConnection: DataSource, fn: (qr: QueryRunner) => Promise<T>) {
    const queryRunner = rawConnection.createQueryRunner();
    try {
        return await fn(queryRunner);
    } finally {
        await queryRunner.release();
    }
}

/**
 * The phase of the v4 upgrade that moves the prices of ProductVariants from the v3
 * `product_variant_price` table to PriceLists. For each fixture, the prices that the Shop API shows
 * and that a buyer pays are captured, the prices are moved back to a v3 table, the helper copies
 * them to the PriceLists again, and the prices must be the same as before.
 */
describe('migrateProductVariantPricesToPriceLists()', () => {
    const config = mergeConfig(testConfig(), {
        customFields: { PriceListEntry: [{ name: 'note', type: 'string', nullable: true }] },
    });

    describe.each(v3ChannelFixtures)('$name', fixture => {
        let loaded: LoadedFixture;
        let rawConnection: DataSource;
        let pricesBefore: Record<string, string>;
        let v3: { rows: V3PriceRow[]; globalLists: number };

        beforeAll(async () => {
            loaded = await loadFixture(fixture, config);
            rawConnection = loaded.server.app.get(TransactionalConnection).rawConnection;
            pricesBefore = await capturePrices();
            v3 = await moveEntriesToV3Table(rawConnection);
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await loaded?.server.destroy();
        });

        /** Each (Channel, currency, SKU) price in the Shop API, and each line price a buyer pays. */
        async function capturePrices(): Promise<Record<string, string>> {
            const { shopClient } = loaded;
            const prices: Record<string, string> = {};
            const channels = await rawConnection.getRepository(Channel).find();
            for (const [code, { id, token }] of Object.entries(loaded.channels)) {
                const channel = channels.find(c => String(c.id) === String(id).replace(/^T_/, ''));
                for (const currencyCode of channel?.availableCurrencyCodes ?? []) {
                    shopClient.setChannelToken(token);
                    const { products } = await shopClient.query(
                        getShopPricesDocument,
                        {},
                        currencyCode === channel?.defaultCurrencyCode
                            ? {}
                            : inCurrencyMarket(currencyCode, code),
                    );
                    for (const variant of products.items.flatMap(p => p.variants)) {
                        prices[`${code} ${currencyCode} ${variant.sku}`] =
                            `${variant.price}/${variant.priceWithTax} ${variant.currencyCode}`;
                    }
                }
            }
            // What a buyer of each fixture order pays in an order placed now
            for (const order of fixture.orders ?? []) {
                const { token } = loaded.channels[order.channel];
                shopClient.setChannelToken(token);
                await shopClient.asUserWithCredentials(order.emailAddress, 'test');
                shopClient.setChannelToken(token);
                const { products } = await shopClient.query(getVariantIdsDocument);
                for (const product of products.items.filter(p => order.products.includes(p.slug as any))) {
                    const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                        productVariantId: product.variants[0].id,
                        quantity: 1,
                    });
                    if (!('lines' in addItemToOrder)) {
                        throw new Error(JSON.stringify(addItemToOrder));
                    }
                    const line = addItemToOrder.lines.find(
                        l => l.productVariant.id === product.variants[0].id,
                    );
                    prices[`${order.channel} ${order.emailAddress} ${product.slug}`] =
                        `${line?.unitPrice}/${line?.unitPriceWithTax}`;
                }
                await shopClient.query(removeAllOrderLinesDocument);
                await shopClient.asAnonymousUser();
            }
            return prices;
        }

        it('copies every v3 price', async () => {
            const result = await withQueryRunner(rawConnection, qr =>
                migrateProductVariantPricesToPriceLists(qr, { log: silentLog }),
            );
            // The global default lists are created again, and every Store already has its base lists
            expect(result).toEqual({
                entries: v3.rows.length,
                priceLists: v3.globalLists,
                skipped: 0,
                skippedChannelIds: [],
                withoutVariantOrChannel: 0,
            });
            expect(v3.globalLists).toBeGreaterThan(0);
        });

        // The phase-2 rehearsal of the upgrade: what a buyer pays does not change
        it('keeps every price a buyer sees and pays', async () => {
            // Every Channel shows prices, and every fixture order's buyer pays one
            const keys = Object.keys(pricesBefore);
            for (const code of Object.keys(loaded.channels)) {
                expect(keys.some(key => key.startsWith(`${code} `))).toBe(true);
            }
            for (const order of fixture.orders ?? []) {
                expect(keys.some(key => key.startsWith(`${order.channel} ${order.emailAddress} `))).toBe(
                    true,
                );
            }
            expect(await capturePrices()).toEqual(pricesBefore);
        });

        it('copies the custom field values', async () => {
            const entries = await rawConnection.getRepository(PriceListEntry).find();
            expect(entries.length).toBe(v3.rows.length);
            for (const entry of entries) {
                expect((entry.customFields as any).note).toBe(`v3 ${String(entry.productVariantId)}`);
            }
        });

        it('is a no-op when run again', async () => {
            const result = await withQueryRunner(rawConnection, qr =>
                migrateProductVariantPricesToPriceLists(qr, { log: silentLog }),
            );
            expect(result).toEqual({
                entries: 0,
                priceLists: 0,
                skipped: 0,
                skippedChannelIds: [],
                withoutVariantOrChannel: 0,
            });
        });

        it('lists a v3 price changed since as not applied, and drops the v3 table', async () => {
            const [entry] = await rawConnection.getRepository(PriceListEntry).find({ take: 1 });
            await rawConnection.getRepository(PriceListEntry).update(entry.id, { price: 1 });
            await withQueryRunner(rawConnection, async qr => {
                const result = await removeLegacyProductVariantPriceTable(qr, { log: silentLog });
                expect(result.notApplied).toEqual([
                    expect.objectContaining({ productVariantId: String(entry.productVariantId) }),
                ]);
                expect(await qr.hasTable('product_variant_price')).toBe(false);
            });
        });
    });

    /**
     * The cases the fixtures don't have: a currency only the v3 prices use, prices of a Channel
     * without a Store, duplicate v3 rows, the startup check, onlyChannelIds and the removal guard.
     */
    describe('edge cases', () => {
        let loaded: LoadedFixture;
        let rawConnection: DataSource;
        let v3: { rows: V3PriceRow[]; globalLists: number };
        let webId: string;
        let appId: string;
        let v1: V3PriceRow;
        let v2: V3PriceRow;
        const missingChannelId = '9999';
        const now = Date.now();

        beforeAll(async () => {
            loaded = await loadFixture({ ...touchpoints, name: 'touchpoints_edge' }, config);
            rawConnection = loaded.server.app.get(TransactionalConnection).rawConnection;
            v3 = await moveEntriesToV3Table(rawConnection);
            webId = loaded.channels.web.id.replace(/^T_/, '');
            appId = loaded.channels.app.id.replace(/^T_/, '');
            [v1, v2] = v3.rows.filter(r => r.channelId === webId && r.currencyCode === CurrencyCode.USD);
            const row = (over: Partial<V3PriceRow>): V3PriceRow => ({
                ...v1,
                createdAt: new Date(now),
                updatedAt: new Date(now),
                customFieldsNote: null,
                ...over,
            });
            await insertV3Rows(rawConnection, [
                // GBP is not a currency of the web Channel, so its Store has no base list for it
                row({ variantId: v1.variantId, currencyCode: CurrencyCode.GBP, price: 777 }),
                row({ variantId: v2.variantId, currencyCode: CurrencyCode.GBP, price: 778 }),
                // A newer and an older duplicate of existing rows: the newest row wins
                row({ variantId: v1.variantId, price: 4242, updatedAt: new Date(now + 86_400_000) }),
                row({ variantId: v2.variantId, price: 1, updatedAt: new Date('2000-01-01T00:00:00Z') }),
                // A Channel without a Store
                row({ channelId: missingChannelId, variantId: v1.variantId, price: 5 }),
                row({ channelId: missingChannelId, variantId: v2.variantId, price: 6 }),
                // A row without a Channel, which no price list can hold
                row({ channelId: null as unknown as string, variantId: v2.variantId, price: 7 }),
            ]);
            // An entry which exists before the copy, as a seed or a partial run would write. It must
            // not make the startup check pass while the other prices are not copied.
            const appV2 = v3.rows.find(
                r => r.channelId === appId && r.variantId === v2.variantId,
            ) as V3PriceRow;
            const appList = await rawConnection.getRepository(PriceList).findOneOrFail({
                where: { ownerStoreId: appId, isBase: true, currencyCode: CurrencyCode.USD },
            });
            await rawConnection.getRepository(PriceListEntry).save(
                new PriceListEntry({
                    priceListId: appList.id,
                    productVariantId: appV2.variantId,
                    type: 'FIXED_PRICE' as any,
                    price: appV2.price,
                    percentage: null,
                    minQuantity: 1,
                    customFields: { note: appV2.customFieldsNote },
                }),
            );
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await loaded?.server.destroy();
        });

        function entriesOf(storeId: string | null, currencyCode: CurrencyCode) {
            return rawConnection.getRepository(PriceListEntry).find({
                where: {
                    priceList: storeId
                        ? { ownerStoreId: storeId, isBase: true, currencyCode }
                        : { ownerStoreId: IsNull(), isBase: false, currencyCode },
                },
                relations: { priceList: true },
            });
        }

        it('refuses to start until the prices are copied, unless synchronize is enabled', async () => {
            await withQueryRunner(rawConnection, async qr => {
                await expect(ensureProductVariantPricesMigrated(qr, { synchronize: false })).rejects.toThrow(
                    'have not been copied to PriceLists',
                );
                expect(
                    await ensureProductVariantPricesMigrated(qr, { synchronize: true, log: silentLog }),
                ).toEqual({
                    // Each fixture price but the one already there, and the two GBP prices: the
                    // duplicates collapse into one
                    entries: v3.rows.length + 2 - 1,
                    // The global default lists, and the web Store's GBP base list
                    priceLists: v3.globalLists + 1,
                    skipped: 2,
                    skippedChannelIds: [missingChannelId],
                    withoutVariantOrChannel: 1,
                });
                expect(await ensureProductVariantPricesMigrated(qr, { synchronize: false })).toBeUndefined();
            });
        });

        it('creates a base list for a currency that only the prices use', async () => {
            const gbp = await entriesOf(webId, CurrencyCode.GBP);
            expect(gbp.map(e => [String(e.productVariantId), e.price]).sort()).toEqual(
                [
                    [v1.variantId, 777],
                    [v2.variantId, 778],
                ].sort(),
            );
            expect(gbp[0].priceList).toMatchObject({ isBase: true, code: 'base-gbp', ownerSellerId: null });
        });

        it('copies the newest of duplicate rows', async () => {
            const usd = await entriesOf(webId, CurrencyCode.USD);
            const priceOf = (variantId: string) =>
                usd.find(e => String(e.productVariantId) === variantId)?.price;
            expect(priceOf(v1.variantId)).toBe(4242);
            expect(priceOf(v2.variantId)).toBe(v2.price);
        });

        it('copies only the given Channels with onlyChannelIds', async () => {
            // A price deleted on a v4 server after the upgrade
            const appEntry = (await entriesOf(appId, CurrencyCode.USD)).find(
                e => String(e.productVariantId) === v1.variantId,
            ) as PriceListEntry;
            await rawConnection.getRepository(PriceListEntry).delete(appEntry.id);
            const warnings: string[] = [];
            await withQueryRunner(rawConnection, async qr => {
                expect(
                    await migrateProductVariantPricesToPriceLists(qr, {
                        onlyChannelIds: [webId],
                        log: silentLog,
                    }),
                ).toEqual({
                    entries: 0,
                    priceLists: 0,
                    skipped: 0,
                    skippedChannelIds: [],
                    withoutVariantOrChannel: 1,
                });
                expect(
                    await migrateProductVariantPricesToPriceLists(qr, {
                        onlyChannelIds: [missingChannelId],
                        log: { info: () => undefined, warn: m => warnings.push(m) },
                    }),
                ).toEqual({
                    entries: 0,
                    priceLists: 0,
                    skipped: 2,
                    skippedChannelIds: [missingChannelId],
                    withoutVariantOrChannel: 1,
                });
            });
            // The deleted app price is not restored
            expect(
                (await entriesOf(appId, CurrencyCode.USD)).some(
                    e => String(e.productVariantId) === v1.variantId,
                ),
            ).toBe(false);
            expect(warnings).toEqual([
                expect.stringContaining(`{ onlyChannelIds: ['${missingChannelId}'] }`),
                expect.stringContaining('Ignored 1 row(s)'),
            ]);
        });

        it('refuses to drop the v3 table while it holds prices which were not copied', async () => {
            await withQueryRunner(rawConnection, async qr => {
                await expect(removeLegacyProductVariantPriceTable(qr, { log: silentLog })).rejects.toThrow(
                    '1 row(s) with no variant or no Channel',
                );
                await qr.query(
                    `DELETE FROM product_variant_price WHERE ${rawConnection.driver.escape('channelId')} IS NULL`,
                );
                await expect(removeLegacyProductVariantPriceTable(qr, { log: silentLog })).rejects.toThrow(
                    `2 ProductVariant price(s) of Channel(s) ${missingChannelId} have not been copied`,
                );
                expect(await qr.hasTable('product_variant_price')).toBe(true);
            });
        });

        // A Channel which a v3 server created after the upgrade gets its Store later
        it('copies the prices of a Channel once it has a Store, with onlyChannelIds', async () => {
            await withQueryRunner(rawConnection, async qr => {
                const esc = (name: string) => rawConnection.driver.escape(name);
                const columns = ((await qr.getTable('channel'))?.columns ?? [])
                    .map(c => c.name)
                    .filter(c => !['id', 'code', 'token'].includes(c));
                await qr.query(
                    `INSERT INTO ${esc('channel')} (${['id', 'code', 'token', ...columns].map(esc).join(', ')})
                     SELECT ${missingChannelId}, 'late', 'late-token', ${columns.map(esc).join(', ')}
                     FROM ${esc('channel')} WHERE ${esc('id')} = ${webId}`,
                );
                await migrateChannelsToStores(qr, { log: silentLog });
                expect(
                    await migrateProductVariantPricesToPriceLists(qr, {
                        onlyChannelIds: [missingChannelId],
                        log: silentLog,
                    }),
                ).toEqual({
                    entries: 2,
                    // migrateChannelsToStores wrote the Store's base list
                    priceLists: 0,
                    skipped: 0,
                    skippedChannelIds: [],
                    withoutVariantOrChannel: 0,
                });
            });
            const late = await entriesOf(missingChannelId, CurrencyCode.USD);
            expect(late.map(e => [String(e.productVariantId), e.price]).sort()).toEqual(
                [
                    [v1.variantId, 5],
                    [v2.variantId, 6],
                ].sort(),
            );
        });

        it('lists the prices not applied, without older duplicates, and drops the v3 table', async () => {
            // A custom field value changed on a v4 server
            const webV2 = (await entriesOf(webId, CurrencyCode.USD)).find(
                e => String(e.productVariantId) === v2.variantId,
            ) as PriceListEntry;
            await rawConnection
                .getRepository(PriceListEntry)
                .update(webV2.id, { customFields: { note: 'changed in v4' } });
            await withQueryRunner(rawConnection, async qr => {
                const result = await removeLegacyProductVariantPriceTable(qr, { log: silentLog });
                // The app price deleted on v4 and the web price whose custom field changed, but not
                // the older duplicate of v2 in the web Channel
                expect(result.notApplied).toHaveLength(2);
                expect(result.notApplied).toEqual(
                    expect.arrayContaining([
                        {
                            productVariantId: v1.variantId,
                            channelId: appId,
                            currencyCode: CurrencyCode.USD,
                            price: v3.rows.find(r => r.channelId === appId && r.variantId === v1.variantId)
                                ?.price,
                        },
                        {
                            productVariantId: v2.variantId,
                            channelId: webId,
                            currencyCode: CurrencyCode.USD,
                            price: v2.price,
                        },
                    ]),
                );
                expect(await qr.hasTable('product_variant_price')).toBe(false);
            });
        });
    });
});

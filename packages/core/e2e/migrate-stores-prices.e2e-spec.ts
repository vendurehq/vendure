import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    Channel,
    mergeConfig,
    migrateProductVariantPricesToPriceLists,
    PriceList,
    PriceListEntry,
    removeLegacyProductVariantPriceTable,
    TransactionalConnection,
} from '@vendure/core';
import { DataSource, IsNull, Table } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { LoadedFixture, loadFixture, v3ChannelFixtures } from './fixtures/v3-channels';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import { addItemToOrderDocument, removeAllOrderLinesDocument } from './graphql/shop-definitions';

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

const silentLog = { info: () => undefined, warn: () => undefined };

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
        let v3Rows: number;

        beforeAll(async () => {
            loaded = await loadFixture(fixture, config);
            rawConnection = loaded.server.app.get(TransactionalConnection).rawConnection;
            pricesBefore = await capturePrices();
            v3Rows = await moveEntriesToV3Table();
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
                    const { products } = await shopClient.query(getShopPricesDocument, {}, { currencyCode });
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

        /**
         * Rewinds the prices to v3: a `product_variant_price` row for each price of each Channel,
         * and no PriceList entries or global default lists.
         */
        async function moveEntriesToV3Table(): Promise<number> {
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
                const channels = await rawConnection.getRepository(Channel).find();
                const defaultChannel = channels.find(c => c.code === DEFAULT_CHANNEL_CODE) as Channel;
                const entries = await rawConnection.getRepository(PriceListEntry).find({
                    where: { minQuantity: 1, priceList: { ownerSellerId: IsNull() } },
                    relations: { priceList: true },
                });
                const rows = entries
                    .map(entry => {
                        const list = entry.priceList;
                        const channelId =
                            list.ownerStoreId == null && list.code.startsWith('default-')
                                ? defaultChannel.id
                                : list.isBase
                                  ? list.ownerStoreId
                                  : undefined;
                        return channelId == null
                            ? undefined
                            : {
                                  createdAt: entry.createdAt,
                                  updatedAt: entry.updatedAt,
                                  price: entry.price,
                                  channelId,
                                  currencyCode: list.currencyCode,
                                  variantId: entry.productVariantId,
                                  customFieldsNote: `v3 ${String(entry.productVariantId)}`,
                              };
                    })
                    .filter(row => row != null);
                await rawConnection
                    .createQueryBuilder()
                    .insert()
                    .into('product_variant_price', Object.keys(rows[0]))
                    .values(rows)
                    .execute();
                await rawConnection.getRepository(PriceListEntry).delete({ minQuantity: 1 });
                await rawConnection
                    .getRepository(PriceList)
                    .delete({ ownerStoreId: IsNull(), ownerSellerId: IsNull(), isBase: false });
                return rows.length;
            } finally {
                await queryRunner.release();
            }
        }

        it('copies every v3 price', async () => {
            const queryRunner = rawConnection.createQueryRunner();
            try {
                const result = await migrateProductVariantPricesToPriceLists(queryRunner, { log: silentLog });
                expect(result.entries).toBe(v3Rows);
                expect(result.skipped).toBe(0);
                // The global default lists are created again
                expect(result.priceLists).toBeGreaterThan(0);
            } finally {
                await queryRunner.release();
            }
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
            expect(entries.length).toBe(v3Rows);
            for (const entry of entries) {
                expect((entry.customFields as any).note).toBe(`v3 ${String(entry.productVariantId)}`);
            }
        });

        it('is a no-op when run again', async () => {
            const queryRunner = rawConnection.createQueryRunner();
            try {
                const result = await migrateProductVariantPricesToPriceLists(queryRunner, { log: silentLog });
                expect(result).toEqual({ entries: 0, priceLists: 0, skipped: 0, skippedChannelIds: [] });
            } finally {
                await queryRunner.release();
            }
        });

        it('lists a v3 price changed since as not applied, and drops the v3 table', async () => {
            const [entry] = await rawConnection.getRepository(PriceListEntry).find({ take: 1 });
            await rawConnection.getRepository(PriceListEntry).update(entry.id, { price: 1 });
            const queryRunner = rawConnection.createQueryRunner();
            try {
                const result = await removeLegacyProductVariantPriceTable(queryRunner, { log: silentLog });
                expect(result.notApplied).toEqual([
                    expect.objectContaining({ productVariantId: String(entry.productVariantId) }),
                ]);
                expect(await queryRunner.hasTable('product_variant_price')).toBe(false);
            } finally {
                await queryRunner.release();
            }
        });
    });
});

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

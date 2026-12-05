import {
    migrateOrderLineSellers,
    migrateOrdersToStores,
    prepareOrderLineSellers,
    TransactionalConnection,
} from '@vendure/core';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { LoadedFixture, loadFixture } from './fixtures/v3-channels';
import { multivendor } from './fixtures/v3-channels/multivendor';
import { clearOrderScopes } from './utils/order-stores-migration-suite';

/**
 * Where an export sends each Order: its type, Store and Seller, and the Seller of each line with
 * the price it was charged at, a Seller's line from the Seller's list. The ids are not stable, so it
 * shows codes and names.
 */
async function readOrderDestinations(queryRunner: QueryRunner) {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const orders: Array<{ id: unknown; type: string; store: string | null; seller: string | null }> =
        await queryRunner.query(
            `SELECT o.${esc('id')} AS ${esc('id')}, o.${esc('type')} AS ${esc('type')},
                    s.${esc('code')} AS ${esc('store')}, se.${esc('name')} AS ${esc('seller')}
             FROM ${esc('order')} o
             LEFT JOIN ${esc('store')} s ON s.${esc('id')} = o.${esc('storeId')}
             LEFT JOIN ${esc('seller')} se ON se.${esc('id')} = o.${esc('sellerId')}
             ORDER BY o.${esc('id')}`,
        );
    const lines: Array<{ orderId: unknown; sku: string; seller: string | null; listPrice: unknown }> =
        await queryRunner.query(
            `SELECT l.${esc('orderId')} AS ${esc('orderId')}, v.${esc('sku')} AS ${esc('sku')},
                se.${esc('name')} AS ${esc('seller')}, l.${esc('listPrice')} AS ${esc('listPrice')}
         FROM ${esc('order_line')} l
         INNER JOIN ${esc('product_variant')} v ON v.${esc('id')} = l.${esc('productVariantId')}
         LEFT JOIN ${esc('seller')} se ON se.${esc('id')} = l.${esc('sellerId')}
         ORDER BY l.${esc('id')}`,
        );
    return orders.map(({ id, ...order }) => ({
        ...order,
        lines: lines
            .filter(line => String(line.orderId) === String(id))
            .map(line => `${line.sku}: ${line.seller ?? 'shop'} at ${String(line.listPrice)}`),
    }));
}

/** Adds the v3 `order_line.sellerChannelId` column, of the type of `order_line.sellerId` */
async function addLegacySellerChannelColumn(queryRunner: QueryRunner) {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const sellerIdColumn = (await queryRunner.getTable('order_line'))?.findColumnByName('sellerId');
    if (!sellerIdColumn) {
        throw new Error('order_line.sellerId not found');
    }
    const columnType = sellerIdColumn.length
        ? `${sellerIdColumn.type}(${sellerIdColumn.length})`
        : sellerIdColumn.type;
    await queryRunner.query(
        `ALTER TABLE ${esc('order_line')} ADD ${esc('sellerChannelId')} ${columnType} NULL`,
    );
}

/**
 * Puts the Orders back in the shape v3 left them in: each line records its seller's Channel in
 * `order_line.sellerChannelId`, nothing records a Seller, and no Order has a Store.
 */
async function rewindToV3(queryRunner: QueryRunner) {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    await addLegacySellerChannelColumn(queryRunner);
    const sellerChannels: Array<{ id: unknown; sellerId: unknown }> = await queryRunner.query(
        `SELECT ${esc('id')}, ${esc('sellerId')} FROM ${esc('channel')} WHERE ${esc('code')} <> '__default_channel__'`,
    );
    const lines: Array<{ id: unknown; sellerId: unknown }> = await queryRunner.query(
        `SELECT ${esc('id')}, ${esc('sellerId')} FROM ${esc('order_line')} WHERE ${esc('sellerId')} IS NOT NULL`,
    );
    for (const line of lines) {
        const channel = sellerChannels.find(c => String(c.sellerId) === String(line.sellerId));
        await queryRunner.query(
            `UPDATE ${esc('order_line')} SET ${esc('sellerChannelId')} = ${String(channel?.id)}
             WHERE ${esc('id')} = ${String(line.id)}`,
        );
    }
    await queryRunner.query(`UPDATE ${esc('order_line')} SET ${esc('sellerId')} = NULL`);
    await queryRunner.query(`UPDATE ${esc('order')} SET ${esc('sellerId')} = NULL`);
    await clearOrderScopes(queryRunner);
}

// The phase-6 rehearsal "where an export sends each order", on the multivendor fixture
describe('migrateOrderLineSellers() with the multivendor fixture', () => {
    let loaded: LoadedFixture;
    let queryRunner: QueryRunner;
    let placed: Awaited<ReturnType<typeof readOrderDestinations>>;

    beforeAll(async () => {
        loaded = await loadFixture({ ...multivendor, name: 'multivendor_line_sellers' }, testConfig());
        queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
        placed = await readOrderDestinations(queryRunner);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await queryRunner?.release();
        await loaded?.server.destroy();
    });

    it('places seller Orders in the Store of their aggregate Order, with their Seller', () => {
        expect(placed).toMatchSnapshot();
    });

    it('sends each Order of a v3 database where it was placed, after migrating', async () => {
        await rewindToV3(queryRunner);

        // The lines of the aggregate Orders and their copies on the seller Orders
        expect(await prepareOrderLineSellers(queryRunner)).toBe(6);
        // The generated statements drop the v3 column
        const esc = (name: string) => queryRunner.connection.driver.escape(name);
        await queryRunner.query(`ALTER TABLE ${esc('order_line')} DROP COLUMN ${esc('sellerChannelId')}`);
        const sellers = await migrateOrderLineSellers(queryRunner);
        const stores = await migrateOrdersToStores(queryRunner);

        expect(sellers).toEqual({ lines: 6, sellerOrders: 3, sellerOrdersWithoutSeller: [] });
        expect(stores).toEqual({ migrated: placed.length, withoutMarket: [], sellerOrders: 3 });
        expect(await queryRunner.hasTable('v4_order_line_seller')).toBe(false);
        expect(await readOrderDestinations(queryRunner)).toEqual(placed);
    });

    it('does nothing once it has run', async () => {
        expect(await migrateOrderLineSellers(queryRunner)).toEqual({
            lines: 0,
            sellerOrders: 0,
            sellerOrdersWithoutSeller: [],
        });
        expect(await readOrderDestinations(queryRunner)).toEqual(placed);
    });

    it("gives no Seller to a line of the default Channel, which was the shop's own", async () => {
        const esc = (name: string) => queryRunner.connection.driver.escape(name);
        const [line]: Array<{ id: unknown }> = await queryRunner.query(
            `SELECT ${esc('id')} FROM ${esc('order_line')} ORDER BY ${esc('id')} LIMIT 1`,
        );
        const [defaultChannel]: Array<{ id: unknown; sellerId: unknown }> = await queryRunner.query(
            `SELECT ${esc('id')}, ${esc('sellerId')} FROM ${esc('channel')} WHERE ${esc('code')} = '__default_channel__'`,
        );
        const [seller]: Array<{ id: unknown }> = await queryRunner.query(
            `SELECT ${esc('id')} FROM ${esc('seller')} ORDER BY ${esc('id')} LIMIT 1`,
        );
        const setDefaultChannelSeller = (sellerId: unknown) =>
            queryRunner.query(
                `UPDATE ${esc('channel')} SET ${esc('sellerId')} = ${sellerId == null ? 'NULL' : String(sellerId)}
                 WHERE ${esc('id')} = ${String(defaultChannel.id)}`,
            );
        await addLegacySellerChannelColumn(queryRunner);
        await queryRunner.query(
            `UPDATE ${esc('order_line')} SET ${esc('sellerId')} = NULL, ${esc('sellerChannelId')} = ${String(defaultChannel.id)}
             WHERE ${esc('id')} = ${String(line.id)}`,
        );

        // The default Channel has a Seller, which its lines must not get
        await setDefaultChannelSeller(seller.id);
        try {
            expect(await prepareOrderLineSellers(queryRunner)).toBe(0);
        } finally {
            await setDefaultChannelSeller(defaultChannel.sellerId);
        }
        await queryRunner.query(`ALTER TABLE ${esc('order_line')} DROP COLUMN ${esc('sellerChannelId')}`);
        expect(await migrateOrderLineSellers(queryRunner)).toEqual({
            lines: 0,
            sellerOrders: 0,
            sellerOrdersWithoutSeller: [],
        });
        const [migrated]: Array<{ sellerId: unknown }> = await queryRunner.query(
            `SELECT ${esc('sellerId')} FROM ${esc('order_line')} WHERE ${esc('id')} = ${String(line.id)}`,
        );
        expect(migrated.sellerId).toBeNull();
    });

    it('refuses when the Sellers were not prepared before the v3 column was dropped', async () => {
        const esc = (name: string) => queryRunner.connection.driver.escape(name);
        await queryRunner.query(
            `UPDATE ${esc('order')} SET ${esc('sellerId')} = NULL WHERE ${esc('type')} = 'Seller'`,
        );

        await expect(migrateOrderLineSellers(queryRunner)).rejects.toThrow(
            'prepareOrderLineSellers() must run before the generated statements',
        );
    });
});

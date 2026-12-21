import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { TransactionalConnection } from '@vendure/core';
import {
    migrateOrderLineSellers,
    migrateOrdersToStores,
    prepareOrderLineSellers,
} from '@vendure/core/upgrade';
import { probeOrderDestinations, stableJson } from '@vendure/testing';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { LoadedFixture, loadFixture } from './fixtures/v3-channels';
import { multivendor } from './fixtures/v3-channels/multivendor';
import { fixturePlan } from './migration-rehearsal/rehearsal-suite';
import { addLegacySellerChannelColumn, rewindOrderLineSellersToV3 } from './utils/order-line-sellers-v3';

/**
 * Where an export sends each Order, with the Seller and price of each line: the
 * `orderDestinations` probe of the migration rehearsal, over the orders of every token.
 */
async function readOrderDestinations(loaded: LoadedFixture) {
    const byToken = await probeOrderDestinations(loaded.adminClient, fixturePlan(multivendor, loaded));
    return Object.assign({}, ...Object.values(byToken)) as (typeof byToken)[string];
}

// The phase-6 rehearsal "where an export sends each order", on the multivendor fixture
describe('migrateOrderLineSellers() with the multivendor fixture', () => {
    let loaded: LoadedFixture;
    let queryRunner: QueryRunner;
    let placed: Awaited<ReturnType<typeof readOrderDestinations>>;

    beforeAll(async () => {
        loaded = await loadFixture({ ...multivendor, name: 'multivendor_line_sellers' }, testConfig());
        queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
        placed = await readOrderDestinations(loaded);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await queryRunner?.release();
        await loaded?.server.destroy();
    });

    it('places seller Orders in the Store of their aggregate Order, with their Seller', () => {
        // Order codes are random, so the snapshot names an aggregate Order by its Store
        const destinations = Object.values(placed).map(({ aggregateOrder, ...destination }) => ({
            ...destination,
            aggregateOrder: aggregateOrder ? `an order of ${String(destination.aggregateStore)}` : null,
        }));
        expect(destinations.sort((a, b) => stableJson(a).localeCompare(stableJson(b)))).toMatchSnapshot();
    });

    it('sends each Order of a v3 database where it was placed, after migrating', async () => {
        await rewindOrderLineSellersToV3(queryRunner);

        // The lines of the aggregate Orders and their copies on the seller Orders
        expect(await prepareOrderLineSellers(queryRunner)).toBe(6);
        // The generated statements drop the v3 column
        const esc = (name: string) => queryRunner.connection.driver.escape(name);
        await queryRunner.query(`ALTER TABLE ${esc('order_line')} DROP COLUMN ${esc('sellerChannelId')}`);
        const sellers = await migrateOrderLineSellers(queryRunner);
        const stores = await migrateOrdersToStores(queryRunner);

        expect(sellers).toEqual({ lines: 6, sellerOrders: 3, sellerOrdersWithoutSeller: [] });
        expect(stores).toEqual({
            migrated: Object.keys(placed).length,
            withoutMarket: [],
            sellerOrders: 3,
            withoutStore: 0,
        });
        expect(await queryRunner.hasTable('v4_order_line_seller')).toBe(false);
        expect(await readOrderDestinations(loaded)).toEqual(placed);
    });

    it('does nothing once it has run', async () => {
        expect(await migrateOrderLineSellers(queryRunner)).toEqual({
            lines: 0,
            sellerOrders: 0,
            sellerOrdersWithoutSeller: [],
        });
        expect(await readOrderDestinations(loaded)).toEqual(placed);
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

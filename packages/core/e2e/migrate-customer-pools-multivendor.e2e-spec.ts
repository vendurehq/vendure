/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { Customer, Order, Store } from '@vendure/core';
import { V3Channel } from '@vendure/core/upgrade';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DEFAULT, LoadedFixture, loadFixture } from './fixtures/v3-channels';
import { CustomerPoolsMigrationRunner, signInMatrix } from './fixtures/v3-channels/customer-pools-migration';
import { multivendor } from './fixtures/v3-channels/multivendor';

/**
 * The customer pools migration of a v3 marketplace, built with the multivendor example plugin. A
 * test server cannot change its plugins within one spec file, so this fixture has a file of its
 * own.
 */
describe('migrateCustomersToPools on a marketplace', () => {
    const config = testConfig();
    const emailAddresses = (multivendor.customers ?? []).map(c => c.emailAddress);
    let loaded: LoadedFixture;
    let runner: CustomerPoolsMigrationRunner;

    async function load(name: string) {
        loaded = await loadFixture(multivendor, config);
        runner = new CustomerPoolsMigrationRunner(
            loaded,
            path.join(__dirname, '__data__', `migrate-customer-pools-${name}-${process.env.DB ?? 'sqljs'}`),
        );
    }

    async function destroy() {
        await loaded?.server.destroy();
        await runner?.cleanUp();
    }

    // The default case and the "who can sign in where" rehearsal
    describe('one customer base', () => {
        beforeAll(() => load('mv_default'), TEST_SETUP_TIMEOUT_MS);
        afterAll(destroy);

        it('changes no Customer, and everyone signs in where they did before', async () => {
            const before = await signInMatrix(loaded, emailAddresses);
            const customersBefore = await runner.ds.getRepository(Customer).find({ withDeleted: true });
            await runner.toV3Shape();
            await runner.runSchemaMigration();
            const result = await runner.migrateCustomersToPools();
            expect(result.split).toBe(0);
            expect(result.customersByPool).toEqual({ default: customersBefore.length });
            const poolOf = (c: Customer) => `${c.id} ${c.emailAddress} ${c.poolId}`;
            expect((await runner.ds.getRepository(Customer).find({ withDeleted: true })).map(poolOf)).toEqual(
                customersBefore.map(poolOf),
            );
            expect(await signInMatrix(loaded, emailAddresses)).toEqual(before);
        });
    });

    // One customer base per Seller: the marketplace and each Seller's own storefront
    describe('split by Seller', () => {
        const poolForChannel = (channel: V3Channel) => `seller-${String(channel.seller?.name)}`;
        beforeAll(() => load('mv_seller'), TEST_SETUP_TIMEOUT_MS);
        afterAll(destroy);

        it('moves each Store to the pool of its Seller, and splits the shared Customer', async () => {
            await runner.toV3Shape();
            await runner.runSchemaMigration();
            const result = await runner.migrateCustomersToPools({ poolForChannel });
            const stores = await runner.ds.getRepository(Store).find({ relations: { pool: true } });
            const storePool = (code: string) =>
                stores.find(store => String(store.id) === loaded.channels[code].id.replace(/^T_/, ''))!.pool
                    .code;
            const alicePool = storePool('alices-wares');
            expect(new Set([storePool(DEFAULT), storePool('bobs-parts'), alicePool]).size).toBe(3);
            expect(Object.keys(result.storesByPool).sort()).toEqual(
                [storePool(DEFAULT), storePool('bobs-parts'), alicePool].sort(),
            );
            // Ann placed an Order on the marketplace and one on Alice's storefront
            expect(result.split).toBe(1);
            const ann = await runner.ds.getRepository(Customer).find({
                where: { emailAddress: 'ann@example.com' },
                relations: { pool: true },
                order: { id: 'ASC' },
            });
            expect(ann.map(c => c.pool!.code)).toEqual([storePool(DEFAULT), alicePool]);
        });

        it('a Seller Order stays with the Customer of its aggregate Order', async () => {
            const orders = await runner.ds.getRepository(Order).find({ relations: { aggregateOrder: true } });
            const sellerOrders = orders.filter(order => order.aggregateOrder);
            expect(sellerOrders.length).toBeGreaterThan(0);
            for (const order of sellerOrders) {
                expect(order.customerId).toBe(order.aggregateOrder!.customerId);
            }
        });

        it("Ann signs in on the marketplace and on Alice's storefront, as a Customer of each", async () => {
            const matrix = await signInMatrix(loaded, emailAddresses);
            const onMarketplace = matrix[`${DEFAULT} ann@example.com`].activeCustomer;
            const onAlice = matrix['alices-wares ann@example.com'].activeCustomer;
            expect(onMarketplace?.emailAddress).toBe('ann@example.com');
            expect(onAlice?.emailAddress).toBe('ann@example.com');
            expect(onMarketplace!.id).not.toBe(onAlice!.id);
        });
    });
});

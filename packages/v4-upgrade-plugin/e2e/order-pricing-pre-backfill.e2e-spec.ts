/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { LanguageCode } from '@vendure/common/lib/generated-types';
import { mergeConfig, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import fs from 'node:fs';
import path from 'node:path';
import { DataSource, In, IsNull, Not, QueryRunner } from 'typeorm';
import type { SqljsDriver } from 'typeorm/driver/sqljs/SqljsDriver';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { testSuccessfulPaymentMethod } from '../../core/e2e/fixtures/test-payment-methods';
import {
    adminTransitionToStateDocument,
    cancelOrderDocument,
    createPromotionDocument,
    getOrderDocument,
    modifyOrderDocument,
} from '../../core/e2e/graphql/shared-definitions';
import {
    addItemToOrderDocument,
    applyCouponCodeDocument,
    setCustomerDocument,
} from '../../core/e2e/graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from '../../core/e2e/utils/test-order-utils';
import {
    OrderPricingPreBackfillOptions,
    preBackfillOrderPricingSnapshot,
    V4_UPGRADE_LAYOUT_1,
    V4StagedSurcharge,
    V4UpgradePlugin,
    V4UpgradeState,
} from '../index';
import { V3_BACKFILL_SURCHARGE_SKUS } from '../src/backfill/v4/v4_0_order_pricing_backfill_order';

// OSS-1836: the pre-backfill fills the staging columns on a running 3.9 database, changes no value
// that 3.9 reads, and leaves the same values as a single run after any number of runs.
const ENTITIES = ['Order', 'OrderLine', 'ShippingLine', 'Surcharge', 'OrderLineReference'] as const;

describe('preBackfillOrderPricingSnapshot()', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            plugins: [V4UpgradePlugin],
        }),
    );
    let dataSource: DataSource;
    const ids = {
        plain: '',
        coupon: '',
        cancelled: '',
        modified: '',
        difference: '',
        cart: '',
        preV39Cancellation: '',
        imported: '',
    };

    async function placeOrder(
        email: string,
        items: Array<[string, number]>,
        { pay = true, couponCode }: { pay?: boolean; couponCode?: string } = {},
    ) {
        await shopClient.asAnonymousUser();
        for (const [productVariantId, quantity] of items) {
            await shopClient.query(addItemToOrderDocument, { productVariantId, quantity });
        }
        if (couponCode) {
            await shopClient.query(applyCouponCodeDocument, { couponCode });
        }
        await shopClient.query(setCustomerDocument, {
            input: { emailAddress: email, firstName: 'Pre', lastName: 'Backfill' },
        });
        const id = (await proceedToArrangingPayment(shopClient)) as string;
        if (pay) {
            await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        }
        return id;
    }

    async function cancelOne(orderId: string) {
        const { order } = await adminClient.query(getOrderDocument, { id: orderId });
        const line = order!.lines.find(l => l.quantity > 1)!;
        await adminClient.query(cancelOrderDocument, {
            input: { orderId, lines: [{ orderLineId: line.id, quantity: 1 }] },
        });
    }

    async function addSurcharge(orderId: string, price: number) {
        const { order } = await adminClient.query(getOrderDocument, { id: orderId });
        await adminClient.query(adminTransitionToStateDocument, { id: orderId, state: 'Modifying' });
        await adminClient.query(modifyOrderDocument, {
            input: {
                dryRun: false,
                orderId,
                surcharges: [{ price, priceIncludesTax: true, description: 'Goodwill' }],
                refund: { paymentId: order!.payments![0].id, reason: 'goodwill' },
            },
        });
        await adminClient.query(adminTransitionToStateDocument, { id: orderId, state: 'PaymentSettled' });
    }

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, '../../core/e2e/fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        dataSource = server.app.get(TransactionalConnection).rawConnection;

        await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                couponCode: 'PRE_BACKFILL',
                conditions: [],
                actions: [
                    { code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '10' }] },
                ],
                translations: [{ languageCode: LanguageCode.en, name: '10% off' }],
            },
        });
        ids.coupon = await placeOrder(
            'coupon@test.com',
            [
                ['T_9', 2],
                ['T_10', 1],
            ],
            { couponCode: 'PRE_BACKFILL' },
        );
        ids.plain = await placeOrder('plain@test.com', [
            ['T_1', 1],
            ['T_3', 2],
        ]);
        ids.cancelled = await placeOrder('cancelled@test.com', [['T_2', 3]]);
        await cancelOne(ids.cancelled);
        ids.modified = await placeOrder('modified@test.com', [['T_4', 1]]);
        await addSurcharge(ids.modified, -100);
        // Stored totals one unit above the sum of the parts: the v4 migration adds a
        // "v3 migration rounding" surcharge, which the pre-backfill stages.
        ids.difference = await placeOrder('difference@test.com', [['T_5', 1]]);
        await rawOrderUpdate(ids.difference, { subTotal: () => 'subTotal + 1' });
        ids.cart = await placeOrder('cart@test.com', [['T_6', 1]], { pay: false });
        // Units cancelled before v3.9 have no CancellationLine row; the v4 migration creates it.
        ids.preV39Cancellation = await placeOrder('pre-v39@test.com', [['T_7', 2]]);
        await cancelOne(ids.preV39Cancellation);
        await deleteCancellationRows(ids.preV39Cancellation);
        // An imported order without a shipping line; the v4 migration creates one with no method.
        ids.imported = await placeOrder('imported@test.com', [['T_8', 1]]);
        await dataSource
            .getRepository('OrderLine')
            .update({ order: { id: db(ids.imported) } }, { shippingLine: null as any });
        await dataSource.getRepository('ShippingLine').delete({ order: { id: db(ids.imported) } });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

    async function rawOrderUpdate(id: string, set: Record<string, () => string>) {
        await dataSource
            .createQueryBuilder()
            .update('Order')
            .set(set)
            .where('id = :id', { id: db(id) })
            .execute();
    }

    async function deleteCancellationRows(orderId: string) {
        const lines = await dataSource.getRepository('OrderLine').findBy({ order: { id: db(orderId) } });
        await dataSource
            .getRepository('CancellationLine')
            .delete({ orderLineId: In(lines.map(line => (line as { id: string }).id)) });
    }

    /** The database ID of an ID the API returned (the e2e ID strategy prefixes `T_`). */
    const db = (id: string) => id.replace(/^T_/, '');

    const options: OrderPricingPreBackfillOptions = {
        isImportedOrder: order => String(order.id) === db(ids.imported),
    };

    async function preBackfill(extra: OrderPricingPreBackfillOptions = {}) {
        const queryRunner = dataSource.createQueryRunner();
        try {
            return await preBackfillOrderPricingSnapshot(queryRunner, { ...options, ...extra });
        } finally {
            await queryRunner.release();
        }
    }

    const stagingProperties = (entity: string) =>
        new Set(V4_UPGRADE_LAYOUT_1.columns.filter(c => c.entity === entity).map(c => c.propertyName));

    /** Every row of the tables that 3.x reads, split into the 3.x columns and the staging columns. */
    async function dump() {
        const v3: Record<string, unknown[]> = {};
        const staging: Record<string, unknown[]> = {};
        for (const entity of ENTITIES) {
            const metadata = dataSource.getMetadata(entity);
            const staged = stagingProperties(entity);
            const rows = await dataSource.getRepository(entity).find({ order: { id: 'ASC' } });
            v3[entity] = rows.map(row =>
                Object.fromEntries(
                    metadata.columns
                        .filter(c => !staged.has(c.propertyName))
                        .map(c => [c.propertyPath, c.getEntityValue(row)]),
                ),
            );
            staging[entity] = rows.map(row => ({
                id: (row as any).id,
                ...Object.fromEntries(
                    metadata.columns
                        .filter(c => staged.has(c.propertyName))
                        .map(c => [c.propertyName, c.getEntityValue(row)]),
                ),
            }));
        }
        const surcharges = await dataSource.getRepository(V4StagedSurcharge).find({
            relations: { order: true },
            order: { id: 'ASC' },
        });
        staging.V4StagedSurcharge = surcharges.map(({ id, createdAt, updatedAt, order, ...rest }) => ({
            ...rest,
            orderId: order.id,
        }));
        return { v3, staging };
    }

    async function apiOrders() {
        const orders = [];
        for (const id of Object.values(ids)) {
            orders.push((await adminClient.query(getOrderDocument, { id })).order);
        }
        return orders;
    }

    async function v4Total(id: string) {
        const order = await dataSource.getRepository('Order').findOneByOrFail({ id: db(id) });
        return (order as any).v4Total as number | null;
    }

    /** Clears every staging value, as before the first run. */
    async function reset() {
        for (const entity of ENTITIES) {
            const set = Object.fromEntries([...stagingProperties(entity)].map(p => [p, null]));
            await dataSource.createQueryBuilder().update(entity).set(set).where('1 = 1').execute();
        }
        await dataSource.getRepository(V4StagedSurcharge).clear();
        await dataSource.getRepository(V4UpgradeState).clear();
    }

    let before: Awaited<ReturnType<typeof dump>>;
    let beforeApi: unknown[];
    let first: Awaited<ReturnType<typeof preBackfill>>;

    it('changes no value that 3.x reads', async () => {
        before = await dump();
        beforeApi = await apiOrders();

        first = await preBackfill();

        const after = await dump();
        expect(after.v3).toEqual(before.v3);
        expect(await apiOrders()).toEqual(beforeApi);
    });

    it('fills the staging columns of every order it can', async () => {
        for (const key of ['coupon', 'plain', 'cancelled', 'modified', 'difference', 'cart'] as const) {
            expect(await v4Total(ids[key])).not.toBeNull();
        }
        expect(first.orders).toBe(6);
        expect(first.cancellationLinesConverted).toBe(1);
    });

    it('leaves the orders that need a row 3.x reads for the v4 migration', async () => {
        expect(await v4Total(ids.preV39Cancellation)).toBeNull();
        expect(await v4Total(ids.imported)).toBeNull();
        expect(first.ordersLeftForV4).toBe(2);
        expect(first.ordersLeftForV4ByReason).toEqual({ newCancellationLines: 1, importedShippingLine: 1 });
    });

    it('stages the migration surcharges with the SKUs the v4 migration deletes by', async () => {
        const staged = await dataSource.getRepository(V4StagedSurcharge).find({ relations: { order: true } });
        expect(staged.map(s => String(s.order.id))).toEqual([db(ids.difference)]);
        expect(V3_BACKFILL_SURCHARGE_SKUS).toContain(staged[0].sku);
        expect(first.differenceSurcharges.rounding).toBe(1);
    });

    it('records the high-water mark the v4 migration reads', async () => {
        const state = await dataSource.getRepository(V4UpgradeState).findOneByOrFail({
            key: 'orderPricingBackfill',
        });
        const mark = new Date((state.value as { highWaterMark: string }).highWaterMark);
        expect(mark.getTime()).toBeLessThan(Date.now() - 9 * 60 * 1000);
    });

    it('fills exactly the orders changed since the last run again, as one run would', async () => {
        // A run whose mark lies after every write so far: a second later, with no margin.
        await sleep(1100);
        await preBackfill({ highWaterMarkMarginMs: 0 });
        // An unchanged order gets a marker in a staging column, without moving updatedAt, so a
        // second fill of it would show.
        const orders = dataSource.getRepository('Order');
        const plain = (await orders.findOneByOrFail({ id: db(ids.plain) })) as Record<string, any>;
        const setPricingMeta = (value: unknown) =>
            dataSource
                .createQueryBuilder()
                .update('Order')
                .set({ v4PricingMeta: value, updatedAt: plain.updatedAt })
                .where('id = :id', { id: db(ids.plain) })
                .execute();
        await setPricingMeta({ marker: true });
        await sleep(1100);

        // Changes on 3.x after that run: a modification, a cancellation, and the stored totals
        // moving again.
        await addSurcharge(ids.modified, -50);
        await cancelOne(ids.coupon);
        await rawOrderUpdate(ids.difference, { subTotal: () => 'subTotal + 1' });

        const second = await preBackfill({ highWaterMarkMarginMs: 0 });
        expect(second.ordersChangedSinceMark).toBe(3);
        expect(second.orders).toBe(3);
        expect(((await orders.findOneByOrFail({ id: db(ids.plain) })) as any).v4PricingMeta).toEqual({
            marker: true,
        });
        await setPricingMeta(plain.v4PricingMeta);
        const rerun = await dump();
        // The difference order is filled again: one staged surcharge, not two.
        expect(rerun.staging.V4StagedSurcharge.length).toBe(1);

        await reset();
        await preBackfill();
        const single = await dump();
        expect(rerun.staging).toEqual(single.staging);
    });

    it('continues after an interrupted run, with the same values', async () => {
        const single = await dump();
        await reset();
        let chunks = 0;
        await expect(
            preBackfill({
                chunkSize: 1,
                log: () => {
                    if (++chunks === 2) {
                        throw new Error('interrupted');
                    }
                },
            }),
        ).rejects.toThrow('interrupted');
        await preBackfill();
        expect((await dump()).staging).toEqual(single.staging);
    });

    it('fills again an order that changed after a stopped first run filled it', async () => {
        const single = await dump();
        await reset();
        let chunks = 0;
        await expect(
            preBackfill({
                chunkSize: 1,
                log: () => {
                    if (++chunks === 2) {
                        throw new Error('interrupted');
                    }
                },
            }),
        ).rejects.toThrow('interrupted');
        const orders = dataSource.getRepository('Order');
        const [filled] = await orders.find({ where: { v4Total: Not(IsNull()) }, order: { id: 'ASC' } });
        expect(filled).toBeDefined();
        const markerThatMovesUpdatedAt = { v4PricingMeta: { marker: true } };
        await orders.update({ id: (filled as { id: string }).id }, markerThatMovesUpdatedAt);

        await preBackfill();
        expect((await dump()).staging).toEqual(single.staging);
    });

    it('runs once at a time: a second run fails at the start while one is running', async () => {
        const single = await dump();
        if ((process.env.DB ?? 'sqljs') === 'sqljs') {
            // One connection and no row locks: two runs started together are the only overlap.
            const results = await Promise.allSettled([preBackfill(), preBackfill()]);
            const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
            expect(failed.length).toBe(1);
            expect(String(failed[0].reason)).toContain('Another order pricing pre-backfill is running');
        } else {
            // A shopper's open transaction holds an order's row lock, so the first run waits in its
            // chunk while it holds the lease. Without this, it can finish before the second starts.
            const blocker = dataSource.createQueryRunner();
            await blocker.startTransaction();
            try {
                await blocker.manager
                    .getRepository('Order')
                    .update({ id: db(ids.plain) }, { v4PricingMeta: { blocked: true } });
                const running = preBackfill();
                running.catch(() => undefined);
                const state = dataSource.getRepository(V4UpgradeState);
                for (let i = 0; i < 100; i++) {
                    const lease = await state.findOneBy({ key: 'orderPricingPreBackfillRun' });
                    if (lease?.value != null) {
                        break;
                    }
                    await sleep(50);
                }
                await expect(preBackfill()).rejects.toThrow('Another order pricing pre-backfill is running');
                await blocker.rollbackTransaction();
                await running;
            } finally {
                if (blocker.isTransactionActive) {
                    await blocker.rollbackTransaction();
                }
                await blocker.release();
            }
        }
        expect((await dump()).staging).toEqual(single.staging);
        // The run that finished released its lease.
        await expect(preBackfill()).resolves.toBeDefined();
    });

    it('takes over the lease of a run that stopped without releasing it', async () => {
        const state = dataSource.getRepository(V4UpgradeState);
        const lease = (renewedAt: Date) => ({
            key: 'orderPricingPreBackfillRun',
            value: { run: 'stopped', renewedAt: renewedAt.toISOString() },
        });
        await state.save(lease(new Date()));
        // A refused run releases every connection it took.
        const createQueryRunner = vi.spyOn(dataSource, 'createQueryRunner');
        try {
            await expect(preBackfill()).rejects.toThrow('Another order pricing pre-backfill is running');
            // SQLite shares one query runner, whose release() doesn't set isReleased.
            if ((process.env.DB ?? 'sqljs') !== 'sqljs') {
                const runners = createQueryRunner.mock.results.map(r => r.value as QueryRunner);
                expect(runners.length).toBeGreaterThan(0);
                expect(runners.map(r => r.isReleased)).not.toContain(false);
            }
        } finally {
            createQueryRunner.mockRestore();
        }
        await state.save(lease(new Date(Date.now() - 11 * 60 * 1000)));
        await expect(preBackfill()).resolves.toBeDefined();
        expect((await state.findOneByOrFail({ key: 'orderPricingPreBackfillRun' })).value).toBeNull();
    });

    // The fixture for the v4 migration's test: a pre-backfilled 3.9 database with orders that
    // changed after the run. The v4 migration must give it the values of a full v4 backfill.
    // V4_PRE_BACKFILL_FIXTURE=/path/to/fixture.sqlite writes it (sqljs only), with a .json beside it.
    it.runIf(!!process.env.V4_PRE_BACKFILL_FIXTURE && (process.env.DB ?? 'sqljs') === 'sqljs')(
        'writes the fixture of a pre-backfilled database for the v4 migration',
        async () => {
            const file = process.env.V4_PRE_BACKFILL_FIXTURE!;
            // reset() writes updatedAt; a second later, only the changes below are after the mark.
            await reset();
            await sleep(1100);
            const run = await preBackfill({ highWaterMarkMarginMs: 0 });
            await sleep(1100);
            await addSurcharge(ids.modified, -25);
            await rawOrderUpdate(ids.difference, { subTotal: () => 'subTotal + 1' });

            fs.writeFileSync(file, (dataSource.driver as SqljsDriver).export());
            fs.writeFileSync(
                file.replace(/\.sqlite$/, '') + '.json',
                JSON.stringify(
                    {
                        layout: V4_UPGRADE_LAYOUT_1.version,
                        orders: Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, db(id)])),
                        changedSinceMark: [db(ids.modified), db(ids.difference)],
                        leftForV4: [db(ids.preV39Cancellation), db(ids.imported)],
                        isImportedOrder: [db(ids.imported)],
                        preBackfill: { orders: run.orders, ordersLeftForV4: run.ordersLeftForV4 },
                    },
                    null,
                    2,
                ),
            );
            expect(fs.existsSync(file)).toBe(true);
        },
    );
});

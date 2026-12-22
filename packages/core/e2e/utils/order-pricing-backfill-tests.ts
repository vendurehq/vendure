/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS } from '@tools/e2e/test-config';
import { ID } from '@vendure/common/lib/shared-types';
import {
    EntityMetadataModifier,
    HistoryEntry,
    mergeConfig,
    Order,
    OrderLine,
    OrderModification,
    Payment,
    ProductVariant,
    ShippingLine,
    TransactionalConnection,
    VendureConfig,
} from '@vendure/core';
import { findV38RescaledLines } from '@vendure/core/dist/migration-utils/v4_0_order_pricing_backfill';
import { BackfillTables } from '@vendure/core/dist/migration-utils/v4_0_order_pricing_backfill_tables';
import {
    backfillOrderPricingSnapshot,
    OrderPricingBackfillOptions,
    previewOrderPricingBackfill,
    previewOrderPricingUpgrade,
} from '@vendure/core/upgrade';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { In, IsNull, Not } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CancellationLine } from '../../src/entity/order-line-reference/cancellation-line.entity';
import { testSuccessfulPaymentMethod } from '../fixtures/test-payment-methods';
import {
    adminTransitionToStateDocument,
    cancelOrderDocument,
    modifyOrderDocument,
} from '../graphql/shared-definitions';
import { addItemToOrderDocument } from '../graphql/shop-definitions';

import { addPaymentToOrder, proceedToArrangingPayment } from './test-order-utils';
import { withQueryRunner } from './with-query-runner';

/**
 * The v4 migration adds the snapshot columns nullable, runs the backfill, then sets NOT NULL. In
 * this test the order totals stay nullable, so an order can look like one the backfill hasn't
 * reached.
 */
const nullableOrderTotals: EntityMetadataModifier = metadata => {
    for (const column of metadata.columns) {
        if (column.target === Order && ['total', 'totalWithTax'].includes(column.propertyName)) {
            column.options.nullable = true;
        }
    }
};

/** The backfill uses 1 worker on SQLite, so the tests of parallel workers skip it. */
const isSqlite = !process.env.DB || ['sqljs', 'sqlite'].includes(process.env.DB);
const isMysqlFamily = ['mysql', 'mariadb'].includes(process.env.DB ?? '');

// OSS-1833: the database side of the v4 order pricing backfill. The per-order arithmetic is
// covered by v4_0_order_pricing_backfill_order.spec.ts.
/**
 * The tests of the backfill, with the IDs of `config`. With UUIDs, only `createdAt` orders the
 * records (see `LastModification` in the backfill).
 *
 * @param config `testConfig()`, called from the spec file, which picks its port and database.
 */
export function orderPricingBackfillTests(config: Required<VendureConfig>, ids: { uuids: boolean }) {
    describe(`Order pricing backfill${ids.uuids ? ' with UuidIdStrategy' : ''}`, () => {
        const { server, shopClient, adminClient } = createTestEnvironment(
            mergeConfig(config, {
                paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
                customFields: { Order: [{ name: 'isLegacyOrder', type: 'boolean', defaultValue: false }] },
                entityOptions: { metadataModifiers: [nullableOrderTotals] },
            }),
        );
        let connection: TransactionalConnection;
        /** The first variant of the fixture (`T_1` with integer IDs). */
        let variantId: string;
        // With UUIDs only times order the records, and SQLite stores them to the second: the
        // cancellations of these tests, made within a second of the modification, are ambiguous.
        const secondsOnly = ids.uuids && isSqlite;
        /** Newest first: by ID, or with UUIDs by time. */
        const newestFirst = ids.uuids ? ({ createdAt: 'DESC' } as const) : ({ id: 'DESC' } as const);
        /** An ID as the API takes it. */
        const gqlId = (id: unknown): string => (ids.uuids ? String(id) : `T_${String(id)}`);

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
                productsCsvPath: path.join(__dirname, '../fixtures/e2e-products-full.csv'),
                // Named after the spec file, not this one, so each spec has its own database.
                databaseName: path.join(
                    __dirname,
                    '..',
                    `order-pricing-backfill${ids.uuids ? '-uuid' : ''}.e2e-spec.ts`,
                ),
                customerCount: 1,
            });
            connection = server.app.get(TransactionalConnection);
            variantId = gqlId((await repo(ProductVariant).findOneByOrFail({ sku: 'L2201308' })).id);
            await adminClient.asSuperAdmin();
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await server.destroy();
        });

        // A class with a protected constructor, such as HistoryEntry, is not `new (...args) => T`
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        const repo = <T extends object>(entity: Function & { prototype: T }) =>
            connection.rawConnection.getRepository<T>(entity);
        // CancellationLine is not exported from @vendure/core.
        const cancellationRepo = () =>
            connection.rawConnection.getRepository<CancellationLine>('CancellationLine');

        async function placeOrder(quantity = 2) {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemToOrderDocument, { productVariantId: variantId, quantity });
            await proceedToArrangingPayment(shopClient);
            const order: any = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            expect(order.state).toBe('PaymentSettled');
            return loadOrder(ids.uuids ? order.id : order.id.replace('T_', ''));
        }

        function loadOrder(id: string | number) {
            return repo(Order).findOneOrFail({
                where: { id },
                relations: { lines: true, shippingLines: true, surcharges: true },
            });
        }

        function cancellationRows(orderLineId: string | number) {
            return cancellationRepo().find({
                where: { orderLineId },
                order: { createdAt: 'ASC', id: 'ASC' },
            });
        }

        /** Makes the order look like a v3 order the backfill hasn't reached: no stored `total`. */
        async function clearSnapshot(id: string | number, changes: Record<string, unknown> = {}) {
            await repo(Order).update(id, { total: null as any, totalWithTax: null as any, ...changes });
        }

        function backfill(options: OrderPricingBackfillOptions = {}) {
            return withQueryRunner(connection.rawConnection, qr =>
                backfillOrderPricingSnapshot(qr, { v38RescaleRan: true, ...options }),
            );
        }

        /** Removes the shipping line, as an import from another platform left the order. */
        async function removeShippingLines(order: Order) {
            await repo(OrderLine).update(
                order.lines.map(l => l.id as number),
                { shippingLine: null as any },
            );
            await repo(ShippingLine).delete(order.shippingLines.map(line => line.id as number));
        }

        it('writes the snapshot of a v3 order with its stored totals', async () => {
            const placed = await placeOrder();
            await clearSnapshot(placed.id);

            const result = await backfill();

            expect([result.orders, result.importedOrders, result.differenceOrders]).toEqual([1, 0, []]);
            const after = await loadOrder(placed.id);
            expect([after.subTotal, after.subTotalWithTax, after.total, after.totalWithTax]).toEqual([
                placed.subTotal,
                placed.subTotalWithTax,
                placed.total,
                placed.totalWithTax,
            ]);
            expect(after.pricingMeta).toEqual({ source: 'v3-backfill' });
            expect(after.pricingStatus).toBe('final');
            expect(after.lines[0].proratedLinePriceWithTax).toBe(placed.lines[0].proratedLinePriceWithTax);
        });

        // An open cart whose stored totals are stale: v3 would have recalculated them on its next change.
        it('gives an open cart with a stale total no surcharge, and totals that are its parts', async () => {
            await shopClient.asAnonymousUser();
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: variantId,
                quantity: 2,
            });
            const cart = await repo(Order).findOneOrFail({
                where: { code: (addItemToOrder as any).code },
                relations: { lines: true, shippingLines: true, surcharges: true },
            });
            expect(cart.orderPlacedAt).toBeNull();
            await clearSnapshot(cart.id, {
                subTotal: cart.subTotal + 50,
                subTotalWithTax: cart.subTotalWithTax + 60,
            });

            const preview = await withQueryRunner(connection.rawConnection, qr =>
                previewOrderPricingBackfill(qr, { v38RescaleRan: true }),
            );
            expect([preview.result.repricedCarts, preview.result.differenceOrders]).toEqual([1, []]);
            const result = await backfill();

            expect([result.orders, result.repricedCarts, result.differenceOrders]).toEqual([1, 1, []]);
            const after = await loadOrder(cart.id);
            expect(after.surcharges).toEqual([]);
            expect([after.subTotal, after.subTotalWithTax]).toEqual([cart.subTotal, cart.subTotalWithTax]);
            expect([after.total, after.totalWithTax]).toEqual([
                after.subTotal + after.surchargeTotal + after.shipping,
                after.subTotalWithTax + after.surchargeTotalWithTax + after.shippingWithTax,
            ]);
            expect(after.lines[0].proratedLinePriceWithTax).toBe(cart.subTotalWithTax);
        });

        it('creates the CancellationLine of units cancelled before v3.9, older than the later rows', async () => {
            const placed = await placeOrder(3);
            const lineId = placed.lines[0].id;
            await adminClient.query(cancelOrderDocument, {
                input: {
                    orderId: gqlId(placed.id),
                    lines: [{ orderLineId: gqlId(lineId), quantity: 1 }],
                },
            });
            const [v4Row] = await cancellationRows(lineId);
            expect(v4Row.quantity).toBe(1);
            // The 3.8 shape: the line was reduced, and no CancellationLine row was written.
            await cancellationRepo().delete(v4Row.id);
            const cancelled = await loadOrder(placed.id);
            await clearSnapshot(placed.id);

            const result = await backfill();

            expect([result.orders, result.cancellationLinesCreated]).toEqual([1, 1]);
            const [created] = await cancellationRows(lineId);
            expect([created.quantity, created.price, created.priceWithTax]).toEqual([
                1,
                v4Row.price,
                v4Row.priceWithTax,
            ]);
            expect([created.linePrice, created.linePriceWithTax]).toEqual([
                v4Row.linePrice,
                v4Row.linePriceWithTax,
            ]);
            const history = await repo(HistoryEntry).findOneOrFail({
                where: { type: 'ORDER_CANCELLATION' as any },
                order: { createdAt: 'DESC' },
            });
            expect(created.createdAt.getTime()).toBe(history.createdAt.getTime());
            const after = await loadOrder(placed.id);
            expect([after.total, after.totalWithTax]).toEqual([cancelled.total, cancelled.totalWithTax]);
        });

        it('converts a v3.9 CancellationLine row, and creates the older one before it', async () => {
            const placed = await placeOrder(4);
            const lineId = placed.lines[0].id;
            const orderId = gqlId(placed.id);
            const cancel = () =>
                adminClient.query(cancelOrderDocument, {
                    input: { orderId, lines: [{ orderLineId: gqlId(lineId), quantity: 1 }] },
                });
            await cancel();
            await cancel();
            const [first, second] = await cancellationRows(lineId);
            // The first cancellation predates v3.9; the second has only its v3.9 values.
            await cancellationRepo().delete(first.id);
            await cancellationRepo().update(second.id, {
                linePrice: null,
                linePriceWithTax: null,
                adjustments: null,
                charges: null,
                taxLines: null,
            });
            await clearSnapshot(placed.id);

            const result = await backfill();

            expect([result.cancellationLinesConverted, result.cancellationLinesCreated]).toEqual([1, 1]);
            expect(result.cancellationMismatches).toBe(0);
            const rows = await cancellationRows(lineId);
            expect(rows.length).toBe(2);
            expect(rows[1].id).toBe(second.id);
            expect(rows[0].createdAt.getTime()).toBeLessThan(second.createdAt.getTime());
            expect(rows.map(r => [r.quantity, r.priceWithTax, r.linePriceWithTax])).toEqual([
                [1, first.priceWithTax, first.linePriceWithTax],
                [1, second.priceWithTax, second.linePriceWithTax],
            ]);
            expect(rows[1].taxLines).toEqual(second.taxLines);
        });

        /**
         * Cancels 1 of 5 units, modifies the line to 3 (which cancels 1 more, with its own v3.9 row),
         * then cancels 1 more. Unless `keepFirstRow`, the first cancellation is made to predate v3.9:
         * its row is deleted.
         */
        async function modifiedLine({ keepFirstRow = false } = {}) {
            const placed = await placeOrder(5);
            const lineId = placed.lines[0].id;
            const orderId = gqlId(placed.id);
            const cancel = () =>
                adminClient.query(cancelOrderDocument, {
                    input: { orderId, lines: [{ orderLineId: gqlId(lineId), quantity: 1 }] },
                });
            await cancel();
            const payment = await repo(Payment).findOneOrFail({ where: { order: { id: placed.id } } });
            const modifying = await adminClient.query(adminTransitionToStateDocument, {
                id: orderId,
                state: 'Modifying',
            });
            expect((modifying.transitionOrderToState as any).state).toBe('Modifying');
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId,
                    adjustOrderLines: [{ orderLineId: gqlId(lineId), quantity: 3 }],
                    refund: { paymentId: gqlId(payment.id) },
                },
            });
            expect((modifyOrder as any).errorCode).toBeUndefined();
            const settled = await adminClient.query(adminTransitionToStateDocument, {
                id: orderId,
                state: 'PaymentSettled',
            });
            expect((settled.transitionOrderToState as any).errorCode).toBeUndefined();
            await cancel();
            const [firstRow, modificationRow, afterModification] = await cancellationRows(lineId);
            if (!keepFirstRow) {
                await cancellationRepo().delete(firstRow.id);
            }
            const [, , firstEntry] = await repo(HistoryEntry).find({
                where: { type: 'ORDER_CANCELLATION' as any },
                order: newestFirst,
                take: 3,
            });
            const stored = await loadOrder(placed.id);
            await clearSnapshot(placed.id);
            return { placed, lineId, firstRow, modificationRow, afterModification, firstEntry, stored };
        }

        async function expectModifiedLineBackfilled(
            line: Awaited<ReturnType<typeof modifiedLine>>,
            result: Awaited<ReturnType<typeof backfill>>,
        ) {
            expect(result.orders).toBe(1);
            // The modification's reduction is a cancellation too, with its own v3.9 row.
            expect([result.cancellationLinesCreated, result.cancellationLinesConverted]).toEqual([1, 2]);
            expect([result.unvaluedCancellations, result.cancellationsWithoutHistory]).toEqual([1, 0]);
            expect(result.cancellationMismatches).toBe(0);
            const rows = await cancellationRows(line.lineId);
            expect(rows.map(r => [r.quantity, r.price, r.priceWithTax])).toEqual([
                [1, 0, 0],
                [1, line.modificationRow.price, line.modificationRow.priceWithTax],
                [1, line.afterModification.price, line.afterModification.priceWithTax],
            ]);
            // The created row takes the time of its history entry, or 1 ms before the line's first row.
            const firstEntry = await repo(HistoryEntry).findOneByOrFail({ id: line.firstEntry.id });
            expect(rows[0].createdAt.getTime()).toBe(
                Math.min(firstEntry.createdAt.getTime(), rows[1].createdAt.getTime() - 1),
            );
            const after = await loadOrder(line.placed.id);
            expect([after.total, after.totalWithTax]).toEqual([line.stored.total, line.stored.totalWithTax]);
        }

        // OSS-1833: a cancellation before a modification has no stored value, so it is worth 0 and
        // counted; the v3.9 rows of the modification and after it keep their values. The times are
        // as each database stored them: IDs tell the modification's own cancellation apart.
        it.skipIf(secondsOnly)(
            'values the cancellations of a modified line by when they happened',
            async () => {
                const line = await modifiedLine();

                const result = await backfill();

                await expectModifiedLineBackfilled(line, result);
                expect(result.ambiguousCancellationTimes).toBe(0);
            },
        );

        // OSS-1833: a v3.9 row from before the modification keeps its stored value. With times to
        // the second, the rows the test tells apart share a second.
        it.skipIf(secondsOnly)('keeps the value of a v3.9 row from before a modification', async () => {
            const line = await modifiedLine({ keepFirstRow: true });

            const result = await backfill();

            expect([result.cancellationLinesCreated, result.cancellationLinesConverted]).toEqual([0, 3]);
            expect([result.unvaluedCancellations, result.cancellationMismatches]).toEqual([0, 0]);
            const rows = await cancellationRows(line.lineId);
            expect(rows.map(r => [r.id, r.price, r.priceWithTax])).toEqual(
                [line.firstRow, line.modificationRow, line.afterModification].map(r => [
                    r.id,
                    r.price,
                    r.priceWithTax,
                ]),
            );
            const after = await loadOrder(line.placed.id);
            expect([after.total, after.totalWithTax]).toEqual([line.stored.total, line.stored.totalWithTax]);
        });

        // OSS-1833: a redo (high-water mark) reads back the row the first run created, which is newer
        // than the modification by ID but not by time, and comes to the same values.
        it.skipIf(secondsOnly)(
            'backfills a modified order again with the CancellationLine row it created',
            async () => {
                const line = await modifiedLine();
                const first = await backfill();
                const firstRows = await cancellationRows(line.lineId);
                expect(firstRows.length).toBe(3);
                // A redo needs the v3 values the first run overwrote.
                for (const l of line.stored.lines) {
                    await repo(OrderLine).update(l.id, { adjustments: l.adjustments, taxLines: l.taxLines });
                }
                for (const sl of line.stored.shippingLines) {
                    await repo(ShippingLine).update(sl.id, {
                        adjustments: sl.adjustments,
                        taxLines: sl.taxLines,
                    });
                }
                const { subTotal, subTotalWithTax, shipping, shippingWithTax } = line.stored;
                await clearSnapshot(line.placed.id, { subTotal, subTotalWithTax, shipping, shippingWithTax });

                const redo = await backfill();

                expect([redo.cancellationLinesCreated, redo.cancellationLinesConverted]).toEqual([0, 3]);
                expect([first.cancellationMismatches, redo.cancellationMismatches]).toEqual([0, 0]);
                const rows = await cancellationRows(line.lineId);
                const values = (r: CancellationLine) => [
                    r.id,
                    r.quantity,
                    r.price,
                    r.priceWithTax,
                    r.createdAt.getTime(),
                ];
                expect(rows.map(values)).toEqual(firstRows.map(values));
                const after = await loadOrder(line.placed.id);
                expect([after.total, after.totalWithTax]).toEqual([
                    line.stored.total,
                    line.stored.totalWithTax,
                ]);
            },
        );

        // OSS-1833: v3's modifyOrder() stores an added item's OrderModificationLine with the quantity
        // added minus the line's quantity, so adding 1 to a line of 3 stores -2. A cancellation of 2
        // before the modification is not its own.
        it.skipIf(secondsOnly)(
            'does not take a cancellation as a modification’s own from an added item',
            async () => {
                const placed = await placeOrder(5);
                const lineId = placed.lines[0].id;
                const orderId = gqlId(placed.id);
                await adminClient.query(cancelOrderDocument, {
                    input: { orderId, lines: [{ orderLineId: gqlId(lineId), quantity: 2 }] },
                });
                const [row] = await cancellationRows(lineId);
                const modifying = await adminClient.query(adminTransitionToStateDocument, {
                    id: orderId,
                    state: 'Modifying',
                });
                expect((modifying.transitionOrderToState as any).state).toBe('Modifying');
                const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: false,
                        orderId,
                        addItems: [{ productVariantId: variantId, quantity: 1 }],
                    },
                });
                expect((modifyOrder as any).errorCode).toBeUndefined();
                const modLineRepo = connection.rawConnection.getRepository<{ id: number; quantity: number }>(
                    'OrderModificationLine',
                );
                const lines = await modLineRepo.find({ where: { orderLineId: lineId } as any });
                // #6284 fixed modifyOrder() to record the added quantity (1). Rewrite it to the
                // legacy v3 value (-2) so the backfill test still exercises that v3 database shape.
                expect(lines.map(l => l.quantity)).toEqual([1]);
                await modLineRepo.update(lines[0].id, { quantity: -2 });
                // A new price since the cancellation, so a replay of it would not give its stored value.
                await repo(OrderLine).update(lineId, { listPrice: placed.lines[0].listPrice + 100 });
                const stored = await loadOrder(placed.id);
                expect(stored.lines.map(l => l.quantity)).toEqual([4]);
                await clearSnapshot(placed.id);

                const result = await backfill();

                // Before the modification, so its stored value is kept, not compared with a replay.
                expect([result.cancellationLinesConverted, result.cancellationMismatches]).toEqual([1, 0]);
                const [after] = await cancellationRows(lineId);
                expect([after.id, after.price, after.priceWithTax]).toEqual([
                    row.id,
                    row.price,
                    row.priceWithTax,
                ]);
                const order = await loadOrder(placed.id);
                expect([order.total, order.totalWithTax]).toEqual([stored.total, stored.totalWithTax]);
            },
        );

        // OSS-1833: without the ORDER_MODIFIED entry and the OrderModificationLines, only times order
        // the cancellations; one with the modification's time is taken as after it, and counted once.
        it.skipIf(secondsOnly)(
            'orders the cancellations of a modified line by time when the modification has no records',
            async () => {
                const line = await modifiedLine();
                const [modification] = await repo(OrderModification).find({
                    where: { order: { id: line.placed.id } },
                });
                const [modifiedEntry] = await repo(HistoryEntry).find({
                    where: { type: 'ORDER_MODIFIED' as any },
                    order: newestFirst,
                    take: 1,
                });
                await repo(HistoryEntry).delete(modifiedEntry.id);
                await connection.rawConnection
                    .getRepository('OrderModificationLine')
                    .delete({ modificationId: modification.id });
                const [afterEntry, ownEntry, firstEntry] = await repo(HistoryEntry).find({
                    where: { type: 'ORDER_CANCELLATION' as any },
                    order: newestFirst,
                    take: 3,
                });
                const at = Math.floor(modification.createdAt.getTime() / 1000) * 1000;
                await repo(OrderModification).update(modification.id, { createdAt: new Date(at) });
                await repo(HistoryEntry).update(firstEntry.id, { createdAt: new Date(at - 60_000) });
                await repo(HistoryEntry).update(ownEntry.id, { createdAt: new Date(at) });
                await cancellationRepo().update(line.modificationRow.id, { createdAt: new Date(at) });
                await repo(HistoryEntry).update(afterEntry.id, { createdAt: new Date(at + 60_000) });
                await cancellationRepo().update(line.afterModification.id, {
                    createdAt: new Date(at + 60_000),
                });

                const result = await backfill();

                await expectModifiedLineBackfilled(line, result);
                expect(result.ambiguousCancellationTimes).toBe(1);
            },
        );

        // OSS-1834: with UUIDs, two modifications with the same time leave the last one a guess, so
        // each cancellation of the order counts as ambiguous.
        it.runIf(ids.uuids)('counts the cancellations of an order whose last modifications tie', async () => {
            const line = await modifiedLine();
            const [modification] = await repo(OrderModification).find({
                where: { order: { id: line.placed.id } },
            });
            const tie = await repo(OrderModification).save(
                repo(OrderModification).create({
                    order: { id: line.placed.id },
                    note: '',
                    priceChange: 0,
                }),
            );
            await repo(OrderModification).update(tie.id, { createdAt: modification.createdAt });
            const entries = await connection.rawConnection.getRepository('OrderHistoryEntry').count({
                where: { type: 'ORDER_CANCELLATION', order: { id: line.placed.id } },
            });

            const result = await backfill();

            expect(entries).toBe(3);
            expect([result.orders, result.ambiguousCancellationTimes]).toEqual([1, entries]);
            await repo(OrderModification).delete(tie.id);
        });

        it('creates a shipping line with no method for an imported order with a stored shipping and no shipping line', async () => {
            const placed = await placeOrder();
            await removeShippingLines(placed);
            await clearSnapshot(placed.id);

            const result = await backfill();

            expect([result.orders, result.importedOrders, result.importedShippingLines]).toEqual([1, 1, 1]);
            expect(result.differenceOrders).toEqual([]);
            const after = await loadOrder(placed.id);
            expect(after.shippingLines.length).toBe(1);
            const [sl] = after.shippingLines;
            expect(sl.shippingMethodId).toBeNull();
            expect([sl.price, sl.priceWithTax]).toEqual([placed.shipping, placed.shippingWithTax]);
            expect(after.pricingMeta).toEqual({ source: 'v3-import' });
            expect([after.shipping, after.total, after.totalWithTax]).toEqual([
                placed.shipping,
                placed.total,
                placed.totalWithTax,
            ]);
        });

        // a backfilled rounding part isn't the strategy's, so it doesn't count
        // against orderOptions.roundingPartLimit, and a cancellation doesn't change that
        it('modifies a migrated order with a rounding surcharge after one of its lines is cancelled', async () => {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            const other = await repo(ProductVariant).findOneOrFail({ where: { sku: Not('L2201308') } });
            await shopClient.query(addItemToOrderDocument, { productVariantId: variantId, quantity: 1 });
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: gqlId(other.id),
                quantity: 1,
            });
            await proceedToArrangingPayment(shopClient);
            const paid: any = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            expect(paid.state).toBe('PaymentSettled');
            const placed = await loadOrder(ids.uuids ? paid.id : paid.id.replace('T_', ''));
            expect(placed.lines.length).toBe(2);
            // v3 rounded 3 cents differently from the parts: one per tax line of the two lines
            // and the shipping, so the backfill keeps it as a rounding surcharge
            await clearSnapshot(placed.id, { subTotalWithTax: placed.subTotalWithTax + 3 });
            const result = await backfill();
            expect(result.differenceSurcharges).toEqual({ rounding: 1, difference: 0, imported: 0 });

            const orderId = gqlId(placed.id);
            const [kept, cancelled] = placed.lines;
            await adminClient.query(cancelOrderDocument, {
                input: { orderId, lines: [{ orderLineId: gqlId(cancelled.id), quantity: 1 }] },
            });
            const modifying = await adminClient.query(adminTransitionToStateDocument, {
                id: orderId,
                state: 'Modifying',
            });
            expect((modifying.transitionOrderToState as any).state).toBe('Modifying');
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: true,
                    orderId,
                    adjustOrderLines: [{ orderLineId: gqlId(kept.id), quantity: 2 }],
                },
            });
            expect((modifyOrder as any).errorCode).toBeUndefined();
        });

        it('marks an order imported through the option, and keeps its difference in a surcharge', async () => {
            const placed = await placeOrder();
            // The old platform's totals included something the lines don't show.
            await clearSnapshot(placed.id, {
                subTotal: placed.subTotal + 350,
                subTotalWithTax: placed.subTotalWithTax + 420,
                customFields: { isLegacyOrder: true },
            });

            const result = await backfill({
                isImportedOrder: order => order.customFields.isLegacyOrder === true,
            });

            expect([result.importedOrders, result.importedShippingLines]).toEqual([1, 0]);
            expect(result.differenceSurcharges).toEqual({ rounding: 0, difference: 0, imported: 1 });
            const after = await loadOrder(placed.id);
            expect(after.surcharges.length).toBe(1);
            const { description, source, type, price, priceWithTax } = after.surcharges[0];
            expect({ description, source, type, price, priceWithTax }).toEqual({
                description: 'Imported order difference',
                source: null,
                type: 'surcharge',
                price: 350,
                priceWithTax: 420,
            });
            expect(after.pricingMeta).toEqual({ source: 'v3-import' });
            expect([after.total, after.totalWithTax]).toEqual([
                placed.total + 350,
                placed.totalWithTax + 420,
            ]);
        });

        it('lists the orders whose stored values break an invariant in the preview, and writes nothing', async () => {
            const placed = await placeOrder();
            // A negative line, which v3 stored for some orders.
            await repo(OrderLine).update(placed.lines[0].id, { listPrice: -5000 });
            await clearSnapshot(placed.id);

            const preview = await withQueryRunner(connection.rawConnection, qr =>
                previewOrderPricingBackfill(qr, { v38RescaleRan: true }),
            );

            expect(preview.ordersToBackfill).toBe(1);
            expect(preview.sample.orders).toBe(1);
            expect(preview.result.violationOrders).toEqual([
                { orderId: placed.id, violations: [expect.stringMatching(/^I7 OrderLine/)] },
            ]);
            expect(preview.result.violations).toEqual({ 'I7 OrderLine': 1 });
            expect(preview.result.differenceOrders.map(d => [d.orderId, d.kind])).toEqual([
                [placed.id, 'difference'],
            ]);
            const untouched = await loadOrder(placed.id);
            expect([untouched.total, untouched.surcharges.length]).toEqual([null, 0]);

            // The backfill writes it as it is, and counts it.
            const result = await backfill();
            expect(result.violationOrders.map(v => v.orderId)).toEqual([placed.id]);
            expect((await loadOrder(placed.id)).total).toBe(placed.total);
        });

        // OSS-1834: each batch is one UPDATE joined on a list of the rows, on every database.
        it('updates rows in batches, with JSON and null values, and keeps updatedAt', async () => {
            const orders = [await placeOrder(), await placeOrder(), await placeOrder()];
            const before = await Promise.all(orders.map(o => loadOrder(o.id)));
            const taxSummary = (k: number) => [
                { description: `rate ${k}`, taxRate: k, taxBase: k * 100, taxTotal: k },
            ];
            await withQueryRunner(connection.rawConnection, qr =>
                new BackfillTables(qr).update(
                    connection.rawConnection.getMetadata(Order),
                    ['total', 'taxSummary'],
                    orders.map((o, k) => ({
                        id: o.id,
                        values: { total: k === 1 ? null : 1000 + k, taxSummary: taxSummary(k) },
                    })),
                    2,
                ),
            );
            const after = await Promise.all(orders.map(o => loadOrder(o.id)));
            expect(after.map(o => o.total)).toEqual([1000, null, 1002]);
            expect(after.map(o => o.taxSummary)).toEqual([0, 1, 2].map(taxSummary));
            expect(after.map(o => o.updatedAt.getTime())).toEqual(before.map(o => o.updatedAt.getTime()));
            expect(after.map(o => o.totalWithTax)).toEqual(before.map(o => o.totalWithTax));
            // The later tests count the orders without a total.
            for (const o of before) {
                await repo(Order).update(o.id, { total: o.total, taxSummary: o.taxSummary });
            }
        });

        // The batch UPDATE must read and lock only the rows it is given (see
        // BackfillTables.updateQuery()), so it doesn't wait for another transaction's lock on a row of
        // another order. The batch is every other line in the table, and with integer IDs the locked
        // line is the last one: a scan of the table, or a range read past the batch, reaches it.
        it.runIf(isMysqlFamily)(
            'updates only the rows it is given, without locking those of other orders',
            async () => {
                await placeOrder();
                const other = await placeOrder();
                const blocked = other.lines[0];
                const lines: Array<{ id: ID; quantity: number }> = (
                    await connection.rawConnection.getRepository(OrderLine).find({ order: { id: 'ASC' } })
                ).filter(l => String(l.id) !== String(blocked.id));
                const blocker = connection.rawConnection.createQueryRunner();
                await blocker.startTransaction();
                try {
                    // Another worker's open transaction, which has changed a line of its own order.
                    await blocker.manager.update(OrderLine, blocked.id, { quantity: blocked.quantity });
                    await withQueryRunner(connection.rawConnection, async qr => {
                        await qr.query('SET SESSION innodb_lock_wait_timeout = 2');
                        await qr.startTransaction();
                        try {
                            await new BackfillTables(qr).update(
                                connection.rawConnection.getMetadata(OrderLine),
                                ['quantity'],
                                lines.map(l => ({ id: l.id, values: { quantity: l.quantity + 1 } })),
                            );
                            const updated: Array<{ id: ID; quantity: number }> = await qr.manager.findBy(
                                OrderLine,
                                { id: In(lines.map(l => l.id)) },
                            );
                            const quantities = (rows: Array<{ id: ID; quantity: number }>) =>
                                Object.fromEntries(rows.map(l => [String(l.id), l.quantity]));
                            expect(quantities(updated)).toEqual(
                                quantities(lines.map(l => ({ id: l.id, quantity: l.quantity + 1 }))),
                            );
                        } finally {
                            await qr.rollbackTransaction();
                            await qr.query('SET SESSION innodb_lock_wait_timeout = DEFAULT');
                        }
                    });
                } finally {
                    await blocker.rollbackTransaction();
                    await blocker.release();
                }
            },
        );

        it('continues with the orders that are left after an interrupted run', async () => {
            const a = await placeOrder();
            const b = await placeOrder();
            await clearSnapshot(a.id);
            await clearSnapshot(b.id);

            await expect(
                backfill({
                    chunkSize: 1,
                    workers: 1,
                    log: () => {
                        throw new Error('interrupted');
                    },
                }),
            ).rejects.toThrow('interrupted');
            const done = [await loadOrder(a.id), await loadOrder(b.id)].filter(o => o.total != null);
            expect(done.length).toBe(1);

            const result = await backfill({ chunkSize: 1 });
            expect(result.orders).toBe(1);
            expect((await loadOrder(a.id)).total).toBe(a.total);
            expect((await loadOrder(b.id)).total).toBe(b.total);
        });

        // OSS-1833: a failure outside a chunk (here the log after it) stops the other workers too.
        it.skipIf(isSqlite)('stops every worker when one fails', async () => {
            const orders = [];
            for (let i = 0; i < 4; i++) {
                orders.push(await placeOrder());
            }
            for (const o of orders) {
                await clearSnapshot(o.id);
            }
            // In the order of the IDs, as the database sorts them (MariaDB's uuid type isn't in
            // string order).
            const sorted = await repo(Order).find({
                select: { id: true },
                where: { id: In(orders.map(o => o.id)) },
                order: { id: 'ASC' },
            });
            orders.sort(
                (a, b) => sorted.findIndex(o => o.id === a.id) - sorted.findIndex(o => o.id === b.id),
            );
            // Only these 4 are left, so worker 0 has the first 2 and worker 1 the last 2.
            expect(await repo(Order).count({ where: { total: IsNull() } })).toBe(4);
            // Worker 1's first chunk waits on a lock of its order until worker 0 has failed.
            const driver = connection.rawConnection.driver;
            const lock = connection.rawConnection.createQueryRunner();
            await lock.startTransaction();
            await lock.query(
                `SELECT ${driver.escape('id')} FROM ${driver.escape('order')}
             WHERE ${driver.escape('id')} = ${driver.createParameter('p', 0)} FOR UPDATE`,
                [orders[2].id],
            );
            let released: Promise<void> | undefined;
            try {
                await expect(
                    backfill({
                        chunkSize: 1,
                        workers: 2,
                        log: message => {
                            if (message.includes('worker 0')) {
                                released = lock.commitTransaction();
                                throw new Error('interrupted');
                            }
                        },
                    }),
                ).rejects.toThrow('interrupted');
            } finally {
                await (released ?? lock.rollbackTransaction());
                await lock.release();
            }
            // Each worker committed its first chunk, and worker 1 stopped before its second.
            const done = await Promise.all(orders.map(async o => (await loadOrder(o.id)).total != null));
            expect(done).toEqual([true, false, true, false]);

            expect((await backfill()).orders).toBe(2);
            for (const o of orders) {
                expect((await loadOrder(o.id)).total).toBe(o.total);
            }
        });

        // OSS-1833: a history entry that a v3.9 row covers only in part keeps the rest of its units.
        it('creates the CancellationLine of the units of an entry that its v3.9 row does not cover', async () => {
            const placed = await placeOrder(4);
            const lineId = placed.lines[0].id;
            await adminClient.query(cancelOrderDocument, {
                input: {
                    orderId: gqlId(placed.id),
                    lines: [{ orderLineId: gqlId(lineId), quantity: 2 }],
                },
            });
            const [row] = await cancellationRows(lineId);
            await cancellationRepo().update(row.id, { quantity: 1 });
            const stored = await loadOrder(placed.id);
            await clearSnapshot(placed.id);

            const result = await backfill();

            expect([result.cancellationLinesConverted, result.cancellationLinesCreated]).toEqual([1, 1]);
            const rows = await cancellationRows(lineId);
            expect(rows.map(r => [r.id === row.id, r.quantity])).toEqual([
                [false, 1],
                [true, 1],
            ]);
            const after = await loadOrder(placed.id);
            expect([after.total, after.totalWithTax]).toEqual([stored.total, stored.totalWithTax]);
        });

        it('backfills again the orders changed since the v4 upgrade plugin’s high-water mark', async () => {
            // Not changed since the mark: not redone.
            await placeOrder();
            const changed = await placeOrder();
            const mark = new Date(Date.now() + 60_000);
            // An order backfilled on 3.x and changed afterwards: its staged shipping price is stale.
            await repo(Order).update(changed.id, { updatedAt: new Date(mark.getTime() + 1000) });
            await repo(ShippingLine).update(changed.shippingLines[0].id, { priceWithTax: 1 });
            const qr = connection.rawConnection.createQueryRunner();
            const esc = (n: string) => connection.rawConnection.driver.escape(n);
            await qr.query(
                `CREATE TABLE ${esc('v4_upgrade_state')} (${esc('key')} varchar(255) PRIMARY KEY, ${esc('value')} text NOT NULL)`,
            );
            const p = (i: number) => connection.rawConnection.driver.createParameter('p', i);
            await qr.query(
                `INSERT INTO ${esc('v4_upgrade_state')} (${esc('key')}, ${esc('value')}) VALUES (${p(0)}, ${p(1)})`,
                ['orderPricingBackfill', JSON.stringify({ highWaterMark: mark.toISOString() })],
            );
            try {
                const preview = await previewOrderPricingBackfill(qr, { v38RescaleRan: true });
                expect(preview.ordersToBackfill).toBe(1);

                const result = await backfill();
                expect([result.ordersChangedSinceMark, result.orders]).toEqual([1, 1]);
                const after = await loadOrder(changed.id);
                expect(after.shippingLines[0].priceWithTax).toBe(changed.shippingLines[0].priceWithTax);
                expect(after.totalWithTax).toBe(changed.totalWithTax);
                // Marking and backfilling it again keep its `updatedAt` as it was.
                expect(after.updatedAt.getTime()).toBe(mark.getTime() + 1000);

                // A second run doesn't redo them: the state row records that they were redone.
                const again = await backfill();
                expect([again.ordersChangedSinceMark, again.orders]).toEqual([0, 0]);
            } finally {
                await qr.query(`DROP TABLE ${esc('v4_upgrade_state')}`);
                await qr.release();
            }
        });

        // Each backfill takes seconds on a database server, so this is one test for each rule. They run in
        // order: each one can change the shared order, its cancellation or the pricing times of all
        // orders, and the last one backfills the order.
        describe('an order partly cancelled before 3.8', () => {
            let placed: Order;
            let cancellationIds: number[];

            beforeAll(async () => {
                placed = await placeOrder(3);
                const line = placed.lines[0];
                await adminClient.query(cancelOrderDocument, {
                    input: {
                        orderId: gqlId(placed.id),
                        lines: [{ orderLineId: gqlId(line.id), quantity: 1 }],
                    },
                });
                await repo(OrderLine).update(line.id, {
                    adjustments: [
                        {
                            adjustmentSource: 'PROMOTION:1',
                            type: 'PROMOTION' as any,
                            description: 'promotion',
                            amount: -100,
                        },
                    ],
                });
                const entries = await repo(HistoryEntry).find({
                    where: { type: 'ORDER_CANCELLATION' as any },
                });
                cancellationIds = entries.map(e => e.id as number);
                await repo(HistoryEntry).update(cancellationIds, {
                    createdAt: new Date('2020-01-01T00:00:00Z'),
                });
                await clearSnapshot(placed.id);
            }, TEST_SETUP_TIMEOUT_MS);

            async function findFirstPricedOrder() {
                const [first] = await repo(Order).find({
                    where: { pricingUpdatedAt: Not(IsNull()) },
                    order: { pricingUpdatedAt: 'ASC' },
                    take: 1,
                });
                return first;
            }

            /** On SQLite, v3 wrote the time of an entry to the second, as text without milliseconds. */
            async function setCancelledAt(iso: string) {
                if (!isSqlite) {
                    await repo(HistoryEntry).update(cancellationIds, { createdAt: new Date(iso) });
                    return;
                }
                const esc = (n: string) => connection.rawConnection.driver.escape(n);
                await connection.rawConnection.query(
                    `UPDATE ${esc('history_entry')} SET ${esc('createdAt')} = ? WHERE ${esc('id')} IN (${cancellationIds.map(() => '?').join(', ')})`,
                    [iso.replace('T', ' ').replace(/\.\d+Z$/, ''), ...cancellationIds],
                );
            }

            /** Makes the database look like one that has the column but priced no order on 3.8. */
            async function clearPricingTimes() {
                await repo(Order).update(
                    { pricingUpdatedAt: Not(IsNull()) },
                    { pricingUpdatedAt: null as any },
                );
            }

            it('stops the backfill when the rescale is not confirmed', async () => {
                await expect(
                    withQueryRunner(connection.rawConnection, qr => backfillOrderPricingSnapshot(qr)),
                ).rejects.toThrow(/partly cancelled before Vendure 3\.8/);
                expect((await loadOrder(placed.id)).total).toBeNull();
            });

            it('takes the upgrade time from the option, or else from the earliest pricingUpdatedAt', async () => {
                // A known upgrade time before the cancellation: it rescaled, so nothing is ambiguous.
                const preview = await withQueryRunner(connection.rawConnection, qr =>
                    previewOrderPricingBackfill(qr, { v38UpgradedAt: new Date('2019-01-01T00:00:00Z') }),
                );
                expect(preview.result.v38UpgradedAt?.toISOString()).toBe('2019-01-01T00:00:00.000Z');
                // Without the option, the cutoff is the earliest pricingUpdatedAt.
                const first = await findFirstPricedOrder();
                const unconfirmed = await withQueryRunner(connection.rawConnection, qr =>
                    previewOrderPricingBackfill(qr, { v38RescaleRan: false }),
                );
                // Truncated to the second, since v3 writes history entries on SQLite to the second.
                expect(unconfirmed.result.v38UpgradedAt?.getTime()).toBe(
                    Math.floor(first.pricingUpdatedAt!.getTime() / 1000) * 1000,
                );
            });

            it('counts a cancellation in the same second as the first pricing run as one on 3.8', async () => {
                const first = await findFirstPricedOrder();
                await repo(Order).update(first.id, {
                    pricingUpdatedAt: new Date('2021-06-01T12:00:00.750Z'),
                });
                await setCancelledAt('2021-06-01T12:00:00.000Z');
                await withQueryRunner(connection.rawConnection, qr => previewOrderPricingBackfill(qr));
                expect(
                    await withQueryRunner(connection.rawConnection, qr => findV38RescaledLines(qr)),
                ).toEqual({
                    ran: true,
                    lines: 0,
                });
                expect(
                    (await withQueryRunner(connection.rawConnection, qr => previewOrderPricingUpgrade(qr)))
                        .v38.rescaledLines,
                ).toBe(0);
                // One second earlier, it is from before 3.8.
                await setCancelledAt('2021-06-01T11:59:59.000Z');
                expect(
                    await withQueryRunner(connection.rawConnection, qr => findV38RescaledLines(qr)),
                ).toEqual({
                    ran: true,
                    lines: 1,
                });
                expect(
                    (await withQueryRunner(connection.rawConnection, qr => previewOrderPricingUpgrade(qr)))
                        .v38.rescaledLines,
                ).toBe(1);
            });

            // OSS-1833: with the column but no order priced on 3.8, every cancellation is from before it.
            it('stops the backfill when no order was priced on 3.8', async () => {
                await clearPricingTimes();
                await expect(
                    withQueryRunner(connection.rawConnection, qr => backfillOrderPricingSnapshot(qr)),
                ).rejects.toThrow(/taken as before now: no order has a pricingUpdatedAt/);
            });

            it('replays the rescale of a reduced line that has no cancellation record', async () => {
                await clearPricingTimes();
                // A reduced line with no cancellation entry or row, on an order never modified, counts
                // whatever the cutoff: the backfill takes its units as cancelled before 3.8.
                await repo(HistoryEntry).delete(cancellationIds);
                await cancellationRepo().delete({ orderLineId: placed.lines[0].id });
                await expect(
                    withQueryRunner(connection.rawConnection, qr =>
                        backfillOrderPricingSnapshot(qr, { v38UpgradedAt: new Date('2019-01-01T00:00:00Z') }),
                    ),
                ).rejects.toThrow(/partly cancelled before Vendure 3\.8/);

                // The migration didn't run: the backfill replays it.
                const result = await withQueryRunner(connection.rawConnection, qr =>
                    backfillOrderPricingSnapshot(qr, { v38RescaleRan: false }),
                );
                expect([result.orders, result.cancellationsWithoutHistory]).toEqual([1, 1]);
                expect(result.v38UpgradedAt).toBeNull();
                expect((await loadOrder(placed.id)).total).not.toBeNull();
            });
        });

        // OSS-1833: a preview inside the caller's transaction still writes nothing.
        it('writes nothing in a preview inside an open transaction, even when it commits', async () => {
            const placed = await placeOrder();
            await removeShippingLines(placed);
            await clearSnapshot(placed.id);
            const qr = connection.rawConnection.createQueryRunner();
            try {
                await qr.startTransaction();
                const preview = await previewOrderPricingBackfill(qr, { v38RescaleRan: true, workers: 1 });
                expect([preview.sample.orders, preview.result.importedShippingLines]).toEqual([1, 1]);
                await qr.commitTransaction();
            } finally {
                await qr.release();
            }
            const after = await loadOrder(placed.id);
            expect([after.total, after.shippingLines.length]).toEqual([null, 0]);
            expect((await backfill()).importedShippingLines).toBe(1);
        });

        it.skipIf(isSqlite)("refuses parallel workers inside the caller's transaction", async () => {
            const qr = connection.rawConnection.createQueryRunner();
            try {
                await qr.startTransaction();
                await expect(
                    backfillOrderPricingSnapshot(qr, { v38RescaleRan: true, workers: 2 }),
                ).rejects.toThrow(/cannot run inside the migration's transaction/);
                await qr.rollbackTransaction();
            } finally {
                await qr.release();
            }
        });
    });
}

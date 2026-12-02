/* eslint-disable no-console */
import {
    backfillOrderPricingSnapshot,
    DefaultLogger,
    EntityMetadataModifier,
    LogLevel,
    mergeConfig,
    Order,
    previewOrderPricingBackfill,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { cancelOrderDocument } from './graphql/shared-definitions';
import { addItemToOrderDocument } from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

/**
 * A synthetic benchmark of the v4 order pricing backfill (OSS-1833), Postgres only, not in CI.
 * It places a few template orders (plain, two lines, a cancellation with no CancellationLine row
 * as on 3.8, a v3.9 CancellationLine row), clones them by SQL into BENCH_ORDERS v3-shaped
 * orders, and times the backfill with 1 and 4 workers, and the preview's estimate.
 *
 * DB=postgres BENCH_ORDERS=100000 BENCH_PG_CONTAINER=<name> BENCH_LATENCY_MS=1 \
 *   BENCH_OUTPUT=/tmp/backfill-bench.json bun run bench order-pricing-backfill
 *
 * With BENCH_PG_CONTAINER, the latency is added with `tc netem` on the host side of the
 * container's veth (needs passwordless sudo for tc), so each round trip takes that much longer.
 */
const isPostgres = process.env.DB === 'postgres';
const totalOrders = Number(process.env.BENCH_ORDERS ?? 100_000);
const latencyMs = Number(process.env.BENCH_LATENCY_MS ?? 1);
const container = process.env.BENCH_PG_CONTAINER;

const nullableOrderTotals: EntityMetadataModifier = metadata => {
    for (const column of metadata.columns) {
        if (column.target === Order && ['total', 'totalWithTax'].includes(column.propertyName)) {
            column.options.nullable = true;
        }
    }
};

function netem(ms: number | 'off') {
    if (!container) {
        return 'none';
    }
    const iflink = execSync(`docker exec ${container} cat /sys/class/net/eth0/iflink`).toString().trim();
    const veth = execSync(`grep -l "^${iflink}$" /sys/class/net/*/ifindex | cut -d/ -f5`).toString().trim();
    execSync(`sudo -n tc qdisc del dev ${veth} root 2>/dev/null || true`);
    if (ms !== 'off') {
        execSync(`sudo -n tc qdisc add dev ${veth} root netem delay ${ms}ms`);
    }
    return `${ms} ms on ${veth}`;
}

describe.skipIf(!isPostgres)('Order pricing backfill benchmark', () => {
    const { server, shopClient, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            logger: new DefaultLogger({ level: LogLevel.Error }),
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            entityOptions: { metadataModifiers: [nullableOrderTotals] },
            dbConnectionOptions: { extra: { max: 12 } } as any,
        }),
    );
    let ds: DataSource;
    let templateIds: number[] = [];
    let maxTemplateId = 0;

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
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        ds = server.app.get(TransactionalConnection).rawConnection;
        await adminClient.asSuperAdmin();
        templateIds = await placeTemplates();
        maxTemplateId = Math.max(...templateIds);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        netem('off');
        await server.destroy();
    });

    async function place(items: Array<[string, number]>) {
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        for (const [productVariantId, quantity] of items) {
            await shopClient.query(addItemToOrderDocument, { productVariantId, quantity });
        }
        await proceedToArrangingPayment(shopClient);
        const order: any = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        const id = Number(order.id.replace('T_', ''));
        const [line] = await ds.query('SELECT id FROM order_line WHERE "orderId" = $1 ORDER BY id', [id]);
        return { id, lineId: Number(line.id) };
    }

    async function cancelOne(order: { id: number; lineId: number }) {
        await adminClient.query(cancelOrderDocument, {
            input: { orderId: `T_${order.id}`, lines: [{ orderLineId: `T_${order.lineId}`, quantity: 1 }] },
        });
    }

    async function placeTemplates(): Promise<number[]> {
        const plain = await place([['T_1', 2]]);
        const twoLines = await place([
            ['T_2', 1],
            ['T_3', 3],
        ]);
        const v38 = await place([['T_4', 3]]);
        await cancelOne(v38);
        // As on 3.8: the line was reduced, and no CancellationLine row was written.
        await ds.query(
            `DELETE FROM order_line_reference WHERE discriminator = 'CancellationLine' AND "orderLineId" = $1`,
            [v38.lineId],
        );
        const v39 = await place([['T_5', 4]]);
        await cancelOne(v39);
        await ds.query(
            `UPDATE order_line_reference SET "linePrice" = NULL, "linePriceWithTax" = NULL, adjustments = NULL,
                charges = NULL, "taxLines" = NULL WHERE discriminator = 'CancellationLine' AND "orderLineId" = $1`,
            [v39.lineId],
        );
        return [plain.id, twoLines.id, v38.id, v39.id];
    }

    async function columnsOf(table: string): Promise<string[]> {
        const rows = await ds.query(
            `SELECT column_name FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = $1 AND column_name <> 'id'
             ORDER BY ordinal_position`,
            [table],
        );
        return rows.map((r: any) => r.column_name);
    }

    /** Clones the templates into `copies` v3-shaped orders each: no stored `total`. */
    async function generate(copies: number) {
        const q = (c: string) => `"${c}"`;
        const list = (cols: string[], map: Record<string, string> = {}, alias = 'x') =>
            cols.map(c => map[c] ?? `${alias}.${q(c)}`).join(', ');
        await ds.query('DROP TABLE IF EXISTS m_order, m_shipping, m_line');
        await ds.query(
            `CREATE TABLE m_order AS SELECT nextval(pg_get_serial_sequence('"order"', 'id')) AS nid, t AS tid, g
             FROM unnest($1::int[]) t, generate_series(1, $2) g`,
            [templateIds, copies],
        );
        const orderCols = await columnsOf('order');
        await ds.query(
            `INSERT INTO "order" (id, ${orderCols.map(q).join(', ')})
             SELECT m.nid, ${list(orderCols, {
                 code: `x.code || '-' || m.g`,
                 total: 'NULL',
                 totalWithTax: 'NULL',
             })} FROM m_order m JOIN "order" x ON x.id = m.tid`,
        );
        await ds.query(
            `CREATE TABLE m_shipping AS SELECT nextval(pg_get_serial_sequence('shipping_line', 'id')) AS nid,
                s.id AS tid, m.nid AS norder FROM shipping_line s JOIN m_order m ON s."orderId" = m.tid`,
        );
        const shippingCols = await columnsOf('shipping_line');
        await ds.query(
            `INSERT INTO shipping_line (id, ${shippingCols.map(q).join(', ')})
             SELECT m.nid, ${list(shippingCols, { orderId: 'm.norder' })}
             FROM m_shipping m JOIN shipping_line x ON x.id = m.tid`,
        );
        await ds.query(
            `CREATE TABLE m_line AS SELECT nextval(pg_get_serial_sequence('order_line', 'id')) AS nid,
                l.id AS tid, m.nid AS norder FROM order_line l JOIN m_order m ON l."orderId" = m.tid`,
        );
        const lineCols = await columnsOf('order_line');
        await ds.query(
            `INSERT INTO order_line (id, ${lineCols.map(q).join(', ')})
             SELECT m.nid, ${list(lineCols, { orderId: 'm.norder', shippingLineId: 's.nid' })}
             FROM m_line m JOIN order_line x ON x.id = m.tid
             LEFT JOIN m_shipping s ON s.tid = x."shippingLineId" AND s.norder = m.norder`,
        );
        const refCols = await columnsOf('order_line_reference');
        await ds.query(
            `INSERT INTO order_line_reference (${refCols.map(q).join(', ')})
             SELECT ${list(refCols, { orderLineId: 'm.nid' })}
             FROM m_line m JOIN order_line_reference x ON x."orderLineId" = m.tid
             WHERE x.discriminator = 'CancellationLine'`,
        );
        const historyCols = await columnsOf('history_entry');
        await ds.query(
            `INSERT INTO history_entry (${historyCols.map(q).join(', ')})
             SELECT ${list(historyCols, { orderId: 'm.nid' })}
             FROM m_order m JOIN history_entry x ON x."orderId" = m.tid`,
        );
        await ds.query('DROP TABLE m_order, m_shipping, m_line');
        await ds.query('ANALYZE');
    }

    async function clear() {
        await ds.query('DELETE FROM "order" WHERE id > $1', [maxTemplateId]);
    }

    async function withQueryRunner<T>(fn: (qr: any) => Promise<T>) {
        const qr = ds.createQueryRunner();
        try {
            return await fn(qr);
        } finally {
            await qr.release();
        }
    }

    it(
        'times the backfill and the preview estimate',
        async () => {
            const copies = Math.ceil(totalOrders / templateIds.length);
            const results: Record<string, unknown> = { orders: copies * templateIds.length, latencyMs };
            for (const workers of [1, 4]) {
                await clear();
                await generate(copies);
                const delay = netem(latencyMs);
                const preview = await withQueryRunner(qr =>
                    previewOrderPricingBackfill(qr, { workers, v38RescaleRan: true }),
                );
                const result = await withQueryRunner(qr =>
                    backfillOrderPricingSnapshot(qr, { workers, v38RescaleRan: true }),
                );
                netem('off');
                expect(result.orders).toBe(copies * templateIds.length);
                expect(result.cancellationLinesCreated).toBe(copies);
                const [check] = await ds.query(
                    `SELECT count(*) FILTER (WHERE total IS NULL) AS "withoutTotal",
                        count(*) FILTER (WHERE total <> "subTotal" + "surchargeTotal" + shipping
                            OR "totalWithTax" <> "subTotalWithTax" + "surchargeTotalWithTax" + "shippingWithTax") AS "mismatch"
                     FROM "order"`,
                );
                results[`workers${workers}`] = {
                    delay,
                    seconds: result.seconds,
                    msBreakdown: result.msBreakdown,
                    previewEstimate: Math.round(preview.estimatedSeconds * 10) / 10,
                    previewReadOnlyPass: preview.result.seconds,
                    estimateError: Math.round((preview.estimatedSeconds / result.seconds - 1) * 100) + '%',
                    differences: result.differenceSurcharges,
                    violations: result.violationOrders.length,
                    check,
                };
            }
            await clear();
            console.log(JSON.stringify(results, null, 2));
            if (process.env.BENCH_OUTPUT) {
                fs.writeFileSync(process.env.BENCH_OUTPUT, JSON.stringify(results, null, 2));
            }
        },
        60 * 60 * 1000,
    );
});

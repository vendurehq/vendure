/* eslint-disable no-console */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    DefaultLogger,
    EntityMetadataModifier,
    LogLevel,
    mergeConfig,
    Order,
    ProductVariant,
    TransactionalConnection,
    UuidIdStrategy,
} from '@vendure/core';
import { backfillOrderPricingSnapshot, previewOrderPricingBackfill } from '@vendure/core/upgrade';
import { createTestEnvironment } from '@vendure/testing';
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { cancelOrderDocument } from './graphql/shared-definitions';
import { addItemToOrderDocument } from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

/**
 * A synthetic benchmark of the v4 order pricing backfill (OSS-1833, OSS-1834) on Postgres, MySQL
 * or MariaDB, not in CI.
 * It places a few template orders (plain, two lines, a cancellation with no CancellationLine row
 * as on 3.8, a v3.9 CancellationLine row), clones them by SQL into BENCH_ORDERS v3-shaped
 * orders, and times the backfill with 1 and 4 workers, and the preview's estimate.
 *
 * DB=postgres BENCH_ORDERS=100000 BENCH_CONTAINER=<name> BENCH_LATENCY_MS=1 \
 *   BENCH_OUTPUT=/tmp/backfill-bench.json bun run bench order-pricing-backfill
 *
 * BENCH_WORKERS (default `1,4`) lists the worker counts to time. BENCH_UUIDS=1 uses UuidIdStrategy
 * (Postgres only: the copies get their IDs from `gen_random_uuid()`). BENCH_KEEP=1 keeps the backfilled
 * orders of the last run, and times the query that finds an order without a snapshot on them. With BENCH_CONTAINER, the latency
 * is added with `tc netem` on the host side of the
 * container's veth (needs passwordless sudo for tc), so each round trip takes that much longer.
 */
const isPostgres = process.env.DB === 'postgres';
const isMysql = process.env.DB === 'mysql' || process.env.DB === 'mariadb';
const totalOrders = Number(process.env.BENCH_ORDERS ?? 100_000);
const latencyMs = Number(process.env.BENCH_LATENCY_MS ?? 1);
const container = process.env.BENCH_CONTAINER ?? process.env.BENCH_PG_CONTAINER;
const uuids = !!process.env.BENCH_UUIDS;
const workerCounts = (process.env.BENCH_WORKERS ?? '1,4').split(',').map(Number);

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

describe.skipIf((!isPostgres && !isMysql) || (uuids && !isPostgres))(
    'Order pricing backfill benchmark',
    () => {
        const { server, shopClient, adminClient } = createTestEnvironment(
            mergeConfig(testConfig(), {
                logger: new DefaultLogger({ level: LogLevel.Error }),
                paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
                entityOptions: {
                    metadataModifiers: [nullableOrderTotals],
                    ...(uuids ? { entityIdStrategy: new UuidIdStrategy() } : {}),
                },
                dbConnectionOptions: { extra: isPostgres ? { max: 12 } : { connectionLimit: 12 } } as any,
            }),
        );
        let ds: DataSource;
        let templateIds: string[] = [];
        /** The fixture's first variants (`T_1` to `T_5` with integer IDs). */
        let variantIds: string[] = [];
        const gqlId = (id: unknown) => (uuids ? String(id) : `T_${String(id)}`);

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
            const skus = ['L2201308', 'L2201508', 'L2201316', 'L2201516', 'C24F390'];
            const variants = await ds
                .getRepository(ProductVariant)
                .find({ where: skus.map(sku => ({ sku })) });
            variantIds = skus.map(sku => gqlId(variants.find(v => v.sku === sku)?.id));
            templateIds = await placeTemplates();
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
            const id = uuids ? order.id : order.id.replace('T_', '');
            const [line] = await ds.query(
                `SELECT id FROM order_line WHERE ${e('orderId')} = ${p(0)} ORDER BY id`,
                [id],
            );
            return { id, lineId: line.id };
        }

        async function cancelOne(order: { id: string; lineId: string }) {
            await adminClient.query(cancelOrderDocument, {
                input: {
                    orderId: gqlId(order.id),
                    lines: [{ orderLineId: gqlId(order.lineId), quantity: 1 }],
                },
            });
        }

        async function placeTemplates(): Promise<string[]> {
            const [v1, v2, v3, v4, v5] = variantIds;
            const plain = await place([[v1, 2]]);
            const twoLines = await place([
                [v2, 1],
                [v3, 3],
            ]);
            const v38 = await place([[v4, 3]]);
            await cancelOne(v38);
            // As on 3.8: the line was reduced, and no CancellationLine row was written.
            await ds.query(
                `DELETE FROM order_line_reference WHERE discriminator = 'CancellationLine' AND ${e('orderLineId')} = ${p(0)}`,
                [v38.lineId],
            );
            const v39 = await place([[v5, 4]]);
            await cancelOne(v39);
            await ds.query(
                `UPDATE order_line_reference SET ${e('linePrice')} = NULL, ${e('linePriceWithTax')} = NULL, adjustments = NULL,
                charges = NULL, ${e('taxLines')} = NULL WHERE discriminator = 'CancellationLine' AND ${e('orderLineId')} = ${p(0)}`,
                [v39.lineId],
            );
            return [plain.id, twoLines.id, v38.id, v39.id];
        }

        const e = (name: string) => ds.driver.escape(name);
        const p = (index: number) => ds.driver.createParameter('p', index);

        async function columnsOf(table: string): Promise<string[]> {
            const rows = await ds.query(
                `SELECT column_name AS ${e('name')} FROM information_schema.columns
             WHERE table_schema = ${isPostgres ? 'current_schema()' : 'DATABASE()'} AND table_name = ${p(0)}
               AND column_name <> 'id'
             ORDER BY ordinal_position`,
                [table],
            );
            return rows.map((r: any) => r.name);
        }

        async function maxId(table: string): Promise<number> {
            const [row] = await ds.query(`SELECT MAX(id) AS ${e('max')} FROM ${e(table)}`);
            return Number(row?.max ?? 0);
        }

        /**
         * A table of new IDs for the rows of `source`: `nid` from the table's highest ID up, with the
         * template row's ID (`tid`) and the new order's ID (`norder`).
         */
        async function mapping(name: string, table: string, select: string) {
            const nid = uuids
                ? 'gen_random_uuid()'
                : `${await maxId(table)} + ROW_NUMBER() OVER (ORDER BY ${e('norder')}, ${e('tid')})`;
            await ds.query(
                `CREATE TABLE ${name} AS SELECT ${nid} AS ${e('nid')},
                ${e('tid')}, ${e('norder')} FROM (${select}) q`,
            );
            await ds.query(`CREATE INDEX ${e(`idx_${name}`)} ON ${name} (${e('tid')}, ${e('norder')})`);
        }

        /** Clones the templates into `copies` v3-shaped orders each: no stored `total`. */
        async function generate(copies: number) {
            const list = (cols: string[], map: Record<string, string> = {}, alias = 'x') =>
                cols.map(c => map[c] ?? `${alias}.${e(c)}`).join(', ');
            await ds.query('DROP TABLE IF EXISTS m_digit, m_copy, m_order, m_shipping, m_line');
            await ds.query(`CREATE TABLE m_digit (d INT)`);
            await ds.query(`INSERT INTO m_digit (d) VALUES (0), (1), (2), (3), (4), (5), (6), (7), (8), (9)`);
            await ds.query(
                `CREATE TABLE m_copy AS SELECT a.d + 10 * b.d + 100 * c.d + 1000 * d.d + 10000 * f.d + 100000 * g.d + 1 AS g
             FROM m_digit a, m_digit b, m_digit c, m_digit d, m_digit f, m_digit g`,
            );
            await ds.query(`DELETE FROM m_copy WHERE g > ${copies}`);
            const concat = (a: string, b: string) => (isPostgres ? `${a} || ${b}` : `CONCAT(${a}, ${b})`);
            // `norder` is the copy's number here; the orders get theirs from `nid`.
            await mapping(
                'm_order',
                'order',
                `SELECT o.id AS ${e('tid')}, c.g AS ${e('norder')} FROM ${e('order')} o, m_copy c
             WHERE o.id IN (${templateIds.map(id => `'${id}'`).join(', ')})`,
            );
            const orderCols = await columnsOf('order');
            await ds.query(
                `INSERT INTO ${e('order')} (id, ${orderCols.map(e).join(', ')})
             SELECT m.nid, ${list(orderCols, {
                 code: concat('x.code', concat(`'-'`, 'm.norder')),
                 total: 'NULL',
                 totalWithTax: 'NULL',
             })} FROM m_order m JOIN ${e('order')} x ON x.id = m.tid`,
            );
            await mapping(
                'm_shipping',
                'shipping_line',
                `SELECT s.id AS ${e('tid')}, m.nid AS ${e('norder')} FROM shipping_line s
             JOIN m_order m ON s.${e('orderId')} = m.tid`,
            );
            const shippingCols = await columnsOf('shipping_line');
            await ds.query(
                `INSERT INTO shipping_line (id, ${shippingCols.map(e).join(', ')})
             SELECT m.nid, ${list(shippingCols, { orderId: 'm.norder' })}
             FROM m_shipping m JOIN shipping_line x ON x.id = m.tid`,
            );
            await mapping(
                'm_line',
                'order_line',
                `SELECT l.id AS ${e('tid')}, m.nid AS ${e('norder')} FROM order_line l
             JOIN m_order m ON l.${e('orderId')} = m.tid`,
            );
            const lineCols = await columnsOf('order_line');
            await ds.query(
                `INSERT INTO order_line (id, ${lineCols.map(e).join(', ')})
             SELECT m.nid, ${list(lineCols, { orderId: 'm.norder', shippingLineId: 's.nid' })}
             FROM m_line m JOIN order_line x ON x.id = m.tid
             LEFT JOIN m_shipping s ON s.tid = x.${e('shippingLineId')} AND s.norder = m.norder`,
            );
            const refCols = await columnsOf('order_line_reference');
            await ds.query(
                `INSERT INTO order_line_reference (${refCols.map(e).join(', ')})
             SELECT ${list(refCols, { orderLineId: 'm.nid' })}
             FROM m_line m JOIN order_line_reference x ON x.${e('orderLineId')} = m.tid
             WHERE x.discriminator = 'CancellationLine'`,
            );
            const historyCols = await columnsOf('history_entry');
            await ds.query(
                `INSERT INTO history_entry (${historyCols.map(e).join(', ')})
             SELECT ${list(historyCols, { orderId: 'm.nid' })}
             FROM m_order m JOIN history_entry x ON x.${e('orderId')} = m.tid`,
            );
            await ds.query('DROP TABLE m_digit, m_copy, m_order, m_shipping, m_line');
            if (isPostgres && !uuids) {
                for (const table of ['order', 'shipping_line', 'order_line']) {
                    await ds.query(
                        `SELECT setval(pg_get_serial_sequence('${e(table)}', 'id'), (SELECT MAX(id) FROM ${e(table)}))`,
                    );
                }
            }
            if (isPostgres) {
                await ds.query('ANALYZE');
            } else {
                await ds.query(
                    `ANALYZE TABLE ${e('order')}, order_line, shipping_line, order_line_reference, history_entry`,
                );
            }
        }

        async function clear() {
            await ds.query(
                `DELETE FROM ${e('order')} WHERE id NOT IN (${templateIds.map((_, i) => p(i)).join(', ')})`,
                templateIds,
            );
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
                for (const workers of workerCounts) {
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
                        `SELECT SUM(CASE WHEN total IS NULL THEN 1 ELSE 0 END) AS ${e('withoutTotal')},
                        SUM(CASE WHEN total <> ${e('subTotal')} + ${e('surchargeTotal')} + shipping
                            OR ${e('totalWithTax')} <> ${e('subTotalWithTax')} + ${e('surchargeTotalWithTax')} + ${e('shippingWithTax')}
                            THEN 1 ELSE 0 END) AS ${e('mismatch')}
                     FROM ${e('order')}`,
                    );
                    expect([Number(check.withoutTotal), Number(check.mismatch)]).toEqual([0, 0]);
                    results[`workers${workers}`] = {
                        delay,
                        seconds: result.seconds,
                        msBreakdown: result.msBreakdown,
                        previewEstimate: Math.round(preview.estimatedSeconds * 10) / 10,
                        previewReadOnlyPass: preview.result.seconds,
                        estimateError:
                            Math.round((preview.estimatedSeconds / result.seconds - 1) * 100) + '%',
                        differences: result.differenceSurcharges,
                        violations: result.violationOrders.length,
                        check,
                    };
                }
                if (process.env.BENCH_KEEP) {
                    const s = Date.now();
                    await ds.query(`SELECT 1 FROM ${e('order')} WHERE total IS NULL LIMIT 1`);
                    results.unconvertedOrderQueryMs = Date.now() - s;
                } else {
                    await clear();
                }
                console.log(JSON.stringify(results, null, 2));
                if (process.env.BENCH_OUTPUT) {
                    fs.writeFileSync(process.env.BENCH_OUTPUT, JSON.stringify(results, null, 2));
                }
            },
            60 * 60 * 1000,
        );
    },
);

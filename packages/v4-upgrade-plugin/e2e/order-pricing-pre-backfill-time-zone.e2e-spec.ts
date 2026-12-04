/* eslint-disable @typescript-eslint/no-non-null-assertion */
// Node runs in a zone ahead of UTC, and the database session (below) in one behind it, so
// neither side's wall time equals the UTC mark. The imports are hoisted above this line, but Node
// reads TZ again whenever it's assigned; the first test checks that the offset took effect.
process.env.TZ = 'Asia/Tokyo';

import { mergeConfig, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'node:path';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { testSuccessfulPaymentMethod } from '../../core/e2e/fixtures/test-payment-methods';
import { addItemToOrderDocument, setCustomerDocument } from '../../core/e2e/graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from '../../core/e2e/utils/test-order-utils';
import { preBackfillOrderPricingSnapshot, V4UpgradePlugin } from '../index';

// OSS-1836: on Postgres, `updatedAt` is a `timestamp` column that holds the session's wall time.
// The high-water mark is a UTC instant, so the pre-backfill must compare the two in the session's
// zone, or a non-UTC database skips (or redoes) orders changed since the last run.
// MySQL and MariaDB have no per-pool session zone setting in TypeORM; the gate covers them by
// running the main pre-backfill suite against servers in a non-UTC zone.
const SESSION_TIME_ZONE = 'America/New_York';

describe.skipIf(process.env.DB !== 'postgres')('preBackfillOrderPricingSnapshot() in a non-UTC zone', () => {
    const { server, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            dbConnectionOptions: { extra: { options: `-c timezone=${SESSION_TIME_ZONE}` } },
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            plugins: [V4UpgradePlugin],
        }),
    );
    let dataSource: DataSource;
    const orderIds: string[] = [];

    const db = (id: string) => id.replace(/^T_/, '');
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

    async function placeOrder(email: string, productVariantId: string) {
        await shopClient.asAnonymousUser();
        await shopClient.query(addItemToOrderDocument, { productVariantId, quantity: 1 });
        await shopClient.query(setCustomerDocument, {
            input: { emailAddress: email, firstName: 'Time', lastName: 'Zone' },
        });
        const id = (await proceedToArrangingPayment(shopClient)) as string;
        await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        return id;
    }

    async function preBackfill() {
        const queryRunner = dataSource.createQueryRunner();
        try {
            return await preBackfillOrderPricingSnapshot(queryRunner, { highWaterMarkMarginMs: 0 });
        } finally {
            await queryRunner.release();
        }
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
        dataSource = server.app.get(TransactionalConnection).rawConnection;
        orderIds.push(await placeOrder('first@test.com', 'T_1'));
        orderIds.push(await placeOrder('second@test.com', 'T_2'));
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('runs with the session and Node in zones other than UTC', async () => {
        const [{ TimeZone }] = await dataSource.query('SHOW TimeZone');
        expect(TimeZone).toBe(SESSION_TIME_ZONE);
        expect(new Date(0).getTimezoneOffset()).toBe(-9 * 60);
    });

    it('redoes exactly the orders changed since the last run', async () => {
        // The mark of this run lies after every write so far: a second later, with no margin.
        await sleep(1100);
        const first = await preBackfill();
        expect(first.orders).toBe(2);
        await sleep(1100);

        // A raw UPDATE moves updatedAt to the session's CURRENT_TIMESTAMP, as a 3.x write does.
        await dataSource
            .createQueryBuilder()
            .update('Order')
            .set({ subTotal: () => '"subTotal" + 1' })
            .where('id = :id', { id: db(orderIds[1]) })
            .execute();

        const second = await preBackfill();
        expect(second.ordersChangedSinceMark).toBe(1);
        expect(second.orders).toBe(1);
    });
});

import { TZDate } from '@date-fns/tz';
import { CurrencyCode, LanguageCode, OrderType } from '@vendure/common/lib/generated-types';
import { ChannelService, mergeConfig, Order, RequestContext, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import { addDays } from 'date-fns';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../../e2e-common/test-config.js';
import { DashboardPlugin } from '../dashboard.plugin.js';
import { DashboardMetricType } from '../types.js';
import { MetricsService } from './metrics.service.js';

describe('Dashboard order metrics', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DashboardPlugin],
        }),
    );
    let ctx: RequestContext;
    let metricsService: MetricsService;

    beforeAll(async () => {
        await server.init({
            initialData: {
                defaultLanguage: LanguageCode.en,
                defaultZone: 'Europe/London',
                countries: [],
                taxRates: [],
                paymentMethods: [],
                shippingMethods: [],
                collections: [],
            },
        });
        const channel = await server.app.get(ChannelService).getDefaultChannel();
        ctx = new RequestContext({
            apiType: 'admin',
            authorizedAsOwnerOnly: false,
            channel,
            isAuthorized: true,
        });
        metricsService = server.app.get(MetricsService);

        await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Order)
            .save([
                createOrder('metrics-1', channel, new Date('2026-07-15T12:00:00Z'), 1000, 200),
                createOrder('metrics-2', channel, new Date('2026-07-15T14:00:00Z'), 3000, 0),
                createOrder('late-local', channel, new Date('2026-07-16T02:00:00Z'), 0, 0),
                createOrder('metrics-3', channel, new Date('2026-07-16T12:00:00Z'), 500, 100),
            ]);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    // #3648 — order metrics must aggregate every order and preserve calendar days across DB drivers
    it('returns database aggregates keyed to the correct calendar days', async () => {
        const result = await metricsService.getMetrics(ctx, {
            timeZone: 'UTC',
            startDate: '2026-07-14T00:00:00Z',
            endDate: '2026-07-16T23:59:59.999Z',
            types: [
                DashboardMetricType.OrderCount,
                DashboardMetricType.OrderTotal,
                DashboardMetricType.AverageOrderValue,
            ],
        });

        expect(result.find(metric => metric.type === DashboardMetricType.OrderCount)?.entries).toEqual([
            expect.objectContaining({ value: 0 }),
            expect.objectContaining({ value: 2 }),
            expect.objectContaining({ value: 2 }),
        ]);
        expect(result.find(metric => metric.type === DashboardMetricType.OrderTotal)?.entries).toEqual([
            expect.objectContaining({ value: 0 }),
            expect.objectContaining({ value: 4200 }),
            expect.objectContaining({ value: 600 }),
        ]);
        expect(result.find(metric => metric.type === DashboardMetricType.AverageOrderValue)?.entries).toEqual(
            [
                expect.objectContaining({ value: 0 }),
                expect.objectContaining({ value: 2100 }),
                expect.objectContaining({ value: 300 }),
            ],
        );
    });
    // #6215 - local calendar days must include orders after UTC midnight.
    it('buckets and labels orders in the requested timezone', async () => {
        const result = await metricsService.getMetrics(ctx, {
            startDate: '2026-07-15T04:00:00Z',
            endDate: '2026-07-16T03:59:59.999Z',
            timeZone: 'America/Santiago',
            types: [DashboardMetricType.OrderCount],
        });
        expect(result[0].entries).toEqual([{ label: '2026-07-15T04:00:00.000Z', value: 3 }]);
    });

    // #6215 - local midnights must follow DST rather than fixed 24-hour offsets.
    it('preserves local midnights across a DST transition', async () => {
        const result = await metricsService.getMetrics(ctx, {
            startDate: '2026-03-07T05:00:00Z',
            endDate: '2026-03-10T03:59:59.999Z',
            timeZone: 'America/New_York',
            types: [DashboardMetricType.OrderCount],
        });
        expect(result[0].entries.map(entry => entry.label)).toEqual([
            '2026-03-07T05:00:00.000Z',
            '2026-03-08T05:00:00.000Z',
            '2026-03-09T04:00:00.000Z',
        ]);
    });

    // #6215 - midnight DST gaps must not move later days to 01:00.
    it.each(['05', '06', '07'])(
        'counts Santiago early orders for ranges starting September %s',
        async day => {
            const repo = server.app.get(TransactionalConnection).rawConnection.getRepository(Order);
            const channel = await server.app.get(ChannelService).getDefaultChannel();
            const orders = await repo.save([
                createOrder('santiago-early-' + day, channel, new Date('2026-09-07T03:30:00Z'), 1200, 0),
            ]);
            try {
                const result = await metricsService.getMetrics(ctx, {
                    startDate: `2026-09-${day}T12:00:00Z`,
                    endDate: '2026-09-08T02:59:59Z',
                    timeZone: 'America/Santiago',
                    types: [DashboardMetricType.OrderCount, DashboardMetricType.OrderTotal],
                });
                expect(result[0].entries.at(-1)).toEqual({ label: '2026-09-07T03:00:00.000Z', value: 1 });
                expect(result[1].entries.at(-1)).toEqual({ label: '2026-09-07T03:00:00.000Z', value: 1200 });
            } finally {
                await repo.delete(orders.map(order => ({ id: order.id })));
            }
        },
    );

    // #6215 - aggregate real orders on both sides of DST and local midnight.
    it.each([
        ['America/New_York', '2030-03-10T05:00:00Z', '2030-03-11T04:00:00Z'],
        ['America/New_York', '2030-11-03T04:00:00Z', '2030-11-04T05:00:00Z'],
        ['Asia/Kathmandu', '2030-06-14T18:15:00Z', '2030-06-15T18:15:00Z'],
    ])('aggregates midnight boundaries in %s starting %s', async (timeZone, start, end) => {
        const repo = server.app.get(TransactionalConnection).rawConnection.getRepository(Order);
        const channel = await server.app.get(ChannelService).getDefaultChannel();
        const first = new Date(start);
        const next = new Date(end);
        const orders = await repo.save([
            createOrder('before-' + start, channel, new Date(+first - 1000), 9000, 0),
            createOrder('start-' + start, channel, first, 1000, 200),
            createOrder('last-' + start, channel, new Date(+next - 1000), 3000, 0),
            createOrder('next-' + start, channel, next, 9000, 0),
        ]);
        try {
            const result = await metricsService.getMetrics(ctx, {
                timeZone,
                startDate: start,
                endDate: new Date(+next - 1000).toISOString(),
                types: [
                    DashboardMetricType.OrderCount,
                    DashboardMetricType.OrderTotal,
                    DashboardMetricType.AverageOrderValue,
                ],
            });
            expect(result.map(metric => metric.entries)).toEqual([
                [{ label: first.toISOString(), value: 2 }],
                [{ label: first.toISOString(), value: 4200 }],
                [{ label: first.toISOString(), value: 2100 }],
            ]);
        } finally {
            await repo.delete(orders.map(order => ({ id: order.id })));
        }
    });

    // #6215 - malformed timezone input must be a user input error.
    it.each(['', 'invalid', 'Mars/Olympus', ' UTC '])('rejects timezone %j', async timeZone => {
        await expect(
            metricsService.getMetrics(ctx, {
                timeZone,
                startDate: '2026-07-15T00:00:00Z',
                endDate: '2026-07-16T00:00:00Z',
                types: [DashboardMetricType.OrderCount],
            }),
        ).rejects.toMatchObject({ extensions: { code: 'USER_INPUT_ERROR' } });
    });

    // #6215 - custom ranges are unrestricted by the dashboard picker.
    it('supports a multi-year custom range without exhausting SQL parameters', async () => {
        const result = await metricsService.getMetrics(ctx, {
            timeZone: 'UTC',
            startDate: '2040-01-01T00:00:00Z',
            endDate: '2050-12-31T23:59:59.999Z',
            types: [DashboardMetricType.OrderCount],
        });
        expect(result[0].entries).toHaveLength(4018);
        expect(result[0].entries.every(entry => entry.value === 0)).toBe(true);
    });

    // #6215 - omitting timeZone retains server-local calendar-day boundaries.
    it.each([undefined, null])('preserves legacy requests with timezone %j', async timeZone => {
        const repo = server.app.get(TransactionalConnection).rawConnection.getRepository(Order);
        const channel = await server.app.get(ChannelService).getDefaultChannel();
        const midnight = new Date(2031, 0, 15);
        const nextMidnight = new Date(2031, 0, 16);
        const orders = await repo.save([
            createOrder('legacy-before', channel, new Date(+midnight - 1000), 9000, 0),
            createOrder('legacy-start', channel, midnight, 1000, 200),
            createOrder('legacy-last', channel, new Date(+nextMidnight - 1000), 3000, 0),
            createOrder('legacy-next', channel, nextMidnight, 9000, 0),
        ]);
        try {
            const result = await metricsService.getMetrics(ctx, {
                timeZone,
                startDate: new Date(2031, 0, 15, 12).toISOString(),
                endDate: new Date(2031, 0, 15, 12).toISOString(),
                types: [DashboardMetricType.OrderCount],
            });
            expect(result[0].entries[0].label).toBe(midnight.toISOString());
            // Legacy grouping is by the database calendar day, even when the server
            // timezone differs. It is intentionally retained for existing clients.
            const key = '2031-01-15';
            const expectedCount = [midnight, new Date(+nextMidnight - 1000)].filter(date =>
                date.toISOString().startsWith(key),
            ).length;
            expect(result[0].entries).toEqual([{ label: midnight.toISOString(), value: expectedCount }]);
        } finally {
            await repo.delete(orders.map(order => ({ id: order.id })));
        }
    });
    // #6215 - every local day, especially either side of a batch boundary, is counted once.
    it.each([89, 90, 91, 180])('aggregates all three metrics over %i days', async days => {
        const repo = server.app.get(TransactionalConnection).rawConnection.getRepository(Order);
        const channel = await server.app.get(ChannelService).getDefaultChannel();
        const start = new TZDate('2032-01-01T05:00:00Z', 'America/New_York');
        const fixtures: Order[] = [];
        for (let i = 0; i < days; i++) {
            const midnight = addDays(start, i);
            const next = addDays(start, i + 1);
            fixtures.push(createOrder(`batch-${days}-${i}-start`, channel, new Date(+midnight), 1000, 200));
            fixtures.push(createOrder(`batch-${days}-${i}-end`, channel, new Date(+next - 1000), 3000, 0));
        }
        const orders = await repo.save(fixtures);
        try {
            const result = await metricsService.getMetrics(ctx, {
                timeZone: 'America/New_York',
                startDate: new Date(+start).toISOString(),
                endDate: new Date(+addDays(start, days) - 1000).toISOString(),
                types: [
                    DashboardMetricType.OrderCount,
                    DashboardMetricType.OrderTotal,
                    DashboardMetricType.AverageOrderValue,
                ],
            });
            for (const [index, value] of [2, 4200, 2100].entries()) {
                expect(result[index].entries).toEqual(
                    Array.from({ length: days }, (_, i) => ({
                        label: new Date(+addDays(start, i)).toISOString(),
                        value,
                    })),
                );
            }
        } finally {
            await repo.delete(orders.map(order => ({ id: order.id })));
        }
    });

    // #6215 - errors must be translated and serialized by the real GraphQL API.
    it.each(['', 'invalid', 'Mars/Olympus'])(
        'serializes invalid timezone %j through GraphQL',
        async timeZone => {
            await adminClient.asSuperAdmin();
            await expect(
                adminClient.query(
                    gql`
                        query ($timeZone: String) {
                            dashboardMetricSummary(
                                input: {
                                    types: [OrderCount]
                                    startDate: "2026-07-15T00:00:00Z"
                                    endDate: "2026-07-16T00:00:00Z"
                                    timeZone: $timeZone
                                }
                            ) {
                                type
                            }
                        }
                    `,
                    { timeZone },
                ),
            ).rejects.toMatchObject({
                response: {
                    errors: [
                        expect.objectContaining({
                            message: `Invalid metrics timezone: ${timeZone}`,
                            extensions: expect.objectContaining({ code: 'USER_INPUT_ERROR' }),
                        }),
                    ],
                },
            });
        },
    );
});

function createOrder(
    code: string,
    channel: Awaited<ReturnType<ChannelService['getDefaultChannel']>>,
    orderPlacedAt: Date,
    subTotalWithTax: number,
    shippingWithTax: number,
): Order {
    return new Order({
        active: false,
        billingAddress: {},
        channels: [channel],
        code,
        couponCodes: [],
        currencyCode: CurrencyCode.USD,
        customFields: {},
        orderPlacedAt,
        shipping: shippingWithTax,
        shippingAddress: {},
        shippingWithTax,
        state: 'PaymentSettled',
        subTotal: subTotalWithTax,
        subTotalWithTax,
        type: OrderType.Regular,
    });
}

/* eslint-disable no-console */
/**
 * Times what roles and permissions cost as the number of Stores grows, for a global
 * Administrator and for an Administrator of one Store. Each measured call must not grow with the
 * number of Stores: `me` (the scopes), `roles`, `roleAssignments`, `administrators`, the
 * Channel list of the Administrator, and creating a Store.
 *
 * The Stores are seeded with raw inserts which clone the default Channel with its Store, Market
 * and SalesChannel (the Store of a Channel shares its id), not with 3,000 `createChannel` calls.
 * The bench measures at `BENCH_STORES` (default `10,3000`) Stores, `BENCH_REPEATS` times each
 * (default 20), and counts the SQL queries of each call. Run with:
 *
 *   DB=postgres bun run bench -- e2e/role-scale.bench.ts
 *
 * `BENCH_OUT` writes the results as JSON.
 */
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import fs from 'fs';
import path from 'path';
import { Logger as TypeOrmLogger } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql } from './graphql/graphql-admin';
import {
    createAdministratorDocument,
    createChannelDocument,
    createRoleDocument,
} from './graphql/shared-definitions';
import { globalScope, storeScope } from './utils/role-scope';

const STORE_COUNTS = (process.env.BENCH_STORES ?? '10,3000').split(',').map(Number);
const REPEATS = Number(process.env.BENCH_REPEATS ?? 20);
const ROLE_COUNT = Number(process.env.BENCH_ROLES ?? 30);

function percentile(values: number[], p: number): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.round((p / 100) * (sorted.length - 1)))];
}

interface Result {
    stores: number;
    actor: string;
    call: string;
    p50: number;
    p95: number;
    queries: number;
}

describe('Role scale bench', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    const results: Result[] = [];
    let storeCount = 1;
    let queryCount = 0;
    let storeAdminChannelToken: string;
    const storeAdmin = { emailAddress: 'scale-store@test.com', password: 'test' };

    async function seedStores(target: number) {
        const dataSource = server.app.get(TransactionalConnection).rawConnection;
        // Raw rows by table name, which no entity guard sees: a Store cannot be written on its own
        const rowOf = async (table: string, where: string, value: string | number) => {
            const [row] = await dataSource.query(
                `SELECT * FROM ${dataSource.driver.escape(table)} WHERE ${dataSource.driver.escape(where)} = ${
                    typeof value === 'number' ? value : `'${value}'`
                }`,
            );
            const { id: _id, ...rest } = row;
            return rest as Record<string, unknown>;
        };
        const insert = (table: string, rows: Array<Record<string, unknown>>) =>
            dataSource.createQueryBuilder().insert().into(table).values(rows).callListeners(false).execute();
        const templateChannel = await rowOf('channel', 'code', '__default_channel__');
        const [{ id: templateId }] = await dataSource.query(
            `SELECT ${dataSource.driver.escape('id')} FROM ${dataSource.driver.escape('channel')} WHERE ${dataSource.driver.escape('code')} = '__default_channel__'`,
        );
        const templateStore = await rowOf('store', 'id', templateId);
        const templateMarket = await rowOf('market', 'storeId', templateId);
        const templateSales = await rowOf('sales_channel', 'storeId', templateId);
        const BATCH = 100;
        while (storeCount < target) {
            const n = Math.min(BATCH, target - storeCount);
            const codes = Array.from({ length: n }, (_, i) => `bench-${storeCount + i}`);
            await insert(
                'channel',
                codes.map(code => ({ ...templateChannel, code, token: `${code}-token` })),
            );
            const channelRows: Array<{ id: number; code: string }> = await dataSource
                .createQueryBuilder()
                .select(['c.id as id', 'c.code as code'])
                .from('channel', 'c')
                .where('c.code IN (:...codes)', { codes })
                .getRawMany();
            const idOf = new Map(channelRows.map(r => [r.code, r.id]));
            await insert(
                'store',
                codes.map(code => ({ ...templateStore, id: idOf.get(code), code })),
            );
            await insert(
                'market',
                codes.map(code => ({ ...templateMarket, storeId: idOf.get(code) })),
            );
            await insert(
                'sales_channel',
                codes.map(code => ({ ...templateSales, storeId: idOf.get(code), token: `${code}-token` })),
            );
            storeCount += n;
        }
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        const { createChannel } = await adminClient.query(createChannelDocument, {
            input: {
                code: 'scale-store',
                token: 'scale-store-token',
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
        });
        const store = createChannel as { id: string; token: string };
        storeAdminChannelToken = store.token;
        storeCount = 2;
        const roleIds: string[] = [];
        for (let i = 0; i < ROLE_COUNT; i++) {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: `scale-role-${i}`,
                    description: '',
                    permissions: [Permission.ReadOrder, Permission.ReadAdministrator, Permission.ReadRole],
                },
            });
            roleIds.push(createRole.id);
        }
        // The Store admin holds the first role in their Store, and the rest of the Roles exist
        // at global scope, as assignments of other Administrators
        await adminClient.query(createAdministratorDocument, {
            input: {
                ...storeAdmin,
                firstName: 'Scale',
                lastName: 'Store',
                roleAssignments: [{ roleId: roleIds[0], scope: storeScope(store.id) }],
            },
        });
        for (let i = 1; i < ROLE_COUNT; i++) {
            await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: `scale-${i}@test.com`,
                    password: 'test',
                    firstName: 'Scale',
                    lastName: String(i),
                    roleAssignments: [
                        { roleId: roleIds[i], scope: i % 2 ? globalScope : storeScope(store.id) },
                    ],
                },
            });
        }
        const counter = new Proxy({} as TypeOrmLogger, {
            get: (_target, prop) => (prop === 'logQuery' ? () => queryCount++ : () => undefined),
        });
        (server.app.get(TransactionalConnection).rawConnection as any).logger = counter;
    }, TEST_SETUP_TIMEOUT_MS * 4);

    afterAll(async () => {
        if (process.env.BENCH_OUT) {
            fs.writeFileSync(process.env.BENCH_OUT, JSON.stringify(results, null, 2));
        }
        console.table(results);
        await server.destroy();
    });

    async function measure(actor: string, call: string, fn: () => Promise<unknown>) {
        await fn();
        const times: number[] = [];
        let queries = 0;
        for (let i = 0; i < REPEATS; i++) {
            const before = queryCount;
            const start = performance.now();
            await fn();
            times.push(performance.now() - start);
            queries = queryCount - before;
        }
        results.push({
            stores: storeCount,
            actor,
            call,
            p50: Number(percentile(times, 50).toFixed(1)),
            p95: Number(percentile(times, 95).toFixed(1)),
            queries,
        });
    }

    for (const count of STORE_COUNTS) {
        it(
            `${count} Stores`,
            async () => {
                await seedStores(count);

                for (const actor of ['global', 'store']) {
                    if (actor === 'global') {
                        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                        await adminClient.asSuperAdmin();
                    } else {
                        adminClient.setChannelToken(storeAdminChannelToken);
                        await adminClient.asUserWithCredentials(storeAdmin.emailAddress, storeAdmin.password);
                    }
                    await measure(actor, 'me.scopes', () => adminClient.query(ME_SCOPES));
                    await measure(actor, 'roles', () => adminClient.query(ROLES));
                    await measure(actor, 'roleAssignments', () => adminClient.query(ROLE_ASSIGNMENTS));
                    await measure(actor, 'administrators', () => adminClient.query(ADMINISTRATORS));
                    await measure(actor, 'myChannels', () => adminClient.query(MY_CHANNELS));
                }

                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await adminClient.asSuperAdmin();
                let created = 0;
                await measure('global', 'createChannel', async () => {
                    const n = created++;
                    await adminClient.query(createChannelDocument, {
                        input: {
                            code: `bench-created-${count}-${n}`,
                            token: `bench-created-${count}-${n}-token`,
                            defaultLanguageCode: LanguageCode.en,
                            defaultCurrencyCode: CurrencyCode.GBP,
                            pricesIncludeTax: true,
                            defaultShippingZoneId: 'T_1',
                            defaultTaxZoneId: 'T_1',
                        },
                    });
                });
                storeCount += created + 1;
                expect(results.length).toBeGreaterThan(0);
            },
            TEST_SETUP_TIMEOUT_MS * 4,
        );
    }

    it('runs the same queries at every number of Stores', () => {
        const byCall = new Map<string, Set<number>>();
        for (const { actor, call, queries } of results) {
            const key = `${actor} ${call}`;
            byCall.set(key, (byCall.get(key) ?? new Set()).add(queries));
        }
        for (const [call, counts] of byCall) {
            expect(counts.size, `${call} ran ${[...counts].join(', ')} queries`).toBe(1);
        }
    });
});

const ME_SCOPES = graphql(`
    query ScaleMe {
        me {
            id
            scopes {
                global
                stores {
                    storeId
                }
            }
        }
    }
`);

const ROLES = graphql(`
    query ScaleRoles {
        roles(options: { take: 10 }) {
            totalItems
        }
    }
`);

const ROLE_ASSIGNMENTS = graphql(`
    query ScaleRoleAssignments {
        roleAssignments(options: { take: 10 }) {
            totalItems
        }
    }
`);

const ADMINISTRATORS = graphql(`
    query ScaleAdministrators {
        administrators(options: { take: 10 }) {
            totalItems
        }
    }
`);

const MY_CHANNELS = graphql(`
    query ScaleMyChannels {
        myChannels(options: { take: 10 }) {
            totalItems
        }
    }
`);

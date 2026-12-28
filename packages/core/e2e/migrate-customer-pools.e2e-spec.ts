/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { Customer, CustomerGroup, CustomerPool, CustomerStore, Store } from '@vendure/core';
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import {
    assertCustomerPoolsMigrated,
    assertNoCustomersWithoutPoolToSynchronize,
    runCustomerPoolsMigration,
} from '@vendure/core/dist/migration-utils/v4_0_customer_pools';
import { SplitStopPoint } from '@vendure/core/dist/migration-utils/v4_0_customer_pools_split';
import {
    CustomerPoolsMigrationResult,
    CustomerSplit,
    migrateCustomersToPools,
    V3Channel,
} from '@vendure/core/upgrade';
import { E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { QueryRunner, Table } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    DEFAULT,
    FixtureDefinition,
    fixturePools,
    LoadedFixture,
    loadFixture,
    touchpoints,
    v3ChannelFixtures,
} from './fixtures/v3-channels';
import { CustomerPoolsMigrationRunner, signInMatrix } from './fixtures/v3-channels/customer-pools-migration';
import { fixtureLoginDocument } from './fixtures/v3-channels/fixture-definitions';
import { V3ChannelEntity } from './fixtures/v3-channels/v3-channel-tables';
import {
    addItemToOrderDocument,
    getActiveCustomerDocument,
    requestPasswordResetDocument,
} from './graphql/shop-definitions';

/**
 * The customer pools migration of a v3 database, on the v3 multi-channel fixtures. Each test
 * removes the poolId columns to get the v3 schema, runs the generated v4 schema migration, and then
 * migrateCustomersToPools().
 */
describe('migrateCustomersToPools', () => {
    const config = testConfig();
    const migrationsDir = (name: string) =>
        path.join(__dirname, '__data__', `migrate-customer-pools-${name}-${process.env.DB ?? 'sqljs'}`);

    // The default case and the "who can sign in where" rehearsal: a v3 database keeps one customer
    // base (or the pools which the fixture declares), and every Customer signs in on the same
    // Channels as before, as the same Customer.
    describe.each(v3ChannelFixtures)('$name', fixture => {
        let loaded: LoadedFixture;
        let runner: CustomerPoolsMigrationRunner;

        beforeAll(async () => {
            loaded = await loadFixture(fixture, config);
            runner = new CustomerPoolsMigrationRunner(loaded, migrationsDir(fixture.name));
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await loaded?.server.destroy();
            await runner?.cleanUp();
        });

        it('migrates every Customer to its pool, and everyone signs in where they did before', async () => {
            const { ds } = runner;
            const emailAddresses = [...new Set((fixture.customers ?? []).map(c => c.emailAddress))];
            const before = await signInMatrix(loaded, emailAddresses);
            const customersBefore = await ds.getRepository(Customer).find({ withDeleted: true });
            const groupCount = await ds.getRepository(CustomerGroup).count();
            expect(customersBefore.length).toBeGreaterThan(0);

            await runner.toV3Shape();
            await runner.withQueryRunner(qr =>
                expect(assertCustomerPoolsMigrated(qr)).rejects.toThrow('poolId'),
            );
            await runner.withQueryRunner(qr =>
                expect(assertNoCustomersWithoutPoolToSynchronize(qr)).rejects.toThrow('synchronize to false'),
            );
            expect(await runner.runSchemaMigration()).toContain('migrateCustomersToPools()');
            // The schema migration adds the columns nullable, so the rows have no pool yet
            await runner.withQueryRunner(qr =>
                expect(assertCustomerPoolsMigrated(qr)).rejects.toThrow('have no CustomerPool'),
            );

            const poolForChannel = fixturePools(fixture);
            const result = await runner.migrateCustomersToPools(poolForChannel && { poolForChannel });
            expect(result.assigned).toEqual({
                customer: customersBefore.length,
                customer_group: groupCount,
            });
            expect(result.split).toBe(0);
            expect(result.customerGroupsSpanningPools).toEqual([]);
            // No Customer is created or removed, and each keeps the pool it had
            const customersAfter = await ds.getRepository(Customer).find({ withDeleted: true });
            const poolOf = (c: Customer) => `${c.id} ${c.emailAddress} ${c.poolId}`;
            expect(customersAfter.map(poolOf).sort()).toEqual(customersBefore.map(poolOf).sort());
            await runner.withQueryRunner(async qr => {
                for (const entity of [Customer, CustomerGroup]) {
                    const table = (await qr.getTable(ds.getMetadata(entity).tablePath))!;
                    expect(table.findColumnByName('poolId')!.isNullable).toBe(false);
                }
                await assertCustomerPoolsMigrated(qr);
            });

            expect(await signInMatrix(loaded, emailAddresses)).toEqual(before);

            // A second run finds nothing to do
            const rerun = await runner.migrateCustomersToPools(poolForChannel && { poolForChannel });
            expect(rerun.assigned).toEqual({ customer: 0, customer_group: 0 });
        });
    });

    // A Customer who shops on several Channels of different pools is split, one Customer per pool.
    // With "resume", a first run stops part-way, outside a transaction (as on MySQL and MariaDB,
    // where the DDL of the migration commits it), and a second run completes it.
    describe.each([{ resume: false }, { resume: true }])(
        'split by Channel (resume: $resume)',
        ({ resume }) => {
            const fixture: FixtureDefinition = {
                ...touchpoints,
                name: resume ? 'pool_resume' : 'pool_split',
                config: {
                    customFields: {
                        Customer: [
                            // A list relation custom field, stored in a join table
                            {
                                name: 'favouriteChannels',
                                type: 'relation',
                                entity: V3ChannelEntity,
                                graphQLType: 'V3FixtureChannel',
                                list: true,
                            },
                            // Stored on the Customer's membership row of each Channel
                            { name: 'loyaltyTier', type: 'string', scope: 'store' },
                            // JSON columns, which the copy must keep as they are
                            {
                                name: 'profile',
                                type: 'struct',
                                fields: [
                                    { name: 'nickname', type: 'string' },
                                    { name: 'score', type: 'int' },
                                ],
                            },
                            {
                                name: 'badges',
                                type: 'struct',
                                list: true,
                                fields: [{ name: 'label', type: 'string' }],
                            },
                        ],
                    },
                },
                customers: [
                    { emailAddress: 'ann@example.com', channel: 'web' },
                    { emailAddress: 'bea@example.com', channel: 'web' },
                    { emailAddress: 'carl@example.com', channel: 'app' },
                    { emailAddress: 'dora@example.com', channel: 'app' },
                    { emailAddress: 'eve@example.com', channel: 'web' },
                ],
                customerGroups: [
                    {
                        name: 'Newsletter',
                        members: [
                            { channel: 'web', emailAddress: 'ann@example.com' },
                            { channel: 'web', emailAddress: 'bea@example.com' },
                            { channel: 'app', emailAddress: 'carl@example.com' },
                            { channel: 'app', emailAddress: 'dora@example.com' },
                        ],
                    },
                ],
            };
            // One pool per Channel
            const poolForChannel = (channel: V3Channel) =>
                channel.code === V3_DEFAULT_CHANNEL_CODE ? 'default' : channel.code;
            let loaded: LoadedFixture;
            let runner: CustomerPoolsMigrationRunner;
            let dryRun: CustomerPoolsMigrationResult;
            let result: CustomerPoolsMigrationResult;
            let splits: CustomerSplit[] = [];
            const id = (code: string) => loaded.channels[code].id.replace(/^T_/, '');
            const profile = { nickname: 'Annie', score: 7 };
            const badges = [{ label: 'early' }, { label: 'loyal "fan"' }];

            beforeAll(async () => {
                loaded = await loadFixture(fixture, config);
                runner = new CustomerPoolsMigrationRunner(loaded, migrationsDir(fixture.name));
                await buildSplitData();
                await runner.toV3Shape();
                // v3 made every Customer a member of the default Channel. One inserted straight into
                // the database has no Channel at all.
                await runner.ds.query(
                    `DELETE FROM ${q('customer_channels_channel')} WHERE ${q('customerId')} IN
                     (SELECT ${q('id')} FROM ${q('customer')} WHERE ${q('emailAddress')} = ${p(1)})`,
                    ['nobody@example.com'],
                );
                await runner.runSchemaMigration();
                // onCustomerSplit records each call here, in the transaction of its step
                await runner.withQueryRunner(qr =>
                    qr.createTable(
                        new Table({
                            name: 'split_callback_log',
                            columns: [{ name: 'copyCustomerId', type: 'varchar', length: '255' }],
                        }),
                    ),
                );
            }, TEST_SETUP_TIMEOUT_MS);

            afterAll(async () => {
                await loaded?.server.destroy();
                await runner?.cleanUp();
            });

            /** Data which the fixture cannot declare. */
            async function buildSplitData() {
                const { adminClient, shopClient } = loaded;
                const { ds } = runner;
                const ann = await customer('ann@example.com');
                // Eve shops on the default Channel and on "web"
                for (const code of [DEFAULT, 'web']) {
                    shopClient.setSalesChannelToken(loaded.channels[code].token);
                    await shopClient.asUserWithCredentials('eve@example.com', 'test');
                    await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
                }
                // A pending password reset of Ann
                shopClient.setSalesChannelToken(loaded.channels.web.token);
                await shopClient.asAnonymousUser();
                await shopClient.query(requestPasswordResetDocument, { identifier: 'ann@example.com' });
                // An address and custom field values of Ann
                await adminClient.asSuperAdmin();
                await adminClient.query(
                    gql`
                        mutation ($id: ID!) {
                            createCustomerAddress(
                                customerId: $id
                                input: { streetLine1: "1 Main St", countryCode: "GB" }
                            ) {
                                id
                            }
                        }
                    `,
                    { id: ann.id },
                );
                await updateAnn(E2E_DEFAULT_SALES_CHANNEL_TOKEN, {
                    favouriteChannelsIds: [loaded.channels.web.id, loaded.channels.app.id],
                    loyaltyTier: 'tier-default',
                    profile,
                    badges,
                });
                await updateAnn(loaded.channels.web.token, { loyaltyTier: 'tier-web' });
                await updateAnn(loaded.channels.app.token, { loyaltyTier: 'tier-app' });
                // A draft Order which an administrator created for Bea on the default Channel. It does
                // not make the default Channel one of Bea's storefronts.
                const { createDraftOrder } = await adminClient.query(gql`
                    mutation {
                        createDraftOrder {
                            id
                        }
                    }
                `);
                await adminClient.query(
                    gql`
                        mutation ($orderId: ID!, $customerId: ID!) {
                            setCustomerForDraftOrder(orderId: $orderId, customerId: $customerId) {
                                ... on Order {
                                    id
                                }
                            }
                        }
                    `,
                    { orderId: createDraftOrder.id, customerId: (await customer('bea@example.com')).id },
                );
                const defaultPool = await ds.getRepository(CustomerPool).findOneByOrFail({ code: 'default' });
                // A Customer without a Channel, and a guest on "app" with Carl's email address
                const [, guestCarl] = await ds.getRepository(Customer).save([
                    new Customer({
                        emailAddress: 'nobody@example.com',
                        firstName: 'No',
                        lastName: 'Channel',
                        poolId: defaultPool.id,
                    }),
                    new Customer({
                        emailAddress: 'Carl@Example.com',
                        firstName: 'Guest',
                        lastName: 'Carl',
                        poolId: defaultPool.id,
                    }),
                ]);
                await ds
                    .getRepository(CustomerStore)
                    .insert({ customerId: guestCarl.id, storeId: id('app') });
                // Two guests with the same email address and creation time, both on "web" and "app"
                const twins = await ds.getRepository(Customer).save(
                    [1, 2].map(
                        n =>
                            new Customer({
                                emailAddress: 'twin@example.com',
                                firstName: `Twin ${n}`,
                                lastName: 'Guest',
                                poolId: defaultPool.id,
                            }),
                    ),
                );
                await ds
                    .getRepository(CustomerStore)
                    .insert(
                        twins.flatMap(twin =>
                            ['web', 'app'].map(code => ({ customerId: twin.id, storeId: id(code) })),
                        ),
                    );
                await ds.getRepository(Customer).update(twins[1].id, { createdAt: twins[0].createdAt });
            }

            async function updateAnn(token: string, customFields: Record<string, unknown>) {
                loaded.adminClient.setSalesChannelToken(token);
                await loaded.adminClient.query(
                    gql`
                        mutation ($id: ID!, $customFields: UpdateCustomerCustomFieldsInput) {
                            updateCustomer(input: { id: $id, customFields: $customFields }) {
                                ... on Customer {
                                    id
                                }
                            }
                        }
                    `,
                    { id: (await customer('ann@example.com')).id, customFields },
                );
                loaded.adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }

            async function customer(emailAddress: string) {
                return runner.ds.getRepository(Customer).findOneByOrFail({ emailAddress });
            }

            async function customerRows(): Promise<
                Array<{ id: number; emailAddress: string; userId: number | null; pool: string | null }>
            > {
                return runner.ds.query(
                    `SELECT c.${q('id')}, c.${q('emailAddress')}, c.${q('userId')}, p.${q('code')} AS ${q('pool')}
                 FROM ${q('customer')} c LEFT JOIN ${q('customer_pool')} p ON p.${q('id')} = c.${q('poolId')}
                 ORDER BY c.${q('id')}`,
                );
            }

            function q(name: string) {
                return runner.ds.driver.escape(name);
            }

            function p(index: number) {
                return runner.ds.options.type === 'postgres' ? `$${index}` : '?';
            }

            async function poolsOf(emailAddress: string) {
                return (await customerRows())
                    .filter(row => row.emailAddress === emailAddress)
                    .map(row => row.pool)
                    .sort();
            }

            async function login(code: string, emailAddress: string) {
                const { shopClient } = loaded;
                shopClient.setSalesChannelToken(loaded.channels[code].token);
                await shopClient.asAnonymousUser();
                const { login: loginResult } = await shopClient.query(fixtureLoginDocument, {
                    username: emailAddress,
                    password: 'test',
                });
                if (!('id' in loginResult)) {
                    throw new Error(`${emailAddress} cannot log in on ${code}: ${loginResult.errorCode}`);
                }
                const { activeCustomer } = await shopClient.query(getActiveCustomerDocument);
                return activeCustomer!.id.replace(/^T_/, '');
            }

            /** Each call, by the id of the copy. The log table shows how often it was called. */
            const recordSplit = async (qr: QueryRunner, split: CustomerSplit) => {
                splits = [...splits.filter(other => other.copyCustomerId !== split.copyCustomerId), split];
                await qr.query(
                    `INSERT INTO ${q('split_callback_log')} (${q('copyCustomerId')}) VALUES (${p(1)})`,
                    [split.copyCustomerId],
                );
            };

            /**
             * Runs the helper and stops it the first time it reaches the point: outside a transaction,
             * or inside a migration's transaction (which MySQL and MariaDB commit at the DDL, so each
             * step there has a transaction of its own).
             */
            async function runUntil(point: SplitStopPoint, { inMigration = false } = {}) {
                const stopForTest = (reached: SplitStopPoint) => {
                    if (reached === point) {
                        throw new Error(`stopped at ${reached}`);
                    }
                };
                const run = (qr: QueryRunner) =>
                    runCustomerPoolsMigration(
                        qr,
                        { poolForChannel, onCustomerSplit: recordSplit },
                        stopForTest,
                    );
                await expect(
                    inMigration ? runner.runInMigration(run) : runner.withQueryRunner(run),
                ).rejects.toThrow(`stopped at ${point}`);
            }

            async function countOf(table: string, column: string, value: unknown) {
                const [{ n }] = await runner.ds.query(
                    `SELECT COUNT(*) AS ${q('n')} FROM ${q(table)} WHERE ${q(column)} = ${p(1)}`,
                    [value],
                );
                return Number(n);
            }

            async function annCopy() {
                return (await customerRows()).find(
                    r => r.emailAddress === 'ann@example.com' && r.pool === 'app',
                );
            }

            // Ann is split first, so each stop below is in Ann's split
            it.skipIf(!resume)(
                'a stop after the User insert rolls the step back, leaving no orphan User',
                async () => {
                    await runUntil('after-user-insert');
                    expect(await poolsOf('ann@example.com')).toEqual(['app', null]);
                    expect((await annCopy())!.userId).toBeNull();
                    expect(await countOf('user', 'identifier', 'ann@example.com')).toBe(1);
                    expect(
                        await runner.ds.query(`SELECT * FROM ${q('v4_customer_pool_split')}`),
                    ).toHaveLength(1);
                },
            );

            it.skipIf(!resume)('refuses to continue a stopped run with other pools', async () => {
                const storePools = async () =>
                    (await runner.ds.getRepository(Store).find({ relations: { pool: true } }))
                        .map(store => `${store.id} ${store.pool.code}`)
                        .sort();
                const before = await storePools();
                await runner.withQueryRunner(qr =>
                    expect(migrateCustomersToPools(qr, { poolForChannel: () => 'everyone' })).rejects.toThrow(
                        'with the same poolForChannel',
                    ),
                );
                expect(await storePools()).toEqual(before);
            });

            it.skipIf(!resume)('a stop after the authentication methods rolls back their step', async () => {
                await runUntil('after-auth-methods');
                const copy = await annCopy();
                expect(copy!.userId).not.toBeNull();
                expect(await countOf('user', 'identifier', 'ann@example.com')).toBe(2);
                expect(await countOf('authentication_method', 'userId', copy!.userId)).toBe(0);
            });

            it.skipIf(!resume)(
                'a stop before the callback has moved the Orders, without calling it',
                async () => {
                    await runUntil('before-callback');
                    expect(splits).toEqual([]);
                    const copy = await annCopy();
                    expect(await countOf('order', 'customerId', copy!.id)).toBe(1);
                    expect(await countOf('authentication_method', 'userId', copy!.userId)).toBe(1);
                },
            );

            it.skipIf(!resume)(
                'a stop inside a migration, after the callback, does not call the callback again',
                async () => {
                    await runUntil('in-channel-memberships', { inMigration: true });
                    // On MySQL and MariaDB the callback's step has committed. Elsewhere the migration
                    // rolled back as a whole, the callback's write included.
                },
            );

            it.skipIf(resume)('a dry run reports the changes and writes nothing', async () => {
                const rowsBefore = await customerRows();
                dryRun = await runner.withQueryRunner(qr =>
                    migrateCustomersToPools(qr, { poolForChannel, dryRun: true }),
                );
                expect(dryRun.dryRun).toBe(true);
                expect(await customerRows()).toEqual(rowsBefore);
                expect(rowsBefore.every(row => row.pool === null)).toBe(true);
                expect(await runner.ds.getRepository(CustomerPool).count()).toBe(1);
            });

            it('splits the Customers whose Channels are in several pools', async () => {
                result = await runner.migrateCustomersToPools({
                    poolForChannel,
                    onCustomerSplit: recordSplit,
                });
                // A stopped run leaves Ann's original without a pool, so this run splits Ann too. The
                // Customers which are not split already have their pools after a stopped run.
                expect(result.split).toBe(4);
                expect(result.copiesCreated).toBe(4);
                if (!resume) {
                    expect({ ...dryRun, dryRun: false }).toEqual(result);
                    expect(result.withoutChannel).toBe(1);
                    expect(result.customersByPool).toEqual({ default: 2, web: 5, app: 6 });
                    expect(result.duplicateEmails.map(d => `${d.pool} ${d.emailAddress}`).sort()).toEqual([
                        'app carl@example.com',
                        'app twin@example.com',
                        'web twin@example.com',
                    ]);
                }
                expect(await runner.ds.getRepository(Customer).count()).toBe(13);
                // Ann has one Order on each of "web" and "app", so the lower Channel id wins
                expect(await poolsOf('ann@example.com')).toEqual(['app', 'web']);
                // Eve placed an Order on the default Channel, which counts as a storefront
                expect(await poolsOf('eve@example.com')).toEqual(['default', 'web']);
                // A draft Order does not make the default Channel one of Bea's storefronts
                expect(await poolsOf('bea@example.com')).toEqual(['web']);
                expect(await poolsOf('carl@example.com')).toEqual(['app']);
                expect(await poolsOf('nobody@example.com')).toEqual(['default']);
                // The helper drops its journal once every split is complete
                expect(await runner.withQueryRunner(qr => qr.hasTable('v4_customer_pool_split'))).toBe(false);
            });

            it('gives each of two originals with the same email address and creation time a copy', async () => {
                expect(await poolsOf('twin@example.com')).toEqual(['app', 'app', 'web', 'web']);
                const twinRows = (await customerRows()).filter(r => r.emailAddress === 'twin@example.com');
                const twinSplits = splits.filter(s =>
                    twinRows.some(r => r.pool === 'web' && String(r.id) === s.originalCustomerId),
                );
                expect(twinSplits.length).toBe(2);
                expect(new Set(twinSplits.map(s => s.copyCustomerId)).size).toBe(2);
                expect(twinSplits.map(s => s.copyCustomerId).sort()).toEqual(
                    twinRows
                        .filter(r => r.pool === 'app')
                        .map(r => String(r.id))
                        .sort(),
                );
            });

            it('creates the pools and moves each Store to the pool of its Channel', async () => {
                expect(result.storesByPool).toEqual({
                    default: [id(DEFAULT)],
                    web: [id('web')],
                    app: [id('app')],
                });
                const stores = await runner.ds.getRepository(Store).find({ relations: { pool: true } });
                expect(stores.map(store => `${store.id} ${store.pool.code}`).sort()).toEqual(
                    [`${id(DEFAULT)} default`, `${id('web')} web`, `${id('app')} app`].sort(),
                );
            });

            it('moves the Orders of the other pool to the copy, and reports each split', async () => {
                const [original, copy] = (await customerRows()).filter(
                    r => r.emailAddress === 'ann@example.com',
                );
                const ordersOf = async (customerId: number) =>
                    (
                        await runner.ds.query(
                            `SELECT ${q('id')} FROM ${q('order')} WHERE ${q('customerId')} = ${p(1)}`,
                            [customerId],
                        )
                    ).map((row: { id: number }) => String(row.id));
                const annSplit = splits.find(s => s.originalCustomerId === String(original.id))!;
                expect(annSplit).toEqual({
                    originalCustomerId: String(original.id),
                    copyCustomerId: String(copy.id),
                    originalUserId: String(original.userId),
                    copyUserId: String(copy.userId),
                    poolId: expect.any(String),
                    poolCode: 'app',
                    movedOrderIds: [expect.any(String)],
                });
                expect(await ordersOf(copy.id)).toEqual(annSplit.movedOrderIds);
                expect((await ordersOf(original.id)).length).toBe(1);
                // The callback runs once per copy, with every moved Order
                const log: Array<{ copyCustomerId: string }> = await runner.ds.query(
                    `SELECT ${q('copyCustomerId')} FROM ${q('split_callback_log')}`,
                );
                expect(log.map(row => String(row.copyCustomerId)).sort()).toEqual(
                    splits.map(split => split.copyCustomerId).sort(),
                );
                expect(splits.map(s => s.poolCode).sort()).toEqual(['app', 'app', 'app', 'web']);
                const eveSplit = splits.find(s => s.poolCode === 'web')!;
                expect(eveSplit.movedOrderIds.length).toBe(1);
            });

            it('the same password signs in on each pool, as a Customer of its own', async () => {
                const [original, copy] = (await customerRows()).filter(
                    r => r.emailAddress === 'ann@example.com',
                );
                expect(await login('web', 'ann@example.com')).toBe(String(original.id));
                expect(await login('app', 'ann@example.com')).toBe(String(copy.id));
                const [eveDefault, eveWeb] = (await customerRows()).filter(
                    r => r.emailAddress === 'eve@example.com',
                );
                expect(await login(DEFAULT, 'eve@example.com')).toBe(String(eveDefault.id));
                expect(await login('web', 'eve@example.com')).toBe(String(eveWeb.id));
            });

            it('a session is anonymous on a Channel of another pool', async () => {
                await login('web', 'ann@example.com');
                loaded.shopClient.setSalesChannelToken(loaded.channels.app.token);
                const { activeCustomer } = await loaded.shopClient.query(getActiveCustomerDocument);
                expect(activeCustomer).toBeNull();
            });

            it('copies addresses and logins, but not pending tokens', async () => {
                const [original, copy] = (await customerRows()).filter(
                    r => r.emailAddress === 'ann@example.com',
                );
                const addressCount = async (customerId: number) =>
                    Number(
                        (
                            await runner.ds.query(
                                `SELECT COUNT(*) AS ${q('n')} FROM ${q('address')} WHERE ${q('customerId')} = ${p(1)}`,
                                [customerId],
                            )
                        )[0].n,
                    );
                expect(await addressCount(original.id)).toBeGreaterThan(0);
                expect(await addressCount(copy.id)).toBe(await addressCount(original.id));
                const tokens = async (userId: number | null) =>
                    (
                        await runner.ds.query(
                            `SELECT ${q('passwordResetToken')}, ${q('verificationToken')}, ${q('identifierChangeToken')}
                         FROM ${q('authentication_method')} WHERE ${q('userId')} = ${p(1)}`,
                            [userId],
                        )
                    )[0];
                expect((await tokens(original.userId)).passwordResetToken).toBeTruthy();
                expect(await tokens(copy.userId)).toEqual({
                    passwordResetToken: null,
                    verificationToken: null,
                    identifierChangeToken: null,
                });
            });

            it('copies list relation custom fields, and keeps the Store-scoped values of each Channel', async () => {
                const annOn = async (code: string) => {
                    loaded.adminClient.setSalesChannelToken(loaded.channels[code].token);
                    const { customers } = await loaded.adminClient.query(gql`
                        query {
                            customers(options: { filter: { emailAddress: { eq: "ann@example.com" } } }) {
                                items {
                                    customFields {
                                        loyaltyTier
                                        favouriteChannels {
                                            code
                                        }
                                        profile {
                                            nickname
                                            score
                                        }
                                        badges {
                                            label
                                        }
                                    }
                                }
                            }
                        }
                    `);
                    loaded.adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                    return customers.items.map((c: any) => ({
                        tier: c.customFields.loyaltyTier,
                        favourites: c.customFields.favouriteChannels
                            .map((ch: { code: string }) => ch.code)
                            .sort(),
                        profile: c.customFields.profile,
                        badges: c.customFields.badges,
                    }));
                };
                expect(await annOn('web')).toEqual([
                    { tier: 'tier-web', favourites: ['app', 'web'], profile, badges },
                ]);
                expect(await annOn('app')).toEqual([
                    { tier: 'tier-app', favourites: ['app', 'web'], profile, badges },
                ]);
            });

            it('keeps a CustomerGroup in the pool of most members, and removes the others', async () => {
                const bea = await customer('bea@example.com');
                expect(result.customerGroupsSpanningPools).toEqual([
                    {
                        customerGroupId: expect.any(String),
                        name: 'Newsletter',
                        pool: 'app',
                        removed: [{ customerId: String(bea.id), pool: 'web' }],
                    },
                ]);
                expect(result.customerGroupsByPool).toEqual({ app: 1 });
                const group = await runner.ds.getRepository(CustomerGroup).findOneOrFail({
                    where: { name: 'Newsletter' },
                    relations: { pool: true, customers: true },
                });
                expect(group.pool!.code).toBe('app');
                // Ann is in the group through her copy in the "app" pool
                const members = await runner.ds.getRepository(Customer).find({
                    where: group.customers.map(c => ({ id: c.id })),
                    relations: { pool: true },
                });
                expect(members.map(c => `${c.emailAddress} ${c.pool!.code}`).sort()).toEqual([
                    'ann@example.com app',
                    'carl@example.com app',
                    'dora@example.com app',
                ]);
            });

            it('a second run changes nothing, and the server accepts the data', async () => {
                const rowsBefore = await customerRows();
                const rerun = await runner.migrateCustomersToPools({ poolForChannel });
                expect(rerun.assigned).toEqual({ customer: 0, customer_group: 0 });
                expect(rerun.split).toBe(0);
                expect(await customerRows()).toEqual(rowsBefore);
                await runner.withQueryRunner(qr => assertCustomerPoolsMigrated(qr));
            });
        },
    );

    // OSS-2097 — with no statistics, as after a restore of a dump, PostgreSQL planned the search for
    // shared email addresses as a nested loop that sorted every Customer again for each Customer
    describe.runIf(process.env.DB === 'postgres')('a large table without statistics', () => {
        let loaded: LoadedFixture;
        let runner: CustomerPoolsMigrationRunner;

        beforeAll(async () => {
            loaded = await loadFixture(touchpoints, config);
            runner = new CustomerPoolsMigrationRunner(loaded, migrationsDir('no-statistics'));
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await loaded?.server.destroy();
            await runner?.cleanUp();
        });

        it('finds the Customers who share an email address in one pass', async () => {
            await runner.toV3Shape();
            await runner.runSchemaMigration();

            const result = await runner.runInMigration(async qr => {
                await qr.query(
                    `INSERT INTO "customer" ("firstName", "lastName", "emailAddress")
                     SELECT 'A', 'B', 'Shopper' || g || '@example.com' FROM generate_series(1, 10000) g
                     UNION ALL SELECT 'A', 'B', 'shopper1@example.com'`,
                );
                await qr.query(`SET LOCAL statement_timeout = '5s'`);
                return migrateCustomersToPools(qr, { dryRun: true });
            });

            const shared = result.duplicateEmails.filter(d => d.emailAddress.startsWith('shopper'));
            expect(shared.map(d => [d.emailAddress, d.customerIds.length])).toEqual([
                ['shopper1@example.com', 2],
            ]);
        });
    });
});

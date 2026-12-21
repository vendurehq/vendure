import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    CustomerPool,
    EventBus,
    ID,
    mergeConfig,
    RequestContext,
    RequestContextService,
    SalesChannel,
    Seller,
    StoreLinkEvent,
    StoreLinkService,
    TransactionalConnection,
} from '@vendure/core';
import { migratePoolScopedEntity } from '@vendure/core/upgrade';
import { createStore, createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { IsNull, QueryRunner, Table } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
    BuyerAccount,
    BuyerAccountStore,
    PoolScopedEntityTestPlugin,
} from './fixtures/test-plugins/pool-scoped-entity-test-plugin';
import { createAdministratorDocument, createRoleDocument } from './graphql/shared-definitions';
import { storeScope } from './utils/role-scope';
import { updateStoreDocument } from './utils/store-catalog-listing';

const buyerAccountNames = gql`
    query BuyerAccountNames {
        buyerAccountNames
    }
`;

const deleteCustomerPool = gql`
    mutation DeletePoolOfBuyerAccounts($id: ID!) {
        deleteCustomerPool(id: $id) {
            result
            message
        }
    }
`;

const JOIN_TABLE = 'buyer_account_channels_channel';
const admins = {
    store: { emailAddress: 'accounts-store@test.com', password: 'test-password' },
    pool: { emailAddress: 'accounts-pool@test.com', password: 'test-password' },
};

describe('Pool-scoped plugin entities with Store links', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), { plugins: [PoolScopedEntityTestPlugin] }),
    );
    const events: StoreLinkEvent[] = [];
    let ctx: RequestContext;
    let firstStoreId: number;
    let secondStoreId: number;
    let otherStoreId: number;
    let defaultPoolId: number;
    let otherPoolId: number;
    let shared: BuyerAccount;
    let unlinked: BuyerAccount;

    const connection = () => server.app.get(TransactionalConnection).rawConnection;
    const links = () => server.app.get(StoreLinkService);
    const decodeId = (id: string) => Number(id.replace('T_', ''));

    async function addStore(code: string, customerPoolId?: number) {
        const { storeId } = await createStore(adminClient, {
            code,
            token: code,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
            customerPoolId: customerPoolId ? `T_${customerPoolId}` : undefined,
        });
        return decodeId(storeId);
    }

    async function createAdmin(
        credentials: { emailAddress: string; password: string },
        extra: Permission[],
        storeId: number,
    ) {
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: credentials.emailAddress,
                description: credentials.emailAddress,
                permissions: [Permission.ReadCustomer, ...extra],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Test',
                lastName: 'Admin',
                emailAddress: credentials.emailAddress,
                password: credentials.password,
                roleAssignments: [{ roleId: createRole.id, scope: storeScope(`T_${storeId}`) }],
            },
        });
    }

    async function namesSeenBy(
        credentials: { emailAddress: string; password: string } | 'superadmin',
        token: string | null,
    ): Promise<string[]> {
        adminClient.setSalesChannelToken(token);
        if (credentials === 'superadmin') {
            await adminClient.asSuperAdmin();
        } else {
            await adminClient.asUserWithCredentials(credentials.emailAddress, credentials.password);
        }
        const { buyerAccountNames: names } = await adminClient.query(buyerAccountNames);
        adminClient.setSalesChannelToken(null);
        await adminClient.asSuperAdmin();
        return names;
    }

    /**
     * Creates the tables of a v3 database which the migration helper reads: the join table of the
     * entity's `channels` relation, and the `channel` table, which the v4 schema no longer has. The
     * default Channel has the id of the default Store.
     */
    async function createJoinTable(queryRunner: QueryRunner, rows: Array<Array<ID | number>>) {
        await queryRunner.createTable(
            new Table({
                name: 'channel',
                columns: [
                    { name: 'id', type: 'int', isPrimary: true },
                    { name: 'code', type: 'varchar', length: '255' },
                ],
            }),
        );
        await queryRunner.query(`INSERT INTO channel VALUES (1, '__default_channel__')`);
        await queryRunner.createTable(
            new Table({
                name: JOIN_TABLE,
                columns: [
                    { name: 'buyerAccountId', type: 'int', isPrimary: true },
                    { name: 'channelId', type: 'int', isPrimary: true },
                ],
            }),
        );
        for (const [accountId, channelId] of rows) {
            await queryRunner.manager.query(
                `INSERT INTO ${JOIN_TABLE} VALUES (${Number(accountId)}, ${Number(channelId)})`,
            );
        }
    }

    async function dropJoinTable(queryRunner: QueryRunner) {
        await queryRunner.dropTable(JOIN_TABLE, true);
        await queryRunner.dropTable('channel', true);
    }

    async function setPoolIdNullable(queryRunner: QueryRunner, tableName: string, isNullable: boolean) {
        const table = await queryRunner.getTable(tableName);
        const column = table?.findColumnByName('poolId');
        if (!table || !column) {
            throw new Error(`No poolId column in ${tableName}`);
        }
        const changed = column.clone();
        changed.isNullable = isNullable;
        await queryRunner.changeColumn(table, column, changed);
    }

    function createAccount(name: string, poolId = defaultPoolId) {
        return connection().getRepository(BuyerAccount).save(new BuyerAccount({ name, poolId }));
    }

    async function linkedStoreIds(account: BuyerAccount) {
        const rows = await connection()
            .getRepository(BuyerAccountStore)
            .find({ where: { accountId: account.id } });
        return rows.map(row => Number(row.storeId)).sort((a, b) => a - b);
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        server.app
            .get(EventBus)
            .ofType(StoreLinkEvent)
            .subscribe(event => events.push(event));
        defaultPoolId = Number(
            (await connection().getRepository(CustomerPool).findOneByOrFail({ code: 'default' })).id,
        );
        otherPoolId = Number(
            (
                await connection()
                    .getRepository(CustomerPool)
                    .save(new CustomerPool({ code: 'other' }))
            ).id,
        );
        firstStoreId = await addStore('first');
        secondStoreId = await addStore('second');
        otherStoreId = await addStore('other', otherPoolId);
        await createAdmin(admins.store, [], firstStoreId);
        await createAdmin(admins.pool, ['ReadPoolBuyerAccounts' as Permission], firstStoreId);
        ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        shared = await createAccount('shared');
        unlinked = await createAccount('unlinked');
        await createAccount('elsewhere', otherPoolId);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('links one root to two Stores of its pool, once each', async () => {
        await links().linkToStore(ctx, BuyerAccountStore, shared.id, firstStoreId);
        await links().linkToStore(ctx, BuyerAccountStore, shared.id, secondStoreId);
        await links().linkToStore(ctx, BuyerAccountStore, shared.id, secondStoreId);
        expect(await linkedStoreIds(shared)).toEqual([firstStoreId, secondStoreId]);
        expect(await links().isLinked(ctx, BuyerAccountStore, shared.id, firstStoreId)).toBe(true);
        await vi.waitFor(() => expect(events.map(e => e.type)).toEqual(['linked', 'linked']));
    });

    it('refuses a Store of another pool, writing no link and no event', async () => {
        events.length = 0;
        await expect(links().linkToStore(ctx, BuyerAccountStore, shared.id, otherStoreId)).rejects.toThrow(
            'error.store-link-other-pool',
        );
        expect(await linkedStoreIds(shared)).toEqual([firstStoreId, secondStoreId]);
        // A later event which does arrive shows that none came for the refused link
        await links().linkToStore(ctx, BuyerAccountStore, unlinked.id, secondStoreId);
        await links().unlinkFromStore(ctx, BuyerAccountStore, unlinked.id, secondStoreId);
        await vi.waitFor(() => expect(events.map(e => e.type)).toEqual(['linked', 'unlinked']));
        expect(events.map(e => e.rootId)).toEqual([unlinked.id, unlinked.id]);
    });

    it("shows a Store's administrator the linked roots only", async () => {
        expect(await namesSeenBy(admins.store, 'first')).toEqual(['shared']);
    });

    it('shows the whole pool with the read-pool permission', async () => {
        expect(await namesSeenBy(admins.pool, 'first')).toEqual(['shared', 'unlinked']);
    });

    it('shows every pool in a global context', async () => {
        expect(await namesSeenBy('superadmin', null)).toEqual(['elsewhere', 'shared', 'unlinked']);
    });

    it('unlinks a root from a Store', async () => {
        events.length = 0;
        await links().unlinkFromStore(ctx, BuyerAccountStore, shared.id, firstStoreId);
        expect(await linkedStoreIds(shared)).toEqual([secondStoreId]);
        expect(await namesSeenBy(admins.store, 'first')).toEqual([]);
        await vi.waitFor(() => expect(events.map(e => e.type)).toEqual(['unlinked']));
    });

    it('does not move a Store which links accounts of its pool to another pool', async () => {
        // The shared account is still linked to the second Store
        await expect(
            adminClient.query(updateStoreDocument, {
                input: { id: `T_${secondStoreId}`, poolId: `T_${otherPoolId}` },
            }),
        ).rejects.toThrow(
            'the Store still references accounts of its current CustomerPool in: buyer_account_store',
        );
    });

    it("does not delete a CustomerPool which holds a plugin's accounts", async () => {
        const pool = await connection()
            .getRepository(CustomerPool)
            .save(new CustomerPool({ code: 'held' }));
        const account = await createAccount('held', Number(pool.id));

        const { deleteCustomerPool: held } = await adminClient.query(deleteCustomerPool, {
            id: `T_${pool.id}`,
        });
        expect(held).toEqual({
            result: 'NOT_DELETED',
            message:
                'The CustomerPool cannot be deleted while it holds Customers, CustomerGroups or other accounts (1)',
        });

        await connection().getRepository(BuyerAccount).delete(account.id);
        const { deleteCustomerPool: afterwards } = await adminClient.query(deleteCustomerPool, {
            id: `T_${pool.id}`,
        });
        expect(afterwards.result).toBe('DELETED');
    });

    it('migrates v3 Channel assignments, and reports rows which span two pools', async () => {
        const onePool = await createAccount('one-pool', otherPoolId);
        const twoPools = await createAccount('two-pools', otherPoolId);
        const queryRunner = connection().createQueryRunner();
        try {
            const rows = [
                // v3 assigned every entity to the default Channel too
                [onePool.id, 1],
                [onePool.id, firstStoreId],
                [onePool.id, secondStoreId],
                [twoPools.id, 1],
                [twoPools.id, firstStoreId],
                [twoPools.id, otherStoreId],
                [unlinked.id, 1],
            ];
            await createJoinTable(queryRunner, rows);
            const options = { channelJoinTable: JOIN_TABLE, linkEntity: BuyerAccountStore };
            const result = await migratePoolScopedEntity(queryRunner, BuyerAccount, options);
            expect(result).toEqual({
                assigned: 1,
                linked: 2,
                conflicts: [
                    { id: String(twoPools.id), poolIds: [defaultPoolId, otherPoolId].map(String).sort() },
                ],
            });
            const again = await migratePoolScopedEntity(queryRunner, BuyerAccount, options);
            expect(again.linked).toBe(0);
        } finally {
            await dropJoinTable(queryRunner);
            await queryRunner.release();
        }
        const accounts = connection().getRepository(BuyerAccount);
        expect((await accounts.findOneByOrFail({ id: onePool.id })).poolId).toBe(defaultPoolId);
        expect(await linkedStoreIds(onePool)).toEqual([firstStoreId, secondStoreId]);
        // A conflicting row keeps the pool it had
        expect((await accounts.findOneByOrFail({ id: twoPools.id })).poolId).toBe(otherPoolId);
        expect(await linkedStoreIds(twoPools)).toEqual([]);
        expect(await linkedStoreIds(unlinked)).toEqual([]);
    });

    it('gives a row without a pool or a Channel of its own the pool of the default Channel', async () => {
        const noPool = await createAccount('no-pool', otherPoolId);
        const queryRunner = connection().createQueryRunner();
        const tableName = connection().getMetadata(BuyerAccount).tablePath;
        try {
            // As the v4 schema migration leaves a v3 table
            await setPoolIdNullable(queryRunner, tableName, true);
            await queryRunner.manager.update(BuyerAccount, noPool.id, { poolId: null as any });
            await createJoinTable(queryRunner, [[noPool.id, 1]]);
            const result = await migratePoolScopedEntity(queryRunner, BuyerAccount, {
                channelJoinTable: JOIN_TABLE,
                linkEntity: BuyerAccountStore,
            });
            expect(result).toEqual({ assigned: 0, linked: 0, conflicts: [] });
        } finally {
            // Restores the column also when the test fails before the helper gave the row its pool
            await queryRunner.manager.update(BuyerAccount, { poolId: IsNull() }, { poolId: defaultPoolId });
            await setPoolIdNullable(queryRunner, tableName, false);
            await dropJoinTable(queryRunner);
            await queryRunner.release();
        }
        const accounts = connection().getRepository(BuyerAccount);
        expect((await accounts.findOneByOrFail({ id: noPool.id })).poolId).toBe(defaultPoolId);
        expect(await linkedStoreIds(noPool)).toEqual([]);
    });

    // A pure Seller's Channel has no Store after migrateChannelsFromV3(): its rows go to the Store
    // which its SalesChannel moved to, as v4_seller_channel records it. Here the second Store's
    // Channel is the Seller's, and its SalesChannel moved to the other Store, in the other pool.
    // The first Store's Channel is another Seller's, whose SalesChannel moved to the default Store:
    // unlike a membership of the default Channel, that one was chosen, so its row is linked.
    it("gives the row of a pure Seller's Channel the pool of the Store where the Seller sells", async () => {
        const ofSeller = await createAccount('of-seller', defaultPoolId);
        const ofMarketplaceSeller = await createAccount('of-marketplace-seller', defaultPoolId);
        const seller = await connection()
            .getRepository(Seller)
            .save(new Seller({ name: 'Pure seller' }));
        const salesChannels = connection().getRepository(SalesChannel);
        const queryRunner = connection().createQueryRunner();
        try {
            await queryRunner.createTable(
                new Table({
                    name: 'v4_seller_channel',
                    columns: [
                        { name: 'channelId', type: 'int', isPrimary: true },
                        { name: 'sellerId', type: 'int' },
                        { name: 'kind', type: 'varchar', length: '32' },
                    ],
                }),
            );
            await queryRunner.query(
                `INSERT INTO v4_seller_channel VALUES (${secondStoreId}, ${Number(seller.id)}, 'seller'), ` +
                    `(${firstStoreId}, ${Number(seller.id)}, 'seller')`,
            );
            await salesChannels.update(secondStoreId, { storeId: otherStoreId });
            await salesChannels.update(firstStoreId, { storeId: 1 });
            await createJoinTable(queryRunner, [
                [ofSeller.id, 1],
                [ofSeller.id, secondStoreId],
                [ofMarketplaceSeller.id, firstStoreId],
            ]);
            const result = await migratePoolScopedEntity(queryRunner, BuyerAccount, {
                channelJoinTable: JOIN_TABLE,
                linkEntity: BuyerAccountStore,
            });
            expect(result).toEqual({ assigned: 2, linked: 2, conflicts: [] });
        } finally {
            await salesChannels.update(secondStoreId, { storeId: secondStoreId });
            await salesChannels.update(firstStoreId, { storeId: firstStoreId });
            await queryRunner.dropTable('v4_seller_channel', true);
            await dropJoinTable(queryRunner);
            await queryRunner.release();
        }
        const accounts = connection().getRepository(BuyerAccount);
        expect((await accounts.findOneByOrFail({ id: ofSeller.id })).poolId).toBe(otherPoolId);
        expect(await linkedStoreIds(ofSeller)).toEqual([otherStoreId]);
        expect((await accounts.findOneByOrFail({ id: ofMarketplaceSeller.id })).poolId).toBe(defaultPoolId);
        expect(await linkedStoreIds(ofMarketplaceSeller)).toEqual([1]);
    });

    it('reports a row whose Channels have no Store', async () => {
        const storeless = await createAccount('storeless', defaultPoolId);
        const queryRunner = connection().createQueryRunner();
        try {
            await createJoinTable(queryRunner, [
                [storeless.id, 1],
                [storeless.id, 9999],
            ]);
            const result = await migratePoolScopedEntity(queryRunner, BuyerAccount, {
                channelJoinTable: JOIN_TABLE,
                linkEntity: BuyerAccountStore,
            });
            expect(result).toEqual({
                assigned: 0,
                linked: 0,
                conflicts: [{ id: String(storeless.id), poolIds: [] }],
            });
        } finally {
            await dropJoinTable(queryRunner);
            await queryRunner.release();
        }
    });
});

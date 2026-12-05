import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    CustomerPool,
    EventBus,
    mergeConfig,
    migratePoolScopedEntity,
    RequestContext,
    RequestContextService,
    StoreLinkEvent,
    StoreLinkService,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { Table } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import {
    BuyerAccount,
    BuyerAccountStore,
    PoolScopedEntityTestPlugin,
} from './fixtures/test-plugins/pool-scoped-entity-test-plugin';
import {
    createAdministratorDocument,
    createChannelDocument,
    createRoleDocument,
} from './graphql/shared-definitions';

const buyerAccountNames = gql`
    query BuyerAccountNames {
        buyerAccountNames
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

    async function createChannel(code: string, customerPoolId?: number) {
        const { createChannel: channel } = await adminClient.query(createChannelDocument, {
            input: {
                code,
                token: code,
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
                customerPoolId: customerPoolId ? `T_${customerPoolId}` : undefined,
            },
        });
        return decodeId((channel as { id: string }).id);
    }

    async function createAdmin(
        credentials: { emailAddress: string; password: string },
        extra: Permission[],
        channelId: number,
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
                roleAssignments: [{ roleId: createRole.id, channelId: `T_${channelId}` }],
            },
        });
    }

    async function namesSeenBy(
        credentials: { emailAddress: string; password: string } | 'superadmin',
        token: string,
    ): Promise<string[]> {
        adminClient.setChannelToken(token);
        if (credentials === 'superadmin') {
            await adminClient.asSuperAdmin();
        } else {
            await adminClient.asUserWithCredentials(credentials.emailAddress, credentials.password);
        }
        const { buyerAccountNames: names } = await adminClient.query(buyerAccountNames);
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.asSuperAdmin();
        return names;
    }

    function createAccount(name: string, poolId = defaultPoolId) {
        return connection().getRepository(BuyerAccount).save(new BuyerAccount({ name, poolId }));
    }

    async function linkedStoreIds(account: BuyerAccount) {
        const rows = await connection()
            .getRepository(BuyerAccountStore)
            .find({ where: { accountId: account.id } });
        return rows.map(row => Number(row.storeId)).sort();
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
        firstStoreId = await createChannel('first');
        secondStoreId = await createChannel('second');
        otherStoreId = await createChannel('other', otherPoolId);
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

    it('refuses a Store of another pool', async () => {
        await expect(links().linkToStore(ctx, BuyerAccountStore, shared.id, otherStoreId)).rejects.toThrow(
            'error.store-link-other-pool',
        );
    });

    it("shows a Store's administrator the linked roots only", async () => {
        expect(await namesSeenBy(admins.store, 'first')).toEqual(['shared']);
    });

    it('shows the whole pool with the read-pool permission', async () => {
        expect(await namesSeenBy(admins.pool, 'first')).toEqual(['shared', 'unlinked']);
    });

    it('shows every pool in a global context', async () => {
        expect(await namesSeenBy('superadmin', E2E_DEFAULT_CHANNEL_TOKEN)).toEqual([
            'elsewhere',
            'shared',
            'unlinked',
        ]);
    });

    it('unlinks a root from a Store', async () => {
        events.length = 0;
        await links().unlinkFromStore(ctx, BuyerAccountStore, shared.id, firstStoreId);
        expect(await linkedStoreIds(shared)).toEqual([secondStoreId]);
        expect(await namesSeenBy(admins.store, 'first')).toEqual([]);
        await vi.waitFor(() => expect(events.map(e => e.type)).toEqual(['unlinked']));
    });

    it('migrates v3 Channel assignments, and reports rows which span two pools', async () => {
        const onePool = await createAccount('one-pool', otherPoolId);
        const twoPools = await createAccount('two-pools');
        const queryRunner = connection().createQueryRunner();
        try {
            await queryRunner.createTable(
                new Table({
                    name: JOIN_TABLE,
                    columns: [
                        { name: 'buyerAccountId', type: 'int', isPrimary: true },
                        { name: 'channelId', type: 'int', isPrimary: true },
                    ],
                }),
            );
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
            for (const [accountId, channelId] of rows) {
                await queryRunner.manager.query(
                    `INSERT INTO ${JOIN_TABLE} VALUES (${Number(accountId)}, ${Number(channelId)})`,
                );
            }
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
            await queryRunner.dropTable(JOIN_TABLE, true);
            await queryRunner.release();
        }
        const accounts = connection().getRepository(BuyerAccount);
        expect((await accounts.findOneByOrFail({ id: onePool.id })).poolId).toBe(defaultPoolId);
        expect(await linkedStoreIds(onePool)).toEqual([firstStoreId, secondStoreId]);
        expect(await linkedStoreIds(twoPools)).toEqual([]);
        expect(await linkedStoreIds(unlinked)).toEqual([]);
    });
});

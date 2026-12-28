import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { SalesChannel, Seller, TransactionalConnection } from '@vendure/core';
import { migrateOwnedEntity, migrateStoreAwareEntity, migrateStoreRecordEntity } from '@vendure/core/upgrade';
import { DataSource, In, IsNull, QueryRunner, Table } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TestOwnedThing, TestOwnerColumnsPlugin } from './fixtures/test-plugins/owner-columns-test-plugin';
import {
    TestBrand,
    TestStoreAwarePlugin,
    TestStoreTicket,
} from './fixtures/test-plugins/store-aware-test-plugin';
import { DEFAULT, LoadedFixture, loadFixture, regions } from './fixtures/v3-channels';

// A Channel id which has no Store
const NO_STORE = 9999;

/**
 * One v3 ChannelAware plugin entity per v4 shape, on the regions fixture: the entities have their
 * v4 shape, and each gets the v3 join table of its channels relation.
 */
describe('Plugin entity data migrations', () => {
    const config = testConfig();
    let loaded: LoadedFixture;
    let ds: DataSource;
    let store: Record<'default' | 'de' | 'at' | 'ch', number>;

    beforeAll(async () => {
        loaded = await loadFixture(
            { ...regions, config: { plugins: [TestStoreAwarePlugin, TestOwnerColumnsPlugin] } },
            config,
        );
        ds = loaded.server.app.get(TransactionalConnection).rawConnection;
        const id = (code: string) => Number(loaded.channels[code].id.replace('T_', ''));
        store = { default: id(DEFAULT), de: id('de'), at: id('at'), ch: id('ch') };
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await loaded?.server.destroy();
    });

    async function withJoinTable<T>(
        tableName: string,
        rootColumn: string,
        rows: Array<[number | string, number]>,
        fn: (queryRunner: QueryRunner) => Promise<T>,
    ): Promise<T> {
        const queryRunner = ds.createQueryRunner();
        try {
            await queryRunner.createTable(
                new Table({
                    name: tableName,
                    columns: [
                        { name: rootColumn, type: 'int', isPrimary: true },
                        { name: 'channelId', type: 'int', isPrimary: true },
                    ],
                }),
            );
            for (const [rootId, channelId] of rows) {
                await queryRunner.query(
                    `INSERT INTO ${tableName} VALUES (${Number(rootId)}, ${Number(channelId)})`,
                );
            }
            return await fn(queryRunner);
        } finally {
            await queryRunner.dropTable(tableName, true);
            await queryRunner.release();
        }
    }

    async function setStoreIdNullable(queryRunner: QueryRunner, isNullable: boolean) {
        const tableName = ds.getMetadata(TestStoreTicket).tablePath;
        const table = await queryRunner.getTable(tableName);
        const column = table?.findColumnByName('storeId');
        if (!table || !column) {
            throw new Error(`No storeId column in ${tableName}`);
        }
        const changed = column.clone();
        changed.isNullable = isNullable;
        await queryRunner.changeColumn(table, column, changed);
    }

    it('StoreAware: copies each Channel assignment to its Store, once', async () => {
        const brands = ds.getRepository(TestBrand);
        const [inTwo, defaultOnly, noStore] = await brands.save(
            ['in-two', 'default-only', 'no-store'].map(name => new TestBrand({ name, stores: [] })),
        );
        const rows: Array<[number | string, number]> = [
            [inTwo.id, store.default],
            [inTwo.id, store.de],
            [inTwo.id, store.at],
            [defaultOnly.id, store.default],
            [noStore.id, store.ch],
            [noStore.id, NO_STORE],
        ];
        const [first, again] = await withJoinTable(
            'test_brand_channels_channel',
            'testBrandId',
            rows,
            async qr => [
                await migrateStoreAwareEntity(qr, TestBrand),
                await migrateStoreAwareEntity(qr, TestBrand),
            ],
        );
        const conflicts = [
            { id: String(noStore.id), reason: 'channelWithoutStore', channelIds: [String(NO_STORE)] },
        ];
        expect(first).toEqual({ migrated: 5, conflicts });
        expect(again).toEqual({ migrated: 0, conflicts });
        const storeIdsOf = async (id: string | number) =>
            (await brands.findOneOrFail({ where: { id }, relations: { stores: true } })).stores
                .map(s => Number(s.id))
                .sort((a, b) => a - b);
        expect(await storeIdsOf(inTwo.id)).toEqual([store.default, store.de, store.at].sort((a, b) => a - b));
        expect(await storeIdsOf(defaultOnly.id)).toEqual([store.default]);
        expect(await storeIdsOf(noStore.id)).toEqual([store.ch]);
    });

    it('StoreRecord: sets the Store of the one Channel, and reports the others without guessing', async () => {
        const tickets = ds.getRepository(TestStoreTicket);
        const names = ['de', 'default-only', 'two-channels', 'no-channel', 'no-store', 'has-store'];
        const saved = await tickets.save(
            names.map(name => new TestStoreTicket({ name, storeId: store.default })),
        );
        const [de, defaultOnly, twoChannels, noChannel, noStore, hasStore] = saved;
        const queryRunner = ds.createQueryRunner();
        try {
            // As the v4 schema migration leaves a v3 table
            await setStoreIdNullable(queryRunner, true);
            await tickets.update(
                { id: In(saved.filter(t => t !== hasStore).map(t => t.id)) },
                { storeId: null as any },
            );
            await tickets.update(hasStore.id, { storeId: store.at });
            const rows: Array<[number | string, number]> = [
                [de.id, store.default],
                [de.id, store.de],
                [defaultOnly.id, store.default],
                [twoChannels.id, store.default],
                [twoChannels.id, store.de],
                [twoChannels.id, store.at],
                [noStore.id, store.ch],
                [noStore.id, NO_STORE],
                [hasStore.id, store.de],
            ];
            const [first, again] = await withJoinTable(
                'test_store_ticket_channels_channel',
                'testStoreTicketId',
                rows,
                async qr => [
                    await migrateStoreRecordEntity(qr, TestStoreTicket),
                    await migrateStoreRecordEntity(qr, TestStoreTicket),
                ],
            );
            const conflicts = [
                {
                    id: String(twoChannels.id),
                    reason: 'severalChannels',
                    channelIds: [store.de, store.at].sort((a, b) => a - b).map(String),
                },
                { id: String(noChannel.id), reason: 'noChannel', channelIds: [] },
                { id: String(noStore.id), reason: 'channelWithoutStore', channelIds: [String(NO_STORE)] },
            ];
            expect(first).toEqual({ migrated: 2, conflicts });
            expect(again).toEqual({ migrated: 0, conflicts });
            const storeIdOf = async (id: string | number) => {
                const value = (await tickets.findOneByOrFail({ id })).storeId;
                return value == null ? null : Number(value);
            };
            expect(await storeIdOf(de.id)).toBe(store.de);
            expect(await storeIdOf(defaultOnly.id)).toBe(store.default);
            expect(await storeIdOf(twoChannels.id)).toBeNull();
            expect(await storeIdOf(noChannel.id)).toBeNull();
            expect(await storeIdOf(noStore.id)).toBeNull();
            expect(await storeIdOf(hasStore.id)).toBe(store.at);
        } finally {
            await tickets.update({ storeId: IsNull() }, { storeId: store.default });
            await setStoreIdNullable(queryRunner, false);
            await queryRunner.release();
        }
    });

    it('Owned: a row in exactly one other Channel is owned by its Store, every other row stays global', async () => {
        const things = ds.getRepository(TestOwnedThing);
        const codes = ['de', 'default-only', 'two-channels', 'no-store', 'owned', 'no-channel'];
        const saved = await things.save(
            codes.map(
                code =>
                    new TestOwnedThing({ code: `migrate-${code}`, ownerStoreId: null, ownerSellerId: null }),
            ),
        );
        const [de, defaultOnly, twoChannels, noStore, owned, noChannel] = saved;
        await things.update(owned.id, { ownerStoreId: store.at });
        const rows: Array<[number | string, number]> = [
            [de.id, store.default],
            [de.id, store.de],
            [defaultOnly.id, store.default],
            [twoChannels.id, store.de],
            [twoChannels.id, store.at],
            [noStore.id, NO_STORE],
            [owned.id, store.ch],
        ];
        const [first, again] = await withJoinTable(
            'test_owned_thing_channels_channel',
            'testOwnedThingId',
            rows,
            async qr => [
                await migrateOwnedEntity(qr, TestOwnedThing),
                await migrateOwnedEntity(qr, TestOwnedThing),
            ],
        );
        const conflicts = [
            { id: String(noStore.id), reason: 'channelWithoutStore', channelIds: [String(NO_STORE)] },
        ];
        expect(first).toEqual({ migrated: 1, conflicts });
        expect(again).toEqual({ migrated: 0, conflicts });
        const ownerOf = async (id: string | number) => {
            const thing = await things.findOneByOrFail({ id });
            return thing.ownerStoreId == null ? null : Number(thing.ownerStoreId);
        };
        expect(await ownerOf(de.id)).toBe(store.de);
        expect(await ownerOf(defaultOnly.id)).toBeNull();
        expect(await ownerOf(twoChannels.id)).toBeNull();
        expect(await ownerOf(noStore.id)).toBeNull();
        expect(await ownerOf(owned.id)).toBe(store.at);
        expect(await ownerOf(noChannel.id)).toBeNull();
    });

    // A Channel which migrateChannelsFromV3() converted to a Seller, as v4_seller_channel records it
    it('migrates the rows of Channels converted to Sellers', async () => {
        const [pureSeller, sellerAndStore] = await ds
            .getRepository(Seller)
            .save([new Seller({ name: 'Bob' }), new Seller({ name: 'Alice' })]);
        const brands = ds.getRepository(TestBrand);
        const tickets = ds.getRepository(TestStoreTicket);
        const things = ds.getRepository(TestOwnedThing);
        const [brand, onlyPureSeller] = await brands.save(
            ['seller-brand', 'pure-seller-only'].map(name => new TestBrand({ name, stores: [] })),
        );
        const [ticket] = await tickets.save([
            new TestStoreTicket({ name: 'seller', storeId: store.default }),
        ]);
        const [ofPure, ofSellerAndStore] = await things.save(
            ['pure', 'seller-and-store'].map(
                code =>
                    new TestOwnedThing({ code: `migrate-${code}`, ownerStoreId: null, ownerSellerId: null }),
            ),
        );
        const queryRunner = ds.createQueryRunner();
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
            `INSERT INTO v4_seller_channel VALUES (${store.ch}, ${Number(pureSeller.id)}, 'seller'), ` +
                `(${store.at}, ${Number(sellerAndStore.id)}, 'seller-and-store')`,
        );
        // The pure Seller's SalesChannel moved to the Store where it sells, here de
        await ds.getRepository(SalesChannel).update(store.ch, { storeId: store.de });
        try {
            await setStoreIdNullable(queryRunner, true);
            await tickets.update(ticket.id, { storeId: null as any });
            const storeAware = await withJoinTable(
                'test_brand_channels_channel',
                'testBrandId',
                [
                    [brand.id, store.default],
                    [brand.id, store.ch],
                    [onlyPureSeller.id, store.ch],
                ],
                qr => migrateStoreAwareEntity(qr, TestBrand),
            );
            // An assignment to the pure Seller's Channel is not copied. A row which was only there
            // gets no Store, and is reported.
            expect(storeAware).toEqual({
                migrated: 1,
                conflicts: [
                    {
                        id: String(onlyPureSeller.id),
                        reason: 'pureSellerChannelOnly',
                        channelIds: [String(store.ch)],
                    },
                ],
            });
            const storeIds = (
                await brands.findOneOrFail({ where: { id: brand.id }, relations: { stores: true } })
            ).stores;
            expect(storeIds.map(s => Number(s.id))).toEqual([store.default]);

            const storeRecord = await withJoinTable(
                'test_store_ticket_channels_channel',
                'testStoreTicketId',
                [
                    [ticket.id, store.default],
                    [ticket.id, store.ch],
                ],
                qr => migrateStoreRecordEntity(qr, TestStoreTicket),
            );
            // A record of the pure Seller's Channel goes to the Store its SalesChannel moved to,
            // not to the default Store
            expect(storeRecord).toEqual({ migrated: 1, conflicts: [] });
            expect(Number((await tickets.findOneByOrFail({ id: ticket.id })).storeId)).toBe(store.de);

            const owned = await withJoinTable(
                'test_owned_thing_channels_channel',
                'testOwnedThingId',
                [
                    [ofPure.id, store.default],
                    [ofPure.id, store.ch],
                    [ofSellerAndStore.id, store.at],
                ],
                qr => migrateOwnedEntity(qr, TestOwnedThing),
            );
            // The row of a Seller's Channel is owned by the Seller, as its Products are
            expect(owned).toEqual({ migrated: 2, conflicts: [] });
            const ownerOf = async (id: string | number) => {
                const thing = await things.findOneByOrFail({ id });
                return [thing.ownerStoreId, thing.ownerSellerId].map(v => (v == null ? null : Number(v)));
            };
            expect(await ownerOf(ofPure.id)).toEqual([null, Number(pureSeller.id)]);
            expect(await ownerOf(ofSellerAndStore.id)).toEqual([null, Number(sellerAndStore.id)]);
        } finally {
            await tickets.update({ storeId: IsNull() }, { storeId: store.default });
            await setStoreIdNullable(queryRunner, false);
            await ds.getRepository(SalesChannel).update(store.ch, { storeId: store.ch });
            await queryRunner.dropTable('v4_seller_channel', true);
            await queryRunner.release();
        }
    });

    it('reads a join table with another name, given as channelJoinTable', async () => {
        const things = ds.getRepository(TestOwnedThing);
        const thing = await things.save(
            new TestOwnedThing({ code: 'migrate-renamed', ownerStoreId: null, ownerSellerId: null }),
        );
        const result = await withJoinTable('legacy_owned_channels', 'thingId', [[thing.id, store.ch]], qr =>
            migrateOwnedEntity(qr, TestOwnedThing, { channelJoinTable: 'legacy_owned_channels' }),
        );
        expect(result).toEqual({ migrated: 1, conflicts: [] });
        expect(Number((await things.findOneByOrFail({ id: thing.id })).ownerStoreId)).toBe(store.ch);
    });

    it('does nothing without the v3 join table, and refuses an entity of another shape', async () => {
        const queryRunner = ds.createQueryRunner();
        try {
            expect(await migrateStoreAwareEntity(queryRunner, TestBrand)).toEqual({
                migrated: 0,
                conflicts: [],
            });
            await expect(migrateStoreAwareEntity(queryRunner, TestStoreTicket)).rejects.toThrow(
                'is not StoreAware',
            );
            await expect(migrateStoreRecordEntity(queryRunner, TestBrand)).rejects.toThrow(
                'is not a Store record',
            );
            await expect(migrateOwnedEntity(queryRunner, TestBrand)).rejects.toThrow('is not Owned');
        } finally {
            await queryRunner.release();
        }
    });
});

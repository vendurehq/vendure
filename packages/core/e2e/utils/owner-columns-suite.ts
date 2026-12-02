import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    Channel,
    ID,
    ListQueryBuilder,
    RequestContext,
    RequestContextService,
    Seller,
    SellerService,
    Store,
    TransactionalConnection,
} from '@vendure/core';
import {
    createMissingOwnerChecks,
    findTablesOwnedBy,
    getMissingOwnerCheckQueries,
} from '@vendure/core/dist/connection/owner-metadata';
import { logSchemaChanges } from '@vendure/core/dist/migrate';
import { writeStoreMirror } from '@vendure/core/dist/service/helpers/store-mirror/store-mirror';
import { createTestEnvironment } from '@vendure/testing';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS } from '../../../../e2e-common/test-config';
import {
    TestListingThing,
    TestOwnedBase,
    TestOwnedChild,
    TestOwnedThing,
} from '../fixtures/test-plugins/owner-columns-test-plugin';
import { createChannelDocument, deleteChannelDocument } from '../graphql/shared-definitions';

const CHECK_VIOLATION = /check constraint|constraint .* failed/i;
const UNIQUE_VIOLATION = /unique|duplicate/i;

/**
 * The owner columns suite, run once per entity id strategy, each from its own spec file so that
 * each gets its own database and entity metadata. The spec file calls `server.init()` in `init`,
 * because the TestServer names the database after the file which calls it.
 */
export function describeOwnerColumnsSuite(options: {
    label: string;
    env: ReturnType<typeof createTestEnvironment>;
    init: () => Promise<void>;
    uuid: boolean;
}) {
    const { label, env, init, uuid } = options;
    describe(`Owner columns and scope keys (${label})`, () => {
        const { server, adminClient } = env;

        let dataSource: DataSource;
        let ctx: RequestContext;
        let storeA: ID;
        let storeB: ID;
        let sellerA: ID;
        let sellerB: ID;

        beforeAll(async () => {
            await init();
            await adminClient.asSuperAdmin();
            dataSource = server.app.get(TransactionalConnection).rawConnection;
            ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            const zone = await dataSource.getRepository('Zone').findOneByOrFail({});
            const zoneId = uuid ? String(zone.id) : `T_${String(zone.id)}`;
            await adminClient.query(createChannelDocument, {
                input: {
                    code: 'second-store',
                    token: 'second-store-token',
                    defaultLanguageCode: LanguageCode.en,
                    defaultCurrencyCode: CurrencyCode.USD,
                    pricesIncludeTax: false,
                    defaultShippingZoneId: zoneId,
                    defaultTaxZoneId: zoneId,
                },
            });
            // Each Channel is mirrored into a Store
            const stores = await dataSource.getRepository(Store).find({ order: { code: 'ASC' } });
            expect(stores).toHaveLength(2);
            [storeA, storeB] = stores.map(store => store.id);
            const sellers = dataSource.getRepository(Seller);
            sellerA = (await sellers.save(new Seller({ name: 'Seller A' }))).id;
            sellerB = (await sellers.save(new Seller({ name: 'Seller B' }))).id;
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await server.destroy();
        });

        function saveThing(code: string, owner: { ownerStoreId?: ID | null; ownerSellerId?: ID | null }) {
            return dataSource
                .getRepository(TestOwnedThing)
                .save(new TestOwnedThing({ code, ownerStoreId: null, ownerSellerId: null, ...owner }));
        }

        function saveListing(itemCode: string, storeId: ID, sellerId: ID | null) {
            return dataSource
                .getRepository(TestListingThing)
                .save(new TestListingThing({ itemCode, storeId, sellerId }));
        }

        it('schema sync finds no difference between the entities and the database', async () => {
            const { upQueries } = await dataSource.driver.createSchemaBuilder().log();
            const ownerChecks = await getMissingOwnerCheckQueries(dataSource);
            expect([...upQueries, ...ownerChecks.upQueries].map(q => q.query)).toEqual([]);
        });

        // TypeORM creates no check constraints on MySQL and MariaDB, so Vendure adds the owner check.
        it.runIf(['mysql', 'mariadb'].includes(process.env.DB ?? ''))(
            'finds and adds a missing owner check on MySQL and MariaDB',
            async () => {
                const metadata = dataSource.getMetadata(TestOwnedThing);
                const check = metadata.checks.find(c => c.expression.includes('ownerStoreId'));
                if (!check) {
                    throw new Error('TestOwnedThing has no owner check');
                }
                const escape = (name: string) => dataSource.driver.escape(name);
                await dataSource.query(
                    `ALTER TABLE ${escape(metadata.tableName)} DROP CONSTRAINT ${escape(check.name)}`,
                );
                const missing = await getMissingOwnerCheckQueries(dataSource);
                expect(missing.upQueries.map(q => q.query)).toEqual([
                    `ALTER TABLE ${escape(metadata.tableName)} ADD CONSTRAINT ${escape(check.name)} CHECK (${check.expression})`,
                ]);
                expect(missing.downQueries).toHaveLength(1);
                // generateMigration() writes these queries
                expect((await logSchemaChanges(dataSource)).upQueries.map(q => q.query)).toContain(
                    missing.upQueries[0].query,
                );

                await createMissingOwnerChecks(dataSource);
                expect((await getMissingOwnerCheckQueries(dataSource)).upQueries).toEqual([]);

                // The down query (DROP CHECK on MySQL, DROP CONSTRAINT on MariaDB) drops it again
                await dataSource.query(missing.downQueries[0].query);
                expect((await getMissingOwnerCheckQueries(dataSource)).upQueries).toHaveLength(1);
                await createMissingOwnerChecks(dataSource);
            },
        );

        it.runIf(['mysql', 'mariadb'].includes(process.env.DB ?? ''))(
            'adds the owner check once for a table shared by single-table inheritance',
            async () => {
                const metadata = dataSource.getMetadata(TestOwnedBase);
                const check = metadata.checks.find(c => c.expression.includes('ownerStoreId'));
                if (!check) {
                    throw new Error('TestOwnedBase has no owner check');
                }
                const escape = (name: string) => dataSource.driver.escape(name);
                await dataSource.query(
                    `ALTER TABLE ${escape(metadata.tableName)} DROP CONSTRAINT ${escape(check.name)}`,
                );
                const missing = await getMissingOwnerCheckQueries(dataSource);
                expect(missing.upQueries.map(q => q.query)).toEqual([
                    `ALTER TABLE ${escape(metadata.tableName)} ADD CONSTRAINT ${escape(check.name)} CHECK (${check.expression})`,
                ]);
                await createMissingOwnerChecks(dataSource);
                expect((await getMissingOwnerCheckQueries(dataSource)).upQueries).toEqual([]);
            },
        );

        describe('owner check', () => {
            it('allows a global, a Store and a Seller owner', async () => {
                await saveThing('check', {});
                await saveThing('check', { ownerStoreId: storeA });
                await saveThing('check', { ownerSellerId: sellerA });
                expect(await dataSource.getRepository(TestOwnedThing).countBy({ code: 'check' })).toBe(3);
            });

            it('rejects a Store and a Seller owner on insert', async () => {
                await expect(
                    saveThing('both', { ownerStoreId: storeA, ownerSellerId: sellerA }),
                ).rejects.toThrow(CHECK_VIOLATION);
            });

            it('rejects a Store and a Seller owner on update', async () => {
                const thing = await saveThing('update', { ownerStoreId: storeA });
                await expect(
                    dataSource.getRepository(TestOwnedThing).update(thing.id, { ownerSellerId: sellerA }),
                ).rejects.toThrow(CHECK_VIOLATION);
            });

            it('rejects a Store and a Seller owner on a single-table inheritance child', async () => {
                const children = dataSource.getRepository(TestOwnedChild);
                await children.save(
                    new TestOwnedChild({ name: 'child', ownerStoreId: storeA, ownerSellerId: null }),
                );
                await expect(
                    children.save(
                        new TestOwnedChild({ name: 'both', ownerStoreId: storeA, ownerSellerId: sellerA }),
                    ),
                ).rejects.toThrow(CHECK_VIOLATION);
            });
        });

        describe('scope key over the owner columns', () => {
            it('holds the owner columns as text', async () => {
                const repo = dataSource.getRepository(TestOwnedThing);
                const things = await repo.find({ where: { code: 'check' } });
                const keys = things.map(thing => thing.ownerScopeKey).sort();
                expect(keys).toEqual([':', `:${String(sellerA)}`, `${String(storeA)}:`].sort());
            });

            it('rejects a duplicate code of the global owner, where both owner columns are null', async () => {
                await saveThing('dup-global', {});
                await expect(saveThing('dup-global', {})).rejects.toThrow(UNIQUE_VIOLATION);
            });

            it('rejects a duplicate code of one Store, where the Seller is null', async () => {
                await saveThing('dup-store', { ownerStoreId: storeA });
                await expect(saveThing('dup-store', { ownerStoreId: storeA })).rejects.toThrow(
                    UNIQUE_VIOLATION,
                );
            });

            it('rejects a duplicate code of one Seller', async () => {
                await saveThing('dup-seller', { ownerSellerId: sellerA });
                await expect(saveThing('dup-seller', { ownerSellerId: sellerA })).rejects.toThrow(
                    UNIQUE_VIOLATION,
                );
            });

            it('allows the same code for different owners', async () => {
                await saveThing('shared', {});
                await saveThing('shared', { ownerStoreId: storeA });
                await saveThing('shared', { ownerStoreId: storeB });
                await saveThing('shared', { ownerSellerId: sellerA });
                await saveThing('shared', { ownerSellerId: sellerB });
                expect(await dataSource.getRepository(TestOwnedThing).countBy({ code: 'shared' })).toBe(5);
            });

            it('rejects a duplicate written with raw SQL, because the database computes the key', async () => {
                await saveThing('raw-a', { ownerStoreId: storeA });
                await saveThing('raw-b', { ownerStoreId: storeA });
                const escape = (name: string) => dataSource.driver.escape(name);
                const table = escape(dataSource.getMetadata(TestOwnedThing).tableName);
                await expect(
                    dataSource.query(
                        `UPDATE ${table} SET ${escape('code')} = 'raw-a' WHERE ${escape('code')} = 'raw-b'`,
                    ),
                ).rejects.toThrow(UNIQUE_VIOLATION);
            });
        });

        describe('scope key over a nullable Seller (Listing shape)', () => {
            it('rejects a duplicate (item, Store) without a Seller', async () => {
                await saveListing('item-1', storeA, null);
                await expect(saveListing('item-1', storeA, null)).rejects.toThrow(UNIQUE_VIOLATION);
            });

            it('rejects a duplicate (item, Store, Seller)', async () => {
                await saveListing('item-1', storeA, sellerA);
                await expect(saveListing('item-1', storeA, sellerA)).rejects.toThrow(UNIQUE_VIOLATION);
            });

            it('allows the item in another Store or with another Seller', async () => {
                await saveListing('item-3', storeA, null);
                await saveListing('item-3', storeB, null);
                await saveListing('item-3', storeA, sellerA);
                await saveListing('item-3', storeA, sellerB);
                expect(await dataSource.getRepository(TestListingThing).countBy({ itemCode: 'item-3' })).toBe(
                    4,
                );
            });

            it('the Seller relation rejects a Seller which does not exist', async () => {
                const missingId = uuid ? '00000000-0000-4000-8000-000000000098' : 99998;
                await expect(saveListing('item-2', storeA, missingId)).rejects.toThrow(/foreign key/i);
            });

            it('the Seller relation does not delete a Seller which still has listings', async () => {
                const sellers = dataSource.getRepository(Seller);
                // A Seller with a listing and nothing else, so only that foreign key holds it
                const seller = await sellers.save(new Seller({ name: 'Listing Seller' }));
                await saveListing('item-4', storeA, seller.id);
                await expect(sellers.delete(seller.id)).rejects.toThrow(/foreign key/i);
                expect(await sellers.countBy({ id: seller.id })).toBe(1);
            });
        });

        describe('owner filters', () => {
            let globalThing: TestOwnedThing;
            let storeThing: TestOwnedThing;
            let sellerThing: TestOwnedThing;

            beforeAll(async () => {
                globalThing = await saveThing('filter', {});
                storeThing = await saveThing('filter', { ownerStoreId: storeA });
                sellerThing = await saveThing('filter', { ownerSellerId: sellerA });
                await saveThing('filter', { ownerStoreId: storeB });
                await saveThing('filter', { ownerSellerId: sellerB });
            });

            const ids = (things: TestOwnedThing[]) => things.map(thing => String(thing.id)).sort();

            it('findOwnedBy() returns the entities of the given owners', async () => {
                const connection = server.app.get(TransactionalConnection);
                const things = await connection.findOwnedBy(
                    ctx,
                    TestOwnedThing,
                    [{ kind: 'global' }, { kind: 'store', storeId: storeA }],
                    { where: { code: 'filter' } },
                );
                expect(ids(things)).toEqual(ids([globalThing, storeThing]));
            });

            it('findOwnedBy() with no owners returns nothing', async () => {
                const connection = server.app.get(TransactionalConnection);
                const things = await connection.findOwnedBy(ctx, TestOwnedThing, [], {
                    where: { code: 'filter' },
                });
                expect(things).toEqual([]);
            });

            it('findOneOwnedBy() finds an entity of a given owner only', async () => {
                const connection = server.app.get(TransactionalConnection);
                const sellerOwners = [{ kind: 'seller' as const, sellerId: sellerA }];
                expect(
                    (await connection.findOneOwnedBy(ctx, TestOwnedThing, sellerThing.id, sellerOwners))?.id,
                ).toEqual(sellerThing.id);
                expect(
                    await connection.findOneOwnedBy(ctx, TestOwnedThing, storeThing.id, sellerOwners),
                ).toBeUndefined();
            });

            it('ListQueryBuilder limits the list to the given owners', async () => {
                const [items, totalItems] = await server.app
                    .get(ListQueryBuilder)
                    .build(
                        TestOwnedThing,
                        { filter: { code: { eq: 'filter' } } },
                        {
                            ctx,
                            owners: [
                                { kind: 'store', storeId: storeA },
                                { kind: 'seller', sellerId: sellerA },
                            ],
                        },
                    )
                    .getManyAndCount();
                expect(totalItems).toBe(2);
                expect(ids(items)).toEqual(ids([storeThing, sellerThing]));
            });
        });
        describe('owner foreign keys', () => {
            it('rejects an owner Store which does not exist', async () => {
                const missingId = uuid ? '00000000-0000-4000-8000-000000000099' : 99999;
                await expect(saveThing('no-store', { ownerStoreId: missingId })).rejects.toThrow(
                    /foreign key/i,
                );
            });

            it('does not delete a Store which still owns entities', async () => {
                await expect(dataSource.getRepository(Store).delete(storeB)).rejects.toThrow(/foreign key/i);
                expect(await dataSource.getRepository(Store).countBy({ id: storeB })).toBe(1);
            });

            it("deleteChannel returns NOT_DELETED while the Channel's Store owns entities", async () => {
                const encode = (id: ID) => (uuid ? String(id) : `T_${String(id)}`);
                const zone = await dataSource.getRepository('Zone').findOneByOrFail({});
                const { createChannel } = await adminClient.query(createChannelDocument, {
                    input: {
                        code: 'owning-store',
                        token: 'owning-store-token',
                        defaultLanguageCode: LanguageCode.en,
                        defaultCurrencyCode: CurrencyCode.USD,
                        pricesIncludeTax: false,
                        defaultShippingZoneId: encode(zone.id as ID),
                        defaultTaxZoneId: encode(zone.id as ID),
                    },
                });
                const store = await dataSource.getRepository(Store).findOneByOrFail({ code: 'owning-store' });
                const thing = await saveThing('owned-by-deleted', { ownerStoreId: store.id });

                const { deleteChannel } = await adminClient.query(deleteChannelDocument, {
                    id: (createChannel as any).id,
                });
                expect(deleteChannel.result).toBe('NOT_DELETED');
                expect(deleteChannel.message).toBe(
                    `The Channel cannot be deleted because it still owns rows in ${dataSource.getMetadata(TestOwnedThing).tableName}`,
                );
                expect(await dataSource.getRepository(Store).countBy({ id: store.id })).toBe(1);

                await dataSource.getRepository(TestOwnedThing).delete(thing.id);
                const { deleteChannel: retry } = await adminClient.query(deleteChannelDocument, {
                    id: (createChannel as any).id,
                });
                expect(retry.result).toBe('DELETED');
                expect(await dataSource.getRepository(Store).countBy({ id: store.id })).toBe(0);
            });

            it('findTablesOwnedBy() names the table of a single-table inheritance hierarchy once', async () => {
                const seller = await dataSource
                    .getRepository(Seller)
                    .save(new Seller({ name: 'STI Seller' }));
                const base = await dataSource
                    .getRepository(TestOwnedBase)
                    .save(Object.assign(new TestOwnedBase(), { name: 'sti-base', ownerSellerId: seller.id }));
                const child = await dataSource.getRepository(TestOwnedChild).save(
                    Object.assign(new TestOwnedChild(), {
                        name: 'sti-child',
                        extra: 'x',
                        ownerSellerId: seller.id,
                    }),
                );

                expect(
                    await findTablesOwnedBy(dataSource.manager, { kind: 'seller', sellerId: seller.id }),
                ).toEqual([dataSource.getMetadata(TestOwnedBase).tableName]);

                await dataSource.getRepository(TestOwnedBase).delete([base.id, child.id] as any[]);
                expect(
                    await findTablesOwnedBy(dataSource.manager, { kind: 'seller', sellerId: seller.id }),
                ).toEqual([]);
            });

            it('writeStoreMirror() keeps an orphaned Store which owns entities, and names their table', async () => {
                const encode = (id: ID) => (uuid ? String(id) : `T_${String(id)}`);
                const zone = await dataSource.getRepository('Zone').findOneByOrFail({});
                const createTestChannel = (code: string) =>
                    adminClient.query(createChannelDocument, {
                        input: {
                            code,
                            token: `${code}-token`,
                            defaultLanguageCode: LanguageCode.en,
                            defaultCurrencyCode: CurrencyCode.USD,
                            pricesIncludeTax: false,
                            defaultShippingZoneId: encode(zone.id as ID),
                            defaultTaxZoneId: encode(zone.id as ID),
                        },
                    });
                await createTestChannel('orphan-owner');
                const orphan = await dataSource
                    .getRepository(Store)
                    .findOneByOrFail({ code: 'orphan-owner' });
                const thing = await saveThing('owned-by-orphan', { ownerStoreId: orphan.id });
                // Deleting the Channel row directly, as a v3 server would, leaves its Store behind.
                await dataSource.getRepository(Channel).delete(orphan.id);
                await createTestChannel('orphan-taker');
                const taker = await dataSource
                    .getRepository(Channel)
                    .findOneByOrFail({ code: 'orphan-taker' });

                const warnings: string[] = [];
                // A Channel which takes the orphan's code. Its own Store cannot take the code while the
                // orphan holds it, so the write fails, and the transaction undoes the rename.
                await expect(
                    dataSource.transaction(async manager => {
                        await manager.getRepository(Channel).update(taker.id, { code: 'orphan-owner' });
                        await writeStoreMirror(manager, [taker.id], {
                            warn: message => warnings.push(message),
                        });
                    }),
                ).rejects.toThrow();

                expect(await dataSource.getRepository(Store).countBy({ id: orphan.id })).toBe(1);
                expect(warnings).toHaveLength(1);
                expect(warnings[0]).toContain(`Kept the Store ${String(orphan.id)}`);
                expect(warnings[0]).toContain(
                    `still owns rows in ${dataSource.getMetadata(TestOwnedThing).tableName}`,
                );
                await dataSource.getRepository(TestOwnedThing).delete(thing.id);
            });

            it('SellerService.delete() returns NOT_DELETED while the Seller owns entities', async () => {
                const sellers = dataSource.getRepository(Seller);
                const seller = await sellers.save(new Seller({ name: 'Owning Seller' }));
                const thing = await saveThing('owned-by-seller', { ownerSellerId: seller.id });
                const sellerService = server.app.get(SellerService);
                // A ctx without a request does not translate, so this one echoes the key and the
                // variables. The deleteChannel test above checks the English message.
                const translatingCtx = new RequestContext({
                    apiType: 'admin',
                    channel: ctx.channel,
                    isAuthorized: true,
                    authorizedAsOwnerOnly: false,
                    translationFn: ((key: string, variables: unknown) =>
                        `${key} ${JSON.stringify(variables)}`) as any,
                });

                const result = await sellerService.delete(translatingCtx, seller.id);
                expect(result.result).toBe('NOT_DELETED');
                expect(result.message).toBe(
                    `error.cannot-delete-owner-of-entities ${JSON.stringify({
                        ownerType: 'Seller',
                        tables: dataSource.getMetadata(TestOwnedThing).tableName,
                    })}`,
                );

                await dataSource.getRepository(TestOwnedThing).delete(thing.id);
                expect((await sellerService.delete(ctx, seller.id)).result).toBe('DELETED');
            });
        });
    });
}

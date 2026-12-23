import {
    DataSource,
    Entity,
    Column,
    FindOptionsWhere,
    In,
    Logger,
    ManyToOne,
    OneToMany,
    PrimaryGeneratedColumn,
} from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RequestContext } from '../api/common/request-context';
import { TRANSACTION_ISOLATION_LEVEL_KEY, TRANSACTION_MANAGER_KEY } from '../common/constants';
import { registerScopedEntity } from '../entity/scoped-entity-registry';

import { TransactionalConnection } from './transactional-connection';
import { FindOptionsRelationsInput } from './types';

/**
 * A self-referencing Store record. `joinTreeRelationsDynamically` joins
 * self-referencing relations manually, which is the behaviour these tests cover.
 */
@Entity()
class TestNode {
    @PrimaryGeneratedColumn()
    id: number;

    @ManyToOne(() => TestNode, node => node.children, { nullable: true })
    parent: TestNode | null;

    @OneToMany(() => TestNode, node => node.parent)
    children: TestNode[];

    @Column({ type: 'integer', nullable: true })
    storeId: number | null;
}
registerScopedEntity('storeRecord', TestNode);

@Entity()
class TestDocument {
    @PrimaryGeneratedColumn()
    id: number;

    @Column({ type: 'integer', nullable: true })
    ownerStoreId: number | null;

    @Column({ type: 'integer', nullable: true })
    ownerSellerId: number | null;
}
registerScopedEntity('owned', TestDocument as any);

@Entity()
class TestUnscoped {
    @PrimaryGeneratedColumn()
    id: number;
}

describe('TransactionalConnection', () => {
    let executedQueries: string[] = [];
    const noop = () => undefined;
    const queryLogger: Logger = {
        logQuery: query => executedQueries.push(query),
        logQueryError: noop,
        logQuerySlow: noop,
        logSchemaBuild: noop,
        logMigration: noop,
        log: noop,
    };
    let dataSource: DataSource;
    let connection: TransactionalConnection;
    let ctx: RequestContext;

    beforeAll(async () => {
        dataSource = new DataSource({
            type: 'sqljs',
            entities: [TestNode, TestDocument, TestUnscoped],
            synchronize: true,
            logger: queryLogger,
        });
        await dataSource.initialize();
        connection = new TransactionalConnection(
            dataSource,
            {} as any,
            { authOptions: {} } as any,
            {} as any,
        );
        ctx = RequestContext.empty();
    });

    afterAll(async () => {
        await dataSource.destroy();
    });

    describe('findByIdsInStore', () => {
        async function collectQueriesFor(relations: FindOptionsRelationsInput<TestNode>): Promise<string[]> {
            executedQueries = [];
            await connection.findByIdsInStore(ctx, TestNode as any, [1], 1, { relations });
            return executedQueries;
        }

        // Object-form relations must take the same tree-relation join path as the array
        // form, rather than falling through to TypeORM's own relation loading.
        it('joins self-referencing relations given in object form', async () => {
            const queries = await collectQueriesFor({ parent: true });

            expect(queries).toHaveLength(1);
            expect(queries[0]).toContain('LEFT JOIN "test_node" "entity_parent"');
        });

        it('produces the same queries for array and object relations', async () => {
            const arrayForm = await collectQueriesFor(['parent']);
            const objectForm = await collectQueriesFor({ parent: true });

            expect(objectForm).toEqual(arrayForm);
        });
    });

    // lockRows() locks as lockRow() does, so both run the same cases.
    describe.each(['lockRow', 'lockRows'] as const)('%s', method => {
        /** The lock mode the method asks for on the given database, or undefined if it takes none. */
        async function lockModeOn(
            type: string,
            options?: { requireReadCommitted?: boolean },
            defaultIsolationLevel?: string,
            transactionIsolationLevel?: string,
        ): Promise<string | undefined> {
            let lockMode: string | undefined;
            const queryBuilder: any = {
                select: () => queryBuilder,
                setLock: (mode: string) => {
                    lockMode = mode;
                    return queryBuilder;
                },
                where: () => queryBuilder,
                orderBy: () => queryBuilder,
                getOne: () => Promise.resolve(undefined),
                getMany: () => Promise.resolve([]),
            };
            const manager = {
                queryRunner: {
                    isTransactionActive: true,
                    // What TransactionWrapper records when it starts the transaction.
                    data: transactionIsolationLevel
                        ? { [TRANSACTION_ISOLATION_LEVEL_KEY]: transactionIsolationLevel }
                        : {},
                },
                getRepository: () => ({ createQueryBuilder: () => queryBuilder }),
            };
            const isMysqlFamily = type === 'mysql' || type === 'mariadb';
            const transactionWrapper = {
                resolveIsolationLevel: () =>
                    defaultIsolationLevel ?? (isMysqlFamily ? 'READ COMMITTED' : undefined),
            };
            const lockingConnection = new TransactionalConnection(
                { options: { type } } as any,
                transactionWrapper as any,
                { authOptions: {} } as any,
                {} as any,
            );
            const txCtx = RequestContext.empty();
            (txCtx as any)[TRANSACTION_MANAGER_KEY] = manager;
            if (method === 'lockRow') {
                await lockingConnection.lockRow(txCtx, TestNode, 1, options);
            } else {
                await lockingConnection.lockRows(txCtx, TestNode, [{ id: 1 }], options);
            }
            return lockMode;
        }

        it('takes FOR NO KEY UPDATE on Postgres and Aurora Postgres', async () => {
            expect(await lockModeOn('postgres')).toBe('for_no_key_update');
            expect(await lockModeOn('aurora-postgres')).toBe('for_no_key_update');
        });

        it('takes FOR UPDATE on MySQL, MariaDB and Aurora MySQL', async () => {
            expect(await lockModeOn('mysql')).toBe('pessimistic_write');
            expect(await lockModeOn('mariadb')).toBe('pessimistic_write');
            expect(await lockModeOn('aurora-mysql')).toBe('pessimistic_write');
        });

        it('takes no lock on SQLite drivers', async () => {
            expect(await lockModeOn('sqljs')).toBeUndefined();
        });

        it('with requireReadCommitted, takes no lock where later reads would miss the previous holder commit', async () => {
            // Aurora MySQL never applies an isolation level, so it always runs at REPEATABLE READ.
            expect(await lockModeOn('aurora-mysql', { requireReadCommitted: true })).toBeUndefined();
            expect(
                await lockModeOn('mysql', { requireReadCommitted: true }, 'REPEATABLE READ'),
            ).toBeUndefined();
            expect(await lockModeOn('mysql', { requireReadCommitted: true })).toBe('pessimistic_write');
            expect(await lockModeOn('postgres', { requireReadCommitted: true })).toBe('for_no_key_update');
        });

        it('with requireReadCommitted, goes by the isolation level of the transaction, not the default', async () => {
            // The default is READ COMMITTED, but this transaction asked for REPEATABLE READ.
            expect(
                await lockModeOn(
                    'mysql',
                    { requireReadCommitted: true },
                    'READ COMMITTED',
                    'REPEATABLE READ',
                ),
            ).toBeUndefined();
            expect(
                await lockModeOn('postgres', { requireReadCommitted: true }, undefined, 'REPEATABLE READ'),
            ).toBeUndefined();
            // The default is REPEATABLE READ, but this transaction asked for READ COMMITTED.
            expect(
                await lockModeOn(
                    'mariadb',
                    { requireReadCommitted: true },
                    'REPEATABLE READ',
                    'READ COMMITTED',
                ),
            ).toBe('pessimistic_write');
        });
    });

    describe('lockRows', () => {
        it('returns the rows which match any of the conditions, in id order', async () => {
            const repository = dataSource.getRepository(TestNode);
            const [a, , c] = await repository.save([
                { storeId: 31, parent: null },
                { storeId: 32, parent: null },
                { storeId: 33, parent: null },
            ]);

            // TestNode is not a VendureEntity, so the conditions are typed on the node itself
            const where: Array<FindOptionsWhere<TestNode>> = [{ storeId: 33 }, { storeId: 31 }];
            const rows = await connection.lockRows(ctx, TestNode, where);

            expect(rows.map(row => row.id)).toEqual([a.id, c.id]);
        });

        it('returns no rows for an empty list of conditions', async () => {
            executedQueries = [];

            expect(await connection.lockRows(ctx, TestNode, [])).toEqual([]);
            expect(executedQueries).toEqual([]);
        });
    });

    // OSS-2096: an Owned entity such as Asset was scoped to Channels in v3
    describe('Store-scoped reads of an entity which is not scoped to Stores', () => {
        it.each([
            ['findInStore', () => connection.findInStore(ctx, TestDocument as any, 1)],
            ['findOneInStore', () => connection.findOneInStore(ctx, TestDocument as any, 1, 1)],
            ['findByIdsInStore', () => connection.findByIdsInStore(ctx, TestDocument as any, [1], 1)],
        ])('%s() of an Owned entity names the methods to use', async (name, read) => {
            await expect(read()).rejects.toThrow(
                /TestDocument is an Owned entity.*\*InStore\(\).*findOwnedBy\(\).*findOneOwnedBy\(\).*`where: \{ id: In\(ids\) \}`.*applyOwnerFilter\(\).*`owners`/,
            );
        });

        it('says that an entity which is not Owned is not scoped', async () => {
            await expect(connection.findInStore(ctx, TestUnscoped as any, 1)).rejects.toThrow(
                'TestUnscoped is not scoped to Stores: it is neither StoreAware nor a StoreRecord',
            );
        });

        // What the error says to use instead of findByIdsInStore()
        it('findOwnedBy() reads by ids with a `where` option', async () => {
            const repository = dataSource.getRepository(TestDocument);
            const [first, , third] = await repository.save([{}, {}, {}]);

            const found = await connection.findOwnedBy(ctx, TestDocument as any, [{ kind: 'global' }], {
                where: { id: In([first.id, third.id]) },
            });

            expect(found.map(document => document.id)).toEqual([first.id, third.id]);
        });
    });
});

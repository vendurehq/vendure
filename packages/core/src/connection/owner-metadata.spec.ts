import { describe, expect, it, vi } from 'vitest';

import { Logger } from '../config/logger/vendure-logger';
import {
    OWNER_CHECK_PLACEHOLDER,
    registerOwnedVia,
    registerScopedEntity,
    registerScopeKeyColumn,
} from '../entity/scoped-entity-registry';

import {
    alignOwnerMetadata,
    buildAtMostOneCheckExpression,
    buildScopeKeyExpression,
    createMissingOwnerChecks,
    findForbiddenScopeKeyForeignKey,
    findOwnedViaError,
    getMissingOwnerCheckQueries,
    getMysqlCheckSupport,
} from './owner-metadata';

const doubleQuote = (name: string) => `"${name}"`;
const backtick = (name: string) => `\`${name}\``;

describe('buildAtMostOneCheckExpression()', () => {
    it('allows at most one owner column to be set', () => {
        expect(buildAtMostOneCheckExpression(doubleQuote, 'ownerStoreId', 'ownerSellerId')).toBe(
            '"ownerStoreId" IS NULL OR "ownerSellerId" IS NULL',
        );
    });
});

describe('buildScopeKeyExpression()', () => {
    it('uses || and varchar on postgres', () => {
        expect(buildScopeKeyExpression('postgres', doubleQuote, ['storeId', 'sellerId'])).toBe(
            `COALESCE(CAST("storeId" AS VARCHAR), '') || ':' || COALESCE(CAST("sellerId" AS VARCHAR), '')`,
        );
    });

    it('uses || and text on sqlite', () => {
        for (const type of ['sqlite', 'sqljs', 'better-sqlite3'] as const) {
            expect(buildScopeKeyExpression(type, doubleQuote, ['sellerId'])).toBe(
                `COALESCE(CAST("sellerId" AS TEXT), '')`,
            );
        }
    });

    it('uses the Postgres form on Aurora Postgres', () => {
        expect(buildScopeKeyExpression('aurora-postgres', doubleQuote, ['sellerId'])).toBe(
            `COALESCE(CAST("sellerId" AS VARCHAR), '')`,
        );
    });

    it('throws on databases Vendure does not support', () => {
        for (const type of ['mssql', 'oracle', 'cockroachdb', 'capacitor'] as const) {
            expect(() => buildScopeKeyExpression(type, doubleQuote, ['sellerId'])).toThrow(
                `Scope key columns are not supported on the "${type}" database`,
            );
        }
    });

    it('uses CONCAT and char on mysql and mariadb, where || is a logical OR', () => {
        for (const type of ['mysql', 'mariadb'] as const) {
            expect(buildScopeKeyExpression(type, backtick, ['storeId', 'sellerId'])).toBe(
                "CONCAT(COALESCE(CAST(`storeId` AS CHAR), ''), ':', COALESCE(CAST(`sellerId` AS CHAR), ''))",
            );
            expect(buildScopeKeyExpression(type, backtick, ['sellerId'])).toBe(
                "COALESCE(CAST(`sellerId` AS CHAR), '')",
            );
        }
    });
});

describe('findOwnedViaError()', () => {
    class Brand {}
    class Shop {}
    class BrandLogo {}
    registerOwnedVia(BrandLogo, { entity: () => Brand, relation: 'brand' });

    function metadata(
        options: { target?: unknown; relationType?: string; relatesTo?: unknown; columns?: string[] } = {},
    ) {
        const relatesTo = options.relatesTo ?? Brand;
        const columns = options.columns ?? ['brandId'];
        return {
            name: 'BrandLogo',
            target: options.target ?? BrandLogo,
            relations: [
                {
                    propertyName: 'brand',
                    relationType: options.relationType ?? 'many-to-one',
                    inverseEntityMetadata: {
                        name: (relatesTo as any).name,
                        inheritanceTree: [relatesTo],
                    },
                },
            ],
            findColumnsWithPropertyPath: (path: string) => (columns.includes(path) ? [{}] : []),
        } as any;
    }

    it('accepts a declaration which matches the metadata', () => {
        expect(findOwnedViaError(metadata())).toBeUndefined();
    });

    it('ignores an entity without a declaration', () => {
        expect(findOwnedViaError(metadata({ target: Brand }))).toBeUndefined();
    });

    it('rejects a misspelled relation', () => {
        class MisspelledLogo {}
        registerOwnedVia(MisspelledLogo, { entity: () => Brand, relation: 'brnad' });
        expect(findOwnedViaError({ ...metadata({ target: MisspelledLogo }), name: 'MisspelledLogo' })).toBe(
            'MisspelledLogo is declared with @OwnedVia(() => Brand, \'brnad\'), but it has no relation "brnad".',
        );
    });

    it('rejects a relation to another entity', () => {
        expect(findOwnedViaError(metadata({ relatesTo: Shop }))).toBe(
            'BrandLogo is declared with @OwnedVia(() => Brand, \'brand\'), but "brand" relates to Shop.',
        );
    });

    it('rejects a relation which is not many-to-one', () => {
        expect(findOwnedViaError(metadata({ relationType: 'one-to-one' }))).toMatch(
            /"brand" is a one-to-one relation, not many-to-one/,
        );
    });

    it('rejects a relation without a foreign key column', () => {
        expect(findOwnedViaError(metadata({ columns: [] }))).toMatch(/it has no "brandId" column/);
    });
});

describe('findForbiddenScopeKeyForeignKey()', () => {
    function metadata(onDelete?: string, onUpdate?: string) {
        return {
            name: 'Listing',
            relations: [
                {
                    propertyName: 'seller',
                    onDelete,
                    onUpdate,
                    joinColumns: [{ databaseName: 'sellerId' }],
                },
                {
                    propertyName: 'store',
                    onDelete: 'CASCADE',
                    joinColumns: [{ databaseName: 'storeId' }],
                },
            ],
        } as any;
    }

    it('accepts the default, NO ACTION and RESTRICT', () => {
        for (const action of [undefined, 'NO ACTION', 'RESTRICT']) {
            expect(
                findForbiddenScopeKeyForeignKey(metadata(action, action), 'sellerScopeKey', ['sellerId']),
            ).toBeUndefined();
        }
    });

    it('rejects CASCADE, SET NULL and SET DEFAULT on delete or update', () => {
        for (const action of ['CASCADE', 'SET NULL', 'SET DEFAULT']) {
            expect(findForbiddenScopeKeyForeignKey(metadata(action), 'sellerScopeKey', ['sellerId'])).toMatch(
                `Listing.seller uses onDelete: '${action}'`,
            );
            expect(
                findForbiddenScopeKeyForeignKey(metadata(undefined, action), 'sellerScopeKey', ['sellerId']),
            ).toMatch(`Listing.seller uses onUpdate: '${action}'`);
        }
    });

    it('ignores relations whose column is not a source of the key', () => {
        // `store` cascades, but storeId is not in the key
        expect(findForbiddenScopeKeyForeignKey(metadata(), 'sellerScopeKey', ['sellerId'])).toBeUndefined();
    });
});

describe('getMysqlCheckSupport()', () => {
    it('reads MySQL versions', () => {
        expect(getMysqlCheckSupport('5.7.44')).toEqual({ enforcesChecks: false, isMariaDb: false });
        expect(getMysqlCheckSupport('8.0.15')).toEqual({ enforcesChecks: false, isMariaDb: false });
        expect(getMysqlCheckSupport('8.0.16')).toEqual({ enforcesChecks: true, isMariaDb: false });
        expect(getMysqlCheckSupport('8.4.3-log')).toEqual({ enforcesChecks: true, isMariaDb: false });
    });

    it('reads MariaDB versions', () => {
        expect(getMysqlCheckSupport('10.1.48-MariaDB')).toEqual({ enforcesChecks: false, isMariaDb: true });
        expect(getMysqlCheckSupport('11.8.2-MariaDB-ubu2404')).toEqual({
            enforcesChecks: true,
            isMariaDb: true,
        });
    });
});

class FakeOwned {}
class FakeOwnedChild extends FakeOwned {}
registerScopedEntity('owned', FakeOwned);

const snake = (name: string) => name.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`);

function fakeMetadata(options: { checkExpression: string; tableType?: string; name?: string }) {
    return {
        name: options.name ?? 'FakeOwned',
        tableName: 'fake_owned',
        tableType: options.tableType ?? 'regular',
        inheritanceTree: options.tableType === 'entity-child' ? [FakeOwnedChild, FakeOwned] : [FakeOwned],
        checks: [{ expression: options.checkExpression, name: 'CHK_fake' }],
        relations: [],
        findColumnWithPropertyName: (property: string) => ({ databaseName: snake(property) }),
    };
}

/**
 * A MySQL-family DataSource with the given server version. The owner check exists once an ALTER
 * has added it, and `failAlter` makes the ALTER fail.
 */
function fakeMysqlDataSource(options: {
    type?: string;
    version: string;
    metadatas: any[];
    checkExists?: boolean;
    failAlter?: (exists: () => boolean, setExists: () => void) => void;
}) {
    let exists = options.checkExists ?? false;
    const queries: string[] = [];
    const dataSource = {
        options: { type: options.type ?? 'mysql' },
        driver: { escape: backtick },
        namingStrategy: { checkConstraintName: () => 'CHK_fake' },
        entityMetadatas: options.metadatas,
        query: (sql: string) => {
            queries.push(sql);
            if (sql.startsWith('SELECT VERSION()')) {
                return Promise.resolve([{ version: options.version }]);
            }
            if (sql.includes('INFORMATION_SCHEMA')) {
                return Promise.resolve(exists ? [{ name: 'CHK_fake' }] : []);
            }
            if (sql.startsWith('ALTER TABLE')) {
                try {
                    options.failAlter?.(
                        () => exists,
                        () => (exists = true),
                    );
                } catch (e) {
                    return Promise.reject(e);
                }
                exists = true;
            }
            return Promise.resolve([]);
        },
    } as any;
    return { dataSource, queries };
}

const alignedMysqlCheck = '`owner_store_id` IS NULL OR `owner_seller_id` IS NULL';

describe('alignOwnerMetadata()', () => {
    it('uses the database names of the owner columns, e.g. with a snake case naming strategy', () => {
        const metadata = fakeMetadata({ checkExpression: OWNER_CHECK_PLACEHOLDER });
        alignOwnerMetadata({
            options: { type: 'postgres' },
            driver: { escape: doubleQuote },
            namingStrategy: {
                checkConstraintName: (table: string, expr: string) => `CHK_${table}_${expr.length}`,
            },
            entityMetadatas: [metadata],
        } as any);
        expect(metadata.checks[0].expression).toBe('"owner_store_id" IS NULL OR "owner_seller_id" IS NULL');
        expect(metadata.checks[0].name).toBe(`CHK_fake_owned_${metadata.checks[0].expression.length}`);
    });

    it('moves a scope key column after the columns it is built from, on every database', () => {
        class FakeScoped {}
        registerScopeKeyColumn({
            target: FakeScoped,
            propertyName: 'scopeKey',
            sourceProperties: ['storeId', 'sellerId'],
        });
        for (const type of ['postgres', 'mysql', 'mariadb', 'sqljs'] as const) {
            // The scope key is registered by its decorator, before the bootstrap adds the others
            const [scopeKey, id, storeId, sellerId] = ['scopeKey', 'id', 'storeId', 'sellerId'].map(
                property => ({ propertyName: property, databaseName: property }) as any,
            );
            const metadata = {
                name: 'FakeScoped',
                tableName: 'fake_scoped',
                inheritanceTree: [FakeScoped],
                checks: [],
                relations: [],
                columns: [scopeKey, id, storeId, sellerId],
                ownColumns: [scopeKey, id, storeId, sellerId],
                findColumnWithPropertyName: (property: string) =>
                    [scopeKey, id, storeId, sellerId].find(c => c.propertyName === property),
            };
            alignOwnerMetadata({
                options: { type },
                driver: { escape: type === 'postgres' || type === 'sqljs' ? doubleQuote : backtick },
                namingStrategy: {},
                entityMetadatas: [metadata],
            } as any);
            expect(metadata.columns).toEqual([id, storeId, sellerId, scopeKey]);
            expect(metadata.ownColumns).toEqual([id, storeId, sellerId, scopeKey]);
            expect(scopeKey.asExpression).toContain('storeId');
        }
    });
});

describe('getMissingOwnerCheckQueries()', () => {
    it('adds the check on MySQL and drops it with DROP CHECK', async () => {
        const { dataSource } = fakeMysqlDataSource({
            version: '8.0.40',
            metadatas: [fakeMetadata({ checkExpression: alignedMysqlCheck })],
        });
        const { upQueries, downQueries } = await getMissingOwnerCheckQueries(dataSource);
        expect(upQueries.map(q => q.query)).toEqual([
            `ALTER TABLE \`fake_owned\` ADD CONSTRAINT \`CHK_fake\` CHECK (${alignedMysqlCheck})`,
        ]);
        expect(downQueries.map(q => q.query)).toEqual(['ALTER TABLE `fake_owned` DROP CHECK `CHK_fake`']);
    });

    it('drops it with DROP CONSTRAINT on MariaDB', async () => {
        const { dataSource } = fakeMysqlDataSource({
            type: 'mariadb',
            version: '11.8.2-MariaDB',
            metadatas: [fakeMetadata({ checkExpression: alignedMysqlCheck })],
        });
        const { downQueries } = await getMissingOwnerCheckQueries(dataSource);
        expect(downQueries.map(q => q.query)).toEqual([
            'ALTER TABLE `fake_owned` DROP CONSTRAINT `CHK_fake`',
        ]);
    });

    it('adds no check on MySQL before 8.0.16, and warns once', async () => {
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        try {
            const { dataSource } = fakeMysqlDataSource({
                version: '5.7.44',
                metadatas: [fakeMetadata({ checkExpression: alignedMysqlCheck })],
            });
            expect((await getMissingOwnerCheckQueries(dataSource)).upQueries).toEqual([]);
            expect((await getMissingOwnerCheckQueries(dataSource)).upQueries).toEqual([]);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn.mock.calls[0][0]).toContain('MySQL 5.7.44 does not enforce check constraints');
        } finally {
            warn.mockRestore();
        }
    });

    it('adds a check once for a table shared by single-table inheritance children', async () => {
        const { dataSource } = fakeMysqlDataSource({
            version: '8.0.40',
            metadatas: [
                fakeMetadata({ checkExpression: alignedMysqlCheck }),
                fakeMetadata({
                    checkExpression: alignedMysqlCheck,
                    tableType: 'entity-child',
                    name: 'Child',
                }),
            ],
        });
        expect((await getMissingOwnerCheckQueries(dataSource)).upQueries).toHaveLength(1);
    });

    it('throws when the owner check was not aligned', async () => {
        const { dataSource } = fakeMysqlDataSource({
            version: '8.0.40',
            metadatas: [fakeMetadata({ checkExpression: OWNER_CHECK_PLACEHOLDER })],
        });
        await expect(getMissingOwnerCheckQueries(dataSource)).rejects.toThrow(
            'The owner check of FakeOwned was not set up',
        );
    });

    it('returns nothing on Postgres', async () => {
        const { dataSource } = fakeMysqlDataSource({
            type: 'postgres',
            version: '16',
            metadatas: [fakeMetadata({ checkExpression: alignedMysqlCheck })],
        });
        expect(await getMissingOwnerCheckQueries(dataSource)).toEqual({ upQueries: [], downQueries: [] });
    });
});

describe('createMissingOwnerChecks()', () => {
    it('ignores a failed ADD CONSTRAINT when another process added the check meanwhile', async () => {
        const { dataSource } = fakeMysqlDataSource({
            version: '8.0.40',
            metadatas: [fakeMetadata({ checkExpression: alignedMysqlCheck })],
            failAlter: (_, setExists) => {
                setExists();
                throw new Error("ER_CHECK_CONSTRAINT_DUP_NAME: Duplicate check constraint name 'CHK_fake'.");
            },
        });
        await expect(createMissingOwnerChecks(dataSource)).resolves.toBeUndefined();
    });

    it('names the table and columns when the check cannot be added', async () => {
        const { dataSource } = fakeMysqlDataSource({
            version: '8.0.40',
            metadatas: [fakeMetadata({ checkExpression: alignedMysqlCheck })],
            failAlter: () => {
                throw new Error("Check constraint 'CHK_fake' is violated.");
            },
        });
        const error = await createMissingOwnerChecks(dataSource).catch((e: Error) => e);
        expect(String(error)).toContain(
            'Could not add the owner check (ALTER TABLE `fake_owned` ADD CONSTRAINT `CHK_fake` CHECK (' +
                alignedMysqlCheck +
                '))',
        );
        expect(String(error)).toContain("Check constraint 'CHK_fake' is violated.");
        expect(String(error)).toContain('both columns of the check set');
    });
});

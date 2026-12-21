import { ID } from '@vendure/common/lib/shared-types';
import { UpgradeStep } from '@vendure/common/lib/upgrade-steps';
import BetterSqlite3 from 'better-sqlite3';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import {
    Column,
    DataSource,
    DefaultNamingStrategy,
    Entity,
    Index,
    NamingStrategyInterface,
    PrimaryGeneratedColumn,
} from 'typeorm';
import { Query } from 'typeorm/driver/Query';
import { ScriptTarget } from 'typescript/ast';
import { API, formatDiagnostics, ModuleKind, ModuleResolutionKind } from 'typescript/sync';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { StoreRecord } from './common/types/common-types';
import { ensureConfigLoaded } from './config/config-helpers';
import { AutoIncrementIdStrategy } from './config/entity/auto-increment-id-strategy';
import { VendureDatabaseType } from './connection/database-type';
import { VendureEntity } from './entity/base/base.entity';
import { coreEntitiesMap } from './entity/entities';
import { setEntityIdStrategy } from './entity/set-entity-id-strategy';
import { StoreRecordColumns } from './entity/store-record/store-record-columns.decorator';
import { Store } from './entity/store/store.entity';
import {
    assertMappedEntitiesExist,
    flattenReplication,
    generateMigration,
    getChannelsDataTemplate,
    getChannelsDeferredSchemaTemplate,
    getChannelsPrepareTemplate,
    getDeferredChannelJoinTables,
    getOrderPricingBackfillTemplate,
    getOrderPricingConstraintsTemplate,
    getTemplate,
    getTimestamptzMigrationTemplate,
    getTranslationTablesGainingUniqueConstraint,
    getUpgradeStepsPrepareTemplate,
    logSchemaChanges,
    makeMetadataQueryPortable,
    readChannelsEntityMapping,
    readUpgradeDecisions,
    splitChannelsMigrationStatements,
    validateUpgradeDecisions,
    withDatabase,
    withoutStaleSqliteUniqueConstraints,
} from './migrate';
import { deduplicateTranslations } from './migration-utils/translation-deduplication';
import { V3Channel } from './migration-utils/v3-channels';
import { withMissingStoreRecordColumnsNullable } from './migration-utils/v4_0_plugin_entities';
import { customerPoolPreset } from './migration-utils/v4_0_upgrade_decisions';
import { VendurePlugin } from './plugin/vendure-plugin';

@Entity()
class ComposedMigrationEntity extends VendureEntity {
    @Column()
    value: string;
}

@StoreRecordColumns()
@Entity()
class MigrationStoreRecordEntity extends VendureEntity implements StoreRecord {
    storeId: ID;
    store?: Store;

    @Column()
    label: string;
}

@VendurePlugin({ entities: [MigrationStoreRecordEntity as any] })
class StoreRecordMigrationPlugin {}

@VendurePlugin({ entities: [ComposedMigrationEntity as any] })
class MigrationEntityPlugin {}

@VendurePlugin({ plugins: [MigrationEntityPlugin] })
class CompositeMigrationPlugin {}

/**
 * Runs the statements of the `up()` method of a generated migration file. TypeORM records generated
 * columns, such as an owner scope key, with a parameterized insert into its metadata table, which a
 * migration run would create.
 */
function runUpStatements(db: BetterSqlite3.Database, migrationFile: string) {
    const src = fs.readFileSync(migrationFile, 'utf-8');
    const upBody = src.slice(src.indexOf('up(queryRunner'), src.indexOf('public async down'));
    // The parameters are a JSON array literal, which TypeORM writes on one line
    const re = /queryRunner\.query\(`([\s\S]*?)`,\s*(undefined|\[[^\n]*?\])\);/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(upBody)) !== null) {
        const sql = match[1].replace(/\\`/g, '`');
        if (match[2] === 'undefined') {
            db.exec(sql);
        } else {
            db.exec(
                'CREATE TABLE IF NOT EXISTS "typeorm_metadata" ("type" varchar NOT NULL, "database" varchar, ' +
                    '"schema" varchar, "table" varchar, "name" varchar, "value" text)',
            );
            db.prepare(sql).run(...(JSON.parse(match[2]) as unknown[]));
        }
    }
}

/**
 * Integration coverage for the `fromEmpty` (shadow-database) baseline generation. Uses
 * `better-sqlite3` so the test is self-contained and needs no external database server.
 *
 * The key scenario is a database that is *already populated*: a plain generate finds no schema
 * changes and produces nothing (the CLO-188 bug), whereas `fromEmpty` still produces the complete
 * "zero to current" baseline migration.
 */
describe('generateMigration fromEmpty', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-migrate-from-empty-'));
    const dbPath = path.join(tmpDir, 'test.sqlite');
    const outputDir = path.join(tmpDir, 'migrations');

    const config = {
        dbConnectionOptions: {
            type: 'better-sqlite3' as const,
            database: dbPath,
            logging: false as const,
        },
    };

    // Populate the on-disk database up front (via a shadow-generated baseline) so the tests below do
    // not depend on execution order.
    beforeAll(async () => {
        const seed = await generateMigration(config, { name: 'seed', outputDir, fromEmpty: true });
        const db = new BetterSqlite3(dbPath);
        db.pragma('foreign_keys = OFF');
        runUpStatements(db, seed as string);
        db.pragma('foreign_keys = ON');
        db.close();
    }, 60_000);

    afterAll(() => {
        fs.removeSync(tmpDir);
    });

    it('generates a complete baseline against an empty (shadow) database', async () => {
        const migrationFile = await generateMigration(config, {
            name: 'init',
            outputDir,
            fromEmpty: true,
        });

        expect(migrationFile).toBeTruthy();
        const content = fs.readFileSync(migrationFile as string, 'utf-8');
        expect(content).toContain('CREATE TABLE');
        // sanity-check that this is the full core schema, not a handful of tables
        expect(content).toContain('"product"');
        expect(content).toContain('"order"');
        expect(content).toContain('"customer"');
        // The baseline creates every translation table, so there are no pre-existing duplicates to
        // remove, and the tables would not exist yet when a de-duplication step ran.
        expect(content).not.toContain('deduplicateTranslations');
    }, 60_000);

    it('a plain generate against the populated database produces nothing (the bug)', async () => {
        const migrationFile = await generateMigration(config, {
            name: 'plainAttempt',
            outputDir,
            fromEmpty: false,
        });
        expect(migrationFile).toBeUndefined();
    }, 60_000);

    it('fromEmpty against the populated database still produces the full baseline (the fix)', async () => {
        const migrationFile = await generateMigration(config, {
            name: 'shadowAttempt',
            outputDir,
            fromEmpty: true,
        });
        expect(migrationFile).toBeTruthy();
        const content = fs.readFileSync(migrationFile as string, 'utf-8');
        expect(content).toContain('CREATE TABLE');
        expect(content).toContain('"product"');
    }, 60_000);

    it('includes entities from composed plugins', async () => {
        const migrationFile = await generateMigration(
            { ...config, plugins: [CompositeMigrationPlugin] },
            { name: 'composedPlugin', outputDir, fromEmpty: true },
        );

        expect(migrationFile).toBeTruthy();
        expect(fs.readFileSync(migrationFile as string, 'utf-8')).toContain('"composed_migration_entity"');
    }, 60_000);
});

/**
 * Unit coverage for the connection-option transforms that ensure the shadow connection targets the
 * shadow database rather than the configured real database, including the `url` and `replication`
 * configurations that the CI matrix does not exercise.
 */
describe('shadow connection option helpers', () => {
    it('withDatabase overrides the top-level database', () => {
        const out = withDatabase({ type: 'postgres', host: 'h', database: 'real' } as any, 'shadow');
        expect(out.database).toBe('shadow');
    });

    it('withDatabase rewrites the database embedded in a connection url', () => {
        const out = withDatabase(
            { type: 'postgres', url: 'postgres://u:p@host:5432/real?sslmode=require' } as any,
            'shadow_db',
        );
        expect((out as any).url).toBe('postgres://u:p@host:5432/shadow_db?sslmode=require');
        expect(out.database).toBe('shadow_db');
    });

    it('flattenReplication collapses replication.master into the top-level options', () => {
        const out = flattenReplication({
            type: 'postgres',
            replication: {
                master: { host: 'primary', port: 5432, username: 'u', password: 'p', database: 'real' },
                slaves: [{ host: 'replica', port: 5432, username: 'u', password: 'p', database: 'real' }],
            },
        } as any);
        expect((out as any).replication).toBeUndefined();
        expect((out as any).host).toBe('primary');
        expect(out.database).toBe('real');
    });

    it('flattenReplication + withDatabase target the shadow database on the master node', () => {
        const flattened = flattenReplication({
            type: 'postgres',
            replication: { master: { host: 'primary', database: 'real' }, slaves: [] },
        } as any);
        const out = withDatabase(flattened, 'shadow');
        expect((out as any).host).toBe('primary');
        expect(out.database).toBe('shadow');
    });

    it('flattenReplication is a no-op when replication is not configured', () => {
        const input = { type: 'postgres', host: 'h', database: 'real' } as any;
        expect(flattenReplication(input)).toBe(input);
    });
});

/**
 * A minimal stand-in for TypeORM's EntityMetadata. A table whose name ends in `_translation` gets the
 * `languageCode` column and `base` relation which mark a translation entity. Other tables get
 * neither. `columnName` maps a property name to its physical column name, as a naming strategy does.
 */
function metadataFor(...tableNames: string[]) {
    return metadataWithNaming(name => name, ...tableNames);
}

function metadataWithNaming(columnName: (propertyName: string) => string, ...tableNames: string[]) {
    return tableNames.map(tableName => {
        const column = (propertyName: string) => ({ propertyName, databaseName: columnName(propertyName) });
        const isTranslation = tableName.endsWith('_translation');
        const columns = isTranslation
            ? [column('id'), column('updatedAt'), column('languageCode'), column('baseId')]
            : [column('id'), column('updatedAt'), column('slug')];
        return {
            tableName,
            columns,
            findColumnWithPropertyName: (propertyName: string) =>
                columns.find(c => c.propertyName === propertyName),
            findRelationWithPropertyPath: (propertyPath: string) =>
                isTranslation && propertyPath === 'base'
                    ? { joinColumns: [columns.find(c => c.propertyName === 'baseId')] }
                    : undefined,
        };
    }) as any[];
}

const snakeCase = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

describe('getTranslationTablesGainingUniqueConstraint()', () => {
    it('detects the Postgres ADD CONSTRAINT form', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(metadataFor('product_translation'), [
            'ALTER TABLE "product_translation" ADD CONSTRAINT "UQ_dcc35f0d2b8d422634e878b813c" UNIQUE ("languageCode", "baseId")',
        ]);
        expect(tables).toEqual(['product_translation']);
    });

    it('detects the MySQL unique index form', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(metadataFor('product_translation'), [
            'ALTER TABLE `product_translation` ADD UNIQUE INDEX `IDX_dcc35f0d2b8d422634e878b813` (`languageCode`, `baseId`)',
        ]);
        expect(tables).toEqual(['product_translation']);
    });

    it('detects the SQLite table-recreation form', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(metadataFor('product_translation'), [
            'CREATE TABLE "temporary_product_translation" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, ' +
                '"languageCode" varchar NOT NULL, "baseId" integer, ' +
                'CONSTRAINT "UQ_dcc35f0d2b8d422634e878b813c" UNIQUE ("languageCode", "baseId"))',
            'INSERT INTO "temporary_product_translation"("id", "languageCode", "baseId") SELECT "id", "languageCode", "baseId" FROM "product_translation"',
            'DROP TABLE "product_translation"',
            'ALTER TABLE "temporary_product_translation" RENAME TO "product_translation"',
        ]);
        expect(tables).toEqual(['product_translation']);
    });

    it('only returns tables whose constraint is actually added by this migration', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(
            metadataFor('product_translation', 'collection_translation', 'my_plugin_entity_translation'),
            [
                'ALTER TABLE "collection_translation" ADD CONSTRAINT "UQ_x" UNIQUE ("languageCode", "baseId")',
                'ALTER TABLE "my_plugin_entity_translation" ADD CONSTRAINT "UQ_y" UNIQUE ("languageCode", "baseId")',
                'ALTER TABLE "product_translation" ADD "customFieldsFoo" varchar',
            ],
        );
        expect(tables).toEqual(['collection_translation', 'my_plugin_entity_translation']);
    });

    it('ignores unique constraints over other columns', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(metadataFor('product'), [
            'ALTER TABLE "product" ADD CONSTRAINT "UQ_z" UNIQUE ("slug", "channelId")',
        ]);
        expect(tables).toEqual([]);
    });

    it('ignores other unique constraints on a translation table', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(metadataFor('product_translation'), [
            'ALTER TABLE "product_translation" ADD CONSTRAINT "UQ_slug" UNIQUE ("slug")',
        ]);
        expect(tables).toEqual([]);
    });

    it('ignores non-translation tables referenced by a translation table recreation (e.g. via FOREIGN KEY)', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(
            metadataFor('product', 'product_translation'),
            [
                'CREATE TABLE "temporary_product_translation" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, ' +
                    '"languageCode" varchar NOT NULL, "baseId" integer, ' +
                    'CONSTRAINT "UQ_dcc35f0d2b8d422634e878b813c" UNIQUE ("languageCode", "baseId"), ' +
                    'CONSTRAINT "FK_x" FOREIGN KEY ("baseId") REFERENCES "product" ("id") ON DELETE NO ACTION)',
            ],
        );
        expect(tables).toEqual(['product_translation']);
    });

    // OSS-856 — snake_case naming strategies map languageCode/baseId to language_code/base_id
    it('detects the constraint over snake_case physical columns and reports their names', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(
            metadataWithNaming(snakeCase, 'product_translation'),
            ['ALTER TABLE "product_translation" ADD CONSTRAINT "UQ_x" UNIQUE ("language_code", "base_id")'],
        );
        expect(tables).toEqual([
            {
                tableName: 'product_translation',
                columns: { languageCode: 'language_code', baseId: 'base_id', updatedAt: 'updated_at' },
            },
        ]);
    });

    it('detects the snake_case SQLite table-recreation form', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(
            metadataWithNaming(snakeCase, 'product_translation'),
            [
                'CREATE TABLE "temporary_product_translation" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, ' +
                    '"language_code" varchar NOT NULL, "base_id" integer, ' +
                    'CONSTRAINT "UQ_x" UNIQUE ("language_code", "base_id"))',
            ],
        );
        expect(tables).toEqual([
            {
                tableName: 'product_translation',
                columns: { languageCode: 'language_code', baseId: 'base_id', updatedAt: 'updated_at' },
            },
        ]);
    });

    it('does not match camelCase identifiers when the physical columns are snake_case', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(
            metadataWithNaming(snakeCase, 'product_translation'),
            ['ALTER TABLE "product_translation" ADD CONSTRAINT "UQ_x" UNIQUE ("languageCode", "baseId")'],
        );
        expect(tables).toEqual([]);
    });

    // OSS-856 — on SQLite, TypeORM recreates a table to add a column, such as a custom field. The
    // recreated table repeats the existing constraint. Generating that migration must not fail for
    // an entity without an updatedAt column.
    it('does not throw for an unrelated SQLite recreation of a translation table without updatedAt', () => {
        const [metadata] = metadataFor('product_translation');
        const findColumn = metadata.findColumnWithPropertyName;
        metadata.findColumnWithPropertyName = (propertyName: string) =>
            propertyName === 'updatedAt' ? undefined : findColumn(propertyName);
        const tables = getTranslationTablesGainingUniqueConstraint(
            [metadata],
            [
                'CREATE TABLE "temporary_product_translation" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, ' +
                    '"languageCode" varchar NOT NULL, "baseId" integer, "customFieldsFoo" varchar, ' +
                    'CONSTRAINT "UQ_dcc35f0d2b8d422634e878b813c" UNIQUE ("languageCode", "baseId"))',
            ],
        );
        expect(tables).toEqual(['product_translation']);
    });

    it('matches whole table names only', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(metadataFor('product_translation'), [
            'ALTER TABLE "custom_product_translation" ADD CONSTRAINT "UQ_q" UNIQUE ("languageCode", "baseId")',
        ]);
        expect(tables).toEqual([]);
    });

    it('ignores a table created by the same migration (Postgres/SQLite)', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(metadataFor('product_translation'), [
            'CREATE TABLE "product_translation" ("id" SERIAL NOT NULL, "languageCode" character varying NOT NULL, ' +
                '"baseId" integer, CONSTRAINT "UQ_dcc35f0d2b8d422634e878b813c" UNIQUE ("languageCode", "baseId"), ' +
                'CONSTRAINT "PK_7287b2a5cc1ebd1d2bc2b2a4a1f" PRIMARY KEY ("id"))',
        ]);
        expect(tables).toEqual([]);
    });

    it('ignores a table created by the same migration (MySQL)', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(metadataFor('product_translation'), [
            'CREATE TABLE `product_translation` (`id` int NOT NULL AUTO_INCREMENT, `languageCode` varchar(255) NOT NULL, ' +
                '`baseId` int NULL, UNIQUE INDEX `IDX_dcc35f0d2b8d422634e878b813` (`languageCode`, `baseId`), ' +
                'PRIMARY KEY (`id`)) ENGINE=InnoDB',
        ]);
        expect(tables).toEqual([]);
    });

    it('ignores a table created with a schema-qualified name', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(metadataFor('product_translation'), [
            'CREATE TABLE "public"."product_translation" ("id" SERIAL NOT NULL, "languageCode" character varying NOT NULL, ' +
                '"baseId" integer, CONSTRAINT "UQ_dcc35f0d2b8d422634e878b813c" UNIQUE ("languageCode", "baseId"))',
        ]);
        expect(tables).toEqual([]);
    });

    it('ignores a table which SQLite creates and then recreates in the same migration', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(metadataFor('product_translation'), [
            'CREATE TABLE "product_translation" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, ' +
                '"languageCode" varchar NOT NULL, "baseId" integer, ' +
                'CONSTRAINT "UQ_dcc35f0d2b8d422634e878b813c" UNIQUE ("languageCode", "baseId"))',
            'CREATE TABLE "temporary_product_translation" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, ' +
                '"languageCode" varchar NOT NULL, "baseId" integer, ' +
                'CONSTRAINT "UQ_dcc35f0d2b8d422634e878b813c" UNIQUE ("languageCode", "baseId"), ' +
                'CONSTRAINT "FK_x" FOREIGN KEY ("baseId") REFERENCES "product" ("id"))',
            'ALTER TABLE "temporary_product_translation" RENAME TO "product_translation"',
        ]);
        expect(tables).toEqual([]);
    });

    it('still returns an existing table when the migration creates a different table', () => {
        const tables = getTranslationTablesGainingUniqueConstraint(
            metadataFor('product_translation', 'my_plugin_entity_translation'),
            [
                'CREATE TABLE "my_plugin_entity_translation" ("id" SERIAL NOT NULL, "languageCode" character varying NOT NULL, ' +
                    '"baseId" integer, CONSTRAINT "UQ_y" UNIQUE ("languageCode", "baseId"))',
                'ALTER TABLE "product_translation" ADD CONSTRAINT "UQ_x" UNIQUE ("languageCode", "baseId")',
            ],
        );
        expect(tables).toEqual(['product_translation']);
    });
});

describe('getTemplate()', () => {
    const upSqls = ['        await queryRunner.query(`ALTER TABLE "x" ADD "y" varchar`, undefined);'];
    const downSqls = ['        await queryRunner.query(`ALTER TABLE "x" DROP COLUMN "y"`, undefined);'];

    it('prepends a deduplicateTranslations call and its import when translation tables gain the constraint', () => {
        const template = getTemplate('add-unique', 1700000000000, upSqls, downSqls, [
            'product_translation',
            'collection_translation',
        ]);
        expect(template).toContain('import { deduplicateTranslations } from "@vendure/core";');
        const call =
            'await deduplicateTranslations(queryRunner, ["product_translation", "collection_translation"]);';
        expect(template).toContain(call);
        // The call must run before the DDL that creates the constraint.
        expect(template.indexOf(call)).toBeLessThan(template.indexOf(upSqls[0]));
        expect(template.indexOf(call)).toBeGreaterThan(template.indexOf('public async up('));
        expect(template.indexOf(call)).toBeLessThan(template.indexOf('public async down('));
    });

    // OSS-856
    it('passes non-default physical column names through to deduplicateTranslations', () => {
        const template = getTemplate('add-unique', 1700000000000, upSqls, downSqls, [
            'collection_translation',
            {
                tableName: 'product_translation',
                columns: { languageCode: 'language_code', baseId: 'base_id', updatedAt: 'updated_at' },
            },
        ]);
        expect(template).toContain(
            'await deduplicateTranslations(queryRunner, ["collection_translation", ' +
                '{ tableName: "product_translation", columns: { languageCode: "language_code", ' +
                'baseId: "base_id", updatedAt: "updated_at" } }]);',
        );
    });

    // OSS-856
    it('escapes quotes and backslashes in table and column names', () => {
        const targets = [
            "it's_translation",
            { tableName: "o'neil_translation", columns: { languageCode: 'lang\\code', baseId: 'base"id' } },
        ];
        const template = getTemplate('add-unique', 1700000000000, upSqls, downSqls, targets);
        const args = /await deduplicateTranslations\(queryRunner, (.*)\);\n/.exec(template)?.[1];
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        expect(new Function(`return ${String(args)};`)()).toEqual(targets);
    });

    it('generates the plain template when no translation tables gain the constraint', () => {
        const template = getTemplate('add-column', 1700000000000, upSqls, downSqls, []);
        expect(template).not.toContain('deduplicateTranslations');
        expect(template).not.toContain('@vendure/core');
        expect(template).toContain(upSqls[0]);
    });
});

/**
 * The queries are those that TypeORM writes into a generated migration for the scope key column
 * of the `listing` table, generated against the database "shop".
 */
describe('makeMetadataQueryPortable()', () => {
    const expression = "COALESCE(CAST(`sellerId` AS CHAR), '')";
    const portable = (dbType: VendureDatabaseType, query: string, parameters?: any[]) => {
        const result = makeMetadataQueryPortable(
            new Query(query, parameters),
            dbType,
            'typeorm_metadata',
            'shop',
        );
        return { query: result.query, parameters: result.parameters };
    };

    describe('postgres', () => {
        it('uses current_database() in an INSERT', () => {
            expect(
                portable(
                    'postgres',
                    'INSERT INTO "typeorm_metadata"("database", "schema", "table", "type", "name", "value") VALUES ($1, $2, $3, $4, $5, $6)',
                    ['shop', 'public', 'listing', 'GENERATED_COLUMN', 'sellerScopeKey', expression],
                ),
            ).toEqual({
                query: 'INSERT INTO "typeorm_metadata"("database", "schema", "table", "type", "name", "value") VALUES (current_database(), $1, $2, $3, $4, $5)',
                parameters: ['public', 'listing', 'GENERATED_COLUMN', 'sellerScopeKey', expression],
            });
        });

        it('uses current_database() in a DELETE and numbers the later parameters again', () => {
            expect(
                portable(
                    'postgres',
                    'DELETE FROM "typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "database" = $3 AND "schema" = $4 AND "table" = $5',
                    ['GENERATED_COLUMN', 'sellerScopeKey', 'shop', 'public', 'listing'],
                ),
            ).toEqual({
                query: 'DELETE FROM "typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "database" = current_database() AND "schema" = $3 AND "table" = $4',
                parameters: ['GENERATED_COLUMN', 'sellerScopeKey', 'public', 'listing'],
            });
        });

        it('uses current_database() in the UPDATE of a column rename', () => {
            expect(
                portable(
                    'postgres',
                    'UPDATE "typeorm_metadata" SET "name" = $1 WHERE "type" = $2 AND "name" = $3 AND "database" = $4 AND "schema" = $5 AND "table" = $6',
                    ['newKey', 'GENERATED_COLUMN', 'oldKey', 'shop', 'public', 'listing'],
                ),
            ).toEqual({
                query:
                    'UPDATE "typeorm_metadata" SET "name" = $1 WHERE "type" = $2 AND "name" = $3 ' +
                    'AND "database" = current_database() AND "schema" = $4 AND "table" = $5',
                parameters: ['newKey', 'GENERATED_COLUMN', 'oldKey', 'public', 'listing'],
            });
        });

        it('uses current_database() in the UPDATE of a table rename', () => {
            expect(
                portable(
                    'postgres',
                    'UPDATE "typeorm_metadata" SET "table" = $1 WHERE "type" = $2 AND "database" = $3 AND "schema" = $4 AND "table" = $5',
                    ['listing_new', 'GENERATED_COLUMN', 'shop', 'public', 'listing'],
                ),
            ).toEqual({
                query: 'UPDATE "typeorm_metadata" SET "table" = $1 WHERE "type" = $2 AND "database" = current_database() AND "schema" = $3 AND "table" = $4',
                parameters: ['listing_new', 'GENERATED_COLUMN', 'public', 'listing'],
            });
        });

        it('keeps the name of another database', () => {
            const query =
                'DELETE FROM "typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "database" = $3 AND "schema" = $4 AND "table" = $5';
            const parameters = ['GENERATED_COLUMN', 'sellerScopeKey', 'other', 'public', 'listing'];
            expect(portable('postgres', query, parameters)).toEqual({ query, parameters });
        });

        it('keeps the schema of a schema-qualified metadata table', () => {
            expect(
                portable(
                    'postgres',
                    'DELETE FROM "public"."typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "database" = $3 AND "schema" = $4 AND "table" = $5',
                    ['GENERATED_COLUMN', 'sellerScopeKey', 'shop', 'public', 'listing'],
                ),
            ).toEqual({
                query: 'DELETE FROM "public"."typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "database" = current_database() AND "schema" = $3 AND "table" = $4',
                parameters: ['GENERATED_COLUMN', 'sellerScopeKey', 'public', 'listing'],
            });
        });

        it('finds the database value of an INSERT in which it is not the first column', () => {
            expect(
                portable(
                    'postgres',
                    'INSERT INTO "typeorm_metadata"("type", "database", "name", "value") VALUES ($1, $2, $3, $4)',
                    ['GENERATED_COLUMN', 'shop', 'sellerScopeKey', expression],
                ),
            ).toEqual({
                query: 'INSERT INTO "typeorm_metadata"("type", "database", "name", "value") VALUES ($1, current_database(), $2, $3)',
                parameters: ['GENERATED_COLUMN', 'sellerScopeKey', expression],
            });
        });
    });

    describe.each(['mysql', 'mariadb'] as const)('%s', dbType => {
        it('uses DATABASE() and the table name without the database in an INSERT', () => {
            expect(
                portable(
                    dbType,
                    'INSERT INTO `shop`.`typeorm_metadata`(`database`, `schema`, `table`, `type`, `name`, `value`) VALUES (DEFAULT, ?, ?, ?, ?, ?)',
                    ['shop', 'listing', 'GENERATED_COLUMN', 'sellerScopeKey', expression],
                ),
            ).toEqual({
                query: 'INSERT INTO `typeorm_metadata`(`database`, `schema`, `table`, `type`, `name`, `value`) VALUES (DEFAULT, DATABASE(), ?, ?, ?, ?)',
                parameters: ['listing', 'GENERATED_COLUMN', 'sellerScopeKey', expression],
            });
        });

        it('uses DATABASE() and the table name without the database in a DELETE', () => {
            expect(
                portable(
                    dbType,
                    'DELETE FROM `shop`.`typeorm_metadata` WHERE `type` = ? AND `name` = ? AND `schema` = ? AND `table` = ?',
                    ['GENERATED_COLUMN', 'sellerScopeKey', 'shop', 'listing'],
                ),
            ).toEqual({
                query: 'DELETE FROM `typeorm_metadata` WHERE `type` = ? AND `name` = ? AND `schema` = DATABASE() AND `table` = ?',
                parameters: ['GENERATED_COLUMN', 'sellerScopeKey', 'listing'],
            });
        });

        it('uses DATABASE() and the table name without the database in an UPDATE', () => {
            expect(
                portable(
                    dbType,
                    'UPDATE `shop`.`typeorm_metadata` SET `value` = ? WHERE `type` = ? AND `name` = ? AND `schema` = ? AND `table` = ?',
                    [expression, 'GENERATED_COLUMN', 'sellerScopeKey', 'shop', 'listing'],
                ),
            ).toEqual({
                query: 'UPDATE `typeorm_metadata` SET `value` = ? WHERE `type` = ? AND `name` = ? AND `schema` = DATABASE() AND `table` = ?',
                parameters: [expression, 'GENERATED_COLUMN', 'sellerScopeKey', 'listing'],
            });
        });

        it('keeps a query whose schema value names another database', () => {
            const query =
                'DELETE FROM `shop`.`typeorm_metadata` WHERE `type` = ? AND `name` = ? AND `schema` = ? AND `table` = ?';
            const parameters = ['GENERATED_COLUMN', 'sellerScopeKey', 'other', 'listing'];
            expect(portable(dbType, query, parameters)).toEqual({ query, parameters });
        });

        it('keeps a query on the metadata table with an unknown shape, and warns', () => {
            const warn = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            const query = 'DELETE FROM `shop`.`typeorm_metadata` WHERE `schema` = ? OR `schema` IS NULL';
            expect(portable(dbType, query, ['shop'])).toEqual({ query, parameters: ['shop'] });
            expect(warn).toHaveBeenCalledWith(expect.stringContaining(query));
            warn.mockRestore();
        });
    });

    it('keeps the queries of SQLite, which keep no database name', () => {
        const query =
            'INSERT INTO "typeorm_metadata"("database", "schema", "table", "type", "name", "value") VALUES (NULL, NULL, ?, ?, ?, ?)';
        const parameters = ['listing', 'GENERATED_COLUMN', 'sellerScopeKey', expression];
        expect(portable('better-sqlite3', query, parameters)).toEqual({ query, parameters });
    });

    it('keeps the queries on other tables', () => {
        const query = 'ALTER TABLE "listing" DROP COLUMN "sellerScopeKey"';
        expect(portable('postgres', query)).toEqual({ query, parameters: undefined });
    });

    it('keeps a query on the metadata table with an unknown shape, and warns', () => {
        const warn = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const query = 'DELETE FROM "typeorm_metadata" WHERE "database" = $1 OR "database" IS NULL';
        expect(portable('postgres', query, ['shop'])).toEqual({ query, parameters: ['shop'] });
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(query));
        warn.mockRestore();
    });
});

describe('the migration of a v3 database with Channels', () => {
    const queries = [
        'ALTER TABLE "api_key_channels_channel" DROP CONSTRAINT "FK_1"',
        'CREATE TABLE "store" ("id" SERIAL NOT NULL)',
        'DROP TABLE "api_key_channels_channel"',
        'ALTER TABLE "order_line" DROP COLUMN "sellerChannelId"',
    ];
    const formatted = queries.map(q => `        await queryRunner.query(\`${q}\`);`);

    it('moves the statements which drop api_key_channels_channel after the composer', () => {
        expect(splitChannelsMigrationStatements(queries, formatted)).toEqual({
            beforeComposer: [formatted[1], formatted[3]],
            afterComposer: [formatted[0], formatted[2]],
        });
    });

    it('defers DROP/ALTER statements for prefixed api_key_channels_channel and non-Child plugin join tables', () => {
        class Brand {}
        class Ticket {}
        class Review {}
        const fakeConnection = {
            options: { entityPrefix: 'v_' },
            namingStrategy: new DefaultNamingStrategy(),
            entityMetadatas: [
                { target: Brand, tableNameWithoutPrefix: 'brand' },
                { target: Ticket, tableNameWithoutPrefix: 'ticket' },
                { target: Review, tableNameWithoutPrefix: 'review' },
            ],
        } as unknown as DataSource;

        const deferred = getDeferredChannelJoinTables(fakeConnection, {
            Brand: 'StoreAware',
            Ticket: { shape: 'StoreRecord', channelJoinTable: 'ticket_v3_channels' },
            Review: 'Child',
        });
        expect(deferred).toEqual([
            'v_api_key_channels_channel',
            'v_brand_channels_channel',
            'v_ticket_v3_channels',
        ]);

        const prefixedQueries = [
            'ALTER TABLE "v_api_key_channels_channel" DROP CONSTRAINT "FK_1"',
            'DROP TABLE "v_api_key_channels_channel"',
            'ALTER TABLE `v_brand_channels_channel` DROP FOREIGN KEY `FK_2`',
            'DROP INDEX `IDX_brand` ON `v_brand_channels_channel`',
            'DROP TABLE `v_brand_channels_channel`',
            'DROP TABLE "public"."v_ticket_v3_channels"',
            'DROP TABLE "v_review_channels_channel"',
            'CREATE TABLE "v_store" ("id" SERIAL NOT NULL)',
            'ALTER TABLE "v_brand" ADD "name" varchar',
        ];
        const prefixedFormatted = prefixedQueries.map(q => `        await queryRunner.query(\`${q}\`);`);

        expect(splitChannelsMigrationStatements(prefixedQueries, prefixedFormatted, deferred)).toEqual({
            beforeComposer: [prefixedFormatted[6], prefixedFormatted[7], prefixedFormatted[8]],
            afterComposer: prefixedFormatted.slice(0, 6),
        });
    });

    it('does not split SQLite table recreations of a deferred table', () => {
        const sqliteQueries = [
            'CREATE TABLE "temporary_brand_channels_channel" ("brandId" integer, "channelId" integer)',
            'INSERT INTO "temporary_brand_channels_channel" SELECT "brandId", "channelId" FROM "brand_channels_channel"',
            'DROP TABLE "brand_channels_channel"',
            'ALTER TABLE "temporary_brand_channels_channel" RENAME TO "brand_channels_channel"',
            'DROP TABLE "api_key_channels_channel"',
        ];
        const sqliteFormatted = sqliteQueries.map(q => `        await queryRunner.query(\`${q}\`);`);
        expect(
            splitChannelsMigrationStatements(sqliteQueries, sqliteFormatted, [
                'api_key_channels_channel',
                'brand_channels_channel',
            ]),
        ).toEqual({
            beforeComposer: sqliteFormatted.slice(0, 4),
            afterComposer: [sqliteFormatted[4]],
        });
    });

    it('generates missing StoreRecord storeId columns nullable so existing v3 rows can be migrated', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-migrate-store-record-'));
        const dbPath = path.join(tmpDir, 'test.sqlite');
        const outputDir = path.join(tmpDir, 'migrations');
        const cfg = {
            dbConnectionOptions: {
                type: 'better-sqlite3' as const,
                database: dbPath,
                logging: false as const,
            },
            plugins: [StoreRecordMigrationPlugin],
        };
        try {
            // Seed current schema, then rewrite migration_store_record_entity to v3 shape (without storeId)
            // containing an existing row.
            const seed = await generateMigration(cfg, { name: 'seed', outputDir, fromEmpty: true });
            const db = new BetterSqlite3(dbPath);
            db.pragma('foreign_keys = OFF');
            runUpStatements(db, seed as string);
            db.exec('DROP TABLE "migration_store_record_entity"');
            db.exec(
                'CREATE TABLE "migration_store_record_entity" (' +
                    '"createdAt" datetime NOT NULL DEFAULT (datetime(\'now\')), ' +
                    '"updatedAt" datetime NOT NULL DEFAULT (datetime(\'now\')), ' +
                    '"label" varchar NOT NULL, "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL)',
            );
            db.exec(`INSERT INTO "migration_store_record_entity" ("label") VALUES ('legacy-row')`);
            db.pragma('foreign_keys = ON');
            db.close();

            const migrationFile = await generateMigration(cfg, { name: 'add-store-record', outputDir });
            expect(migrationFile).toBeTruthy();
            const content = fs.readFileSync(migrationFile as string, 'utf-8');
            expect(content).toContain('StoreRecord plugin entities');
            // storeId must be added nullable (not NOT NULL) on the recreated table
            expect(content).toMatch(/"storeId" integer(?! NOT NULL)/);

            // Applying the generated statements succeeds with the existing row intact and storeId NULL
            const dbAfter = new BetterSqlite3(dbPath);
            dbAfter.pragma('foreign_keys = OFF');
            runUpStatements(dbAfter, migrationFile as string);
            const rows = dbAfter
                .prepare('SELECT "label", "storeId" FROM "migration_store_record_entity"')
                .all();
            expect(rows).toEqual([{ label: 'legacy-row', storeId: null }]);
            dbAfter.close();

            // Verify withMissingStoreRecordColumnsNullable restores metadata and leaves existing columns untouched
            await ensureConfigLoaded();
            const entities = [...Object.values(coreEntitiesMap), MigrationStoreRecordEntity] as any[];
            setEntityIdStrategy(new AutoIncrementIdStrategy(), entities);
            const ds = await new DataSource({
                type: 'better-sqlite3',
                database: dbPath,
                entities,
            }).initialize();
            try {
                const col = ds.getMetadata(MigrationStoreRecordEntity).findColumnWithPropertyName('storeId');
                expect(col?.isNullable).toBe(false);
                const added = await withMissingStoreRecordColumnsNullable(ds, count =>
                    Promise.resolve(count),
                );
                expect(added).toBe(0);
                expect(col?.isNullable).toBe(false);
            } finally {
                await ds.destroy();
            }
        } finally {
            fs.removeSync(tmpDir);
        }
    }, 60_000);

    it('writes the upgrade of a v3 database with Channels as files which run, and can be run again, one by one', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-migrate-v3-channels-'));
        const dbPath = path.join(tmpDir, 'test.sqlite');
        const outputDir = path.join(tmpDir, 'migrations');
        const cfg = {
            dbConnectionOptions: {
                type: 'better-sqlite3' as const,
                database: dbPath,
                logging: false as const,
            },
        };
        try {
            const seed = await generateMigration(cfg, { name: 'seed', outputDir, fromEmpty: true });
            const db = new BetterSqlite3(dbPath);
            db.pragma('foreign_keys = OFF');
            runUpStatements(db, seed as string);
            // The tables by which the generator tells a v3 database with Channels
            db.exec('DROP TABLE "store"');
            db.exec('CREATE TABLE "channel" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL)');
            db.close();
            fs.removeSync(outputDir);

            const schemaFile = await generateMigration(cfg, {
                name: 'v4-upgrade',
                outputDir,
                v4Upgrade: {
                    customerPools: 'per-seller',
                    defaultChannelAssignments: 'store',
                    defaultChannelIsStorefront: false,
                },
            });
            const files = fs.readdirSync(outputDir);
            const names = files.map(file => file.replace(/^\d+-/, ''));
            expect(names).toEqual([
                'v4-upgrade-1-prepare.ts',
                'v4-upgrade-2-schema.ts',
                'v4-upgrade-3-data.ts',
                'v4-upgrade-4-deferred-schema.ts',
            ]);
            // TypeORM runs migrations in the order of the timestamp of their class name
            const timestamps = files.map(file => Number(file.split('-')[0]));
            expect(timestamps).toEqual(timestamps.map((_, i) => timestamps[0] + i));
            expect(schemaFile).toBe(path.join(outputDir, files[1]));
            const read = (i: number) => fs.readFileSync(path.join(outputDir, files[i]), 'utf-8');
            expect(read(0)).toContain('await prepareChannelsMigration(queryRunner);');
            expect(read(1)).toContain('CREATE TABLE "store"');
            expect(read(1)).not.toContain('prepareChannelsMigration');
            expect(read(1)).not.toContain('migrateChannelsFromV3');
            expect(read(2)).toContain('poolForChannel: customerPoolPreset("per-seller"),');
            expect(read(2)).toContain('defaultChannelAssignments: "store",');
            // removeLegacyChannelTables() copies the Store links added since, as migrateChannelsFromV3() did
            expect(read(2)).toContain('defaultChannelIsStorefront: false,');
            expect(read(3)).toContain(
                [
                    '        await removeLegacyChannelTables(queryRunner, {',
                    '            // From vendure-v4-upgrade.json, when this migration was generated',
                    '            defaultChannelIsStorefront: false,',
                    '        });',
                ].join('\n'),
            );
            for (const i of [0, 1, 2, 3]) {
                expect(read(i)).toContain('Restore the backup of the database taken before the upgrade.');
            }

            // A rolling deployment keeps the v3 tables: there is no fourth file
            fs.removeSync(outputDir);
            await generateMigration(cfg, { name: 'v4-upgrade', outputDir, v4Upgrade: { rolling: true } });
            const rollingFiles = fs.readdirSync(outputDir);
            expect(rollingFiles.map(file => file.replace(/^\d+-/, ''))).toEqual([
                'v4-upgrade-1-prepare.ts',
                'v4-upgrade-2-schema.ts',
                'v4-upgrade-3-data.ts',
            ]);
            // Its lines are kept as a comment, as a later generate can't write them again
            expect(fs.readFileSync(path.join(outputDir, rollingFiles[2]), 'utf-8')).toMatch(
                /^ {8}\/\/ await removeLegacyChannelTables\(queryRunner\);$/m,
            );

            // A decision of the option is checked before any file is written
            fs.removeSync(outputDir);
            await expect(
                generateMigration(cfg, {
                    name: 'v4-upgrade',
                    outputDir,
                    v4Upgrade: { customerPools: 'per-brand' as any },
                }),
            ).rejects.toThrow('"customerPools" in the v4Upgrade option must be one of');
            expect(fs.existsSync(outputDir)).toBe(false);
        } finally {
            fs.removeSync(tmpDir);
        }
    }, 60_000);

    it('writes the upgrade steps of the plugins: before-schema alone first, the others into their migrations', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-migrate-plugin-steps-'));
        const dbPath = path.join(tmpDir, 'test.sqlite');
        const outputDir = path.join(tmpDir, 'migrations');
        const cfg = {
            dbConnectionOptions: {
                type: 'better-sqlite3' as const,
                database: dbPath,
                logging: false as const,
            },
        };
        const step = (phase: UpgradeStep['phase'], name: string, extra: Partial<UpgradeStep> = {}) => ({
            package: '@acme/quotes-plugin',
            version: '1.2.0',
            phase,
            import: '@acme/quotes-plugin/upgrade',
            export: name,
            ...extra,
        });
        const v4UpgradeSteps: UpgradeStep[] = [
            step('before-schema', 'snapshotQuoteTaxes', { description: 'Copies the tax of each Quote' }),
            step('after-channels', 'moveQuotes', { options: { batchSize: 500, currency: 'USD' } }),
            // The name of a core helper of the same migration is imported under another name
            { ...step('finish', 'removeLegacyChannelTables'), package: '@acme/other', import: '@acme/other' },
            step('finish', 'dropQuoteChannels'),
        ];
        const v4Upgrade = { pluginSteps: { '@acme/quotes-plugin': { moveQuotes: { currency: 'EUR' } } } };
        try {
            const seed = await generateMigration(cfg, { name: 'seed', outputDir, fromEmpty: true });
            const db = new BetterSqlite3(dbPath);
            db.pragma('foreign_keys = OFF');
            runUpStatements(db, seed as string);
            db.exec('DROP TABLE "store"');
            db.exec('CREATE TABLE "channel" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL)');
            db.close();
            fs.removeSync(outputDir);

            const prepareFile = await generateMigration(cfg, {
                name: 'v4-upgrade',
                outputDir,
                v4Upgrade,
                v4UpgradeSteps,
            });
            expect(fs.readdirSync(outputDir).map(file => file.replace(/^\d+-/, ''))).toEqual([
                'v4-upgrade-0-prepare.ts',
            ]);
            const prepare = fs.readFileSync(prepareFile as string, 'utf-8');
            expect(prepare).toContain('import { snapshotQuoteTaxes } from "@acme/quotes-plugin/upgrade";');
            expect(prepare).toContain(
                [
                    '        // @acme/quotes-plugin 1.2.0: Copies the tax of each Quote',
                    '        await snapshotQuoteTaxes(queryRunner);',
                ].join('\n'),
            );
            expect(prepare).not.toContain('moveQuotes');
            expect(prepare).toContain('Restore the backup of the database taken before the upgrade.');

            // Until it has run, generating again writes it again
            const className = /export class (V4Upgrade0Prepare\d+)/.exec(prepare)?.[1] ?? '';
            const recorded = new BetterSqlite3(dbPath);
            recorded.exec(
                'CREATE TABLE "migrations" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "timestamp" bigint NOT NULL, "name" varchar NOT NULL)',
            );
            recorded
                .prepare('INSERT INTO "migrations" ("timestamp", "name") VALUES (?, ?)')
                .run(Number(/\d+$/.exec(className)?.[0]), className);
            recorded.close();

            await generateMigration(cfg, { name: 'v4-upgrade', outputDir, v4Upgrade, v4UpgradeSteps });
            const files = fs.readdirSync(outputDir);
            expect(files.map(file => file.replace(/^\d+-/, ''))).toEqual([
                'v4-upgrade-0-prepare.ts',
                'v4-upgrade-1-prepare.ts',
                'v4-upgrade-2-schema.ts',
                'v4-upgrade-3-data.ts',
                'v4-upgrade-4-deferred-schema.ts',
            ]);
            const read = (i: number) => fs.readFileSync(path.join(outputDir, files[i]), 'utf-8');
            const data = read(3);
            expect(data).toContain('import { moveQuotes } from "@acme/quotes-plugin/upgrade";');
            const calls = [
                'await migrateChannelsFromV3(queryRunner',
                '// With the options of "pluginSteps" in vendure-v4-upgrade.json, when this migration was generated',
                [
                    'await moveQuotes(queryRunner, {',
                    '            "batchSize": 500,',
                    '            "currency": "EUR"',
                    '        });',
                ].join('\n'),
            ].map(text => data.indexOf(text));
            expect(calls.every(index => index >= 0)).toBe(true);
            expect([...calls].sort((a, b) => a - b)).toEqual(calls);
            expect(data).not.toContain('dropQuoteChannels');

            const deferred = read(4);
            expect(deferred).toContain(
                'import { removeLegacyChannelTables as removeLegacyChannelTables2 } from "@acme/other";',
            );
            expect(deferred).toContain('import { dropQuoteChannels } from "@acme/quotes-plugin/upgrade";');
            const order = [
                'await removeLegacyChannelTables2(queryRunner);',
                'await dropQuoteChannels(queryRunner);',
                'await removeLegacyChannelTables(queryRunner);',
            ].map(text => deferred.indexOf(text));
            expect(order.every(index => index >= 0)).toBe(true);
            expect([...order].sort((a, b) => a - b)).toEqual(order);
            for (const i of [1, 2]) {
                expect(read(i)).not.toContain('@acme');
            }

            // A rolling deployment writes the finish steps into the comment of the later migration
            for (const file of files.slice(1)) {
                fs.removeSync(path.join(outputDir, file));
            }
            await generateMigration(cfg, {
                name: 'v4-upgrade',
                outputDir,
                v4Upgrade: { ...v4Upgrade, rolling: true },
                v4UpgradeSteps: v4UpgradeSteps.map(s =>
                    s.export === 'dropQuoteChannels' ? { ...s, options: { batchSize: 50 } } : s,
                ),
            });
            const rollingData = fs.readdirSync(outputDir).find(file => file.endsWith('-3-data.ts')) ?? '';
            const rolling = fs.readFileSync(path.join(outputDir, rollingData), 'utf-8');
            expect(rolling).toMatch(/^ {8}\/\/ await dropQuoteChannels\(queryRunner, \{$/m);
            expect(rolling).toMatch(/^ {8}\/\/ {5}"batchSize": 50$/m);
            expect(rolling).not.toContain('import { dropQuoteChannels');
            // Each line of the lines of finish, also each line of a call with options, is a comment
            const up = rolling.slice(rolling.indexOf('// A rolling deployment'), rolling.indexOf('\n   }'));
            for (const line of up.split('\n')) {
                expect(line).toMatch(/^( {8})?\/\//);
            }
        } finally {
            fs.removeSync(tmpDir);
        }
    }, 60_000);

    it('writes no plugin upgrade step on a database which is not a v3 database', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-migrate-plugin-steps-v4-'));
        const outputDir = path.join(tmpDir, 'migrations');
        try {
            const file = await generateMigration(
                {
                    dbConnectionOptions: {
                        type: 'better-sqlite3',
                        database: path.join(tmpDir, 'test.sqlite'),
                    },
                },
                {
                    name: 'initial',
                    outputDir,
                    v4UpgradeSteps: [
                        {
                            package: '@acme/quotes-plugin',
                            phase: 'before-schema',
                            import: '@acme/quotes-plugin',
                            export: 'snapshotQuoteTaxes',
                        },
                    ],
                },
            );
            expect(path.basename(file as string)).toMatch(/^\d+-initial\.ts$/);
            expect(fs.readFileSync(file as string, 'utf-8')).not.toContain('@acme');
        } finally {
            fs.removeSync(tmpDir);
        }
    }, 60_000);

    it('runs prepareChannelsMigration in a file of its own, and its down() refuses', () => {
        const template = getChannelsPrepareTemplate('v4-upgrade-1-prepare', 1700000000000);
        expect(template).toContain('export class V4Upgrade1Prepare1700000000000');
        expect(template).toContain('import { prepareChannelsMigration } from "@vendure/core";');
        expect(template).toContain('await prepareChannelsMigration(queryRunner);');
        expect(template).toContain(
            'throw new Error("The upgrade of the v3 Channels cannot be reverted. Restore the backup of the database taken before the upgrade.");',
        );
    });

    it('writes migrateChannelsFromV3 without poolForChannel, and a place for a custom function, by default', () => {
        const template = getChannelsDataTemplate('v4-upgrade-3-data', 1700000000002);
        expect(template).toContain('import { migrateChannelsFromV3 } from "@vendure/core";');
        expect(template).not.toContain('customerPoolPreset');
        expect(template).toContain(
            [
                '        await migrateChannelsFromV3(queryRunner, {',
                '            // Every Store shares one CustomerPool, so all Customers stay one customer base, as in v3.',
            ].join('\n'),
        );
        expect(template).toMatch(
            /^ {12}\/\/ poolForChannel: channel => String\(channel\.customFields\.region\),$/m,
        );
        // The preview command of the CLI
        expect(template).toContain('preview ("npx vendure migrate upgrade preview") predicts');
        expect(template).not.toMatch(/^ {12}poolForChannel/m);
        expect(template).not.toContain('vendure-v4-upgrade.json, when');
        expect(template).toContain('Restore the backup of the database taken before the upgrade.');
    });

    it('writes the decisions into migrateChannelsFromV3 as literal options', () => {
        const template = getChannelsDataTemplate('v4-upgrade-3-data', 1700000000002, {
            decisions: {
                customerPools: 'per-channel',
                defaultChannelAssignments: 'store',
                defaultChannelIsStorefront: false,
                sellerChannels: { brand: 'seller-and-store' },
            },
        });
        expect(template).toContain(
            'import { customerPoolPreset, migrateChannelsFromV3 } from "@vendure/core";',
        );
        expect(template).toContain(
            [
                '        await migrateChannelsFromV3(queryRunner, {',
                '            // From vendure-v4-upgrade.json, when this migration was generated',
                '            defaultChannelAssignments: "store",',
                '            defaultChannelIsStorefront: false,',
                '            sellerChannels: {"brand":"seller-and-store"},',
                '            poolForChannel: customerPoolPreset("per-channel"),',
                '            // For another split of the customer bases, replace the line above with your own function.',
            ].join('\n'),
        );
        expect(template).not.toContain('removeLegacyChannelTables');
    });

    it('says in the data migration of a rolling deployment that the v3 tables stay', () => {
        const template = getChannelsDataTemplate('v4-upgrade-3-data', 1700000000002, {
            decisions: { rolling: true, defaultChannelIsStorefront: true },
            deferredStatements: [formatted[2]],
        });
        expect(template).toContain('A rolling deployment ("rolling": true in vendure-v4-upgrade.json)');
        // The lines of the later migration, as a comment
        expect(template).toContain(
            [
                '        // // Generated with the schema: these drop the v3 join tables which migrateChannelsFromV3() read',
                '        // await queryRunner.query(`DROP TABLE "api_key_channels_channel"`);',
                '        // await removeLegacyChannelTables(queryRunner, {',
                '        //     // From vendure-v4-upgrade.json, when this migration was generated',
                '        //     defaultChannelIsStorefront: true,',
                '        // });',
            ].join('\n'),
        );
        expect(template).not.toMatch(/^ {8}await removeLegacyChannelTables/m);
        expect(template).not.toContain('import { removeLegacyChannelTables');
    });

    it('drops the v3 join tables after migrateChannelsFromV3, and then calls removeLegacyChannelTables', () => {
        const { afterComposer } = splitChannelsMigrationStatements(queries, formatted);
        const template = getChannelsDeferredSchemaTemplate('v4-upgrade-4-deferred-schema', 1700000000003, {
            statements: afterComposer,
        });
        expect(template).toContain('import { removeLegacyChannelTables } from "@vendure/core";');
        const order = [
            'public async up(',
            formatted[0],
            formatted[2],
            'await removeLegacyChannelTables(queryRunner);',
            'public async down(',
            'Restore the backup of the database taken before the upgrade.',
        ].map(text => template.indexOf(text));
        expect(order.every(index => index >= 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(template).not.toContain(formatted[1]);
    });

    it('imports a step named like an import of the migration under another name', () => {
        const step = (phase: UpgradeStep['phase'], name: string): UpgradeStep => ({
            package: '@acme/quotes-plugin',
            phase,
            import: '@acme/quotes-plugin/upgrade',
            export: name,
        });
        const prepare = getUpgradeStepsPrepareTemplate('v4-upgrade-0-prepare', 1699999999999, {
            steps: [
                step('before-schema', 'QueryRunner'),
                step('before-schema', 'MigrationInterface'),
                step('before-schema', 'queryRunner'),
            ],
        });
        expect(prepare).toContain(
            'import { QueryRunner as QueryRunner2, MigrationInterface as MigrationInterface2, queryRunner as queryRunner2 } from "@acme/quotes-plugin/upgrade";',
        );
        expect(prepare).toContain('import { MigrationInterface, QueryRunner } from "typeorm";');
        expect(prepare).toContain('await QueryRunner2(queryRunner);');
        expect(prepare).toContain('await MigrationInterface2(queryRunner);');
        expect(prepare).toContain('await queryRunner2(queryRunner);');

        const deferred = getChannelsDeferredSchemaTemplate('v4-upgrade-4-deferred-schema', 1700000000003, {
            statements: [],
            upgradeSteps: [step('finish', 'QueryRunner')],
        });
        expect(deferred).toContain(
            'import { QueryRunner as QueryRunner2 } from "@acme/quotes-plugin/upgrade";',
        );
        expect(deferred).toContain('await QueryRunner2(queryRunner);');
    });

    it('passes the entity mapping to migrateChannelsFromV3 and removeLegacyChannelTables as an object literal', () => {
        const entityMapping = {
            mapping: { Review: 'PoolScoped', Banner: null },
            source: 'vendure-v4-entities.json',
            packages: {},
        };
        const data = getChannelsDataTemplate('v4-upgrade-3-data', 1700000000002, { entityMapping });
        const deferred = getChannelsDeferredSchemaTemplate('v4-upgrade-4-deferred-schema', 1700000000003, {
            statements: [],
            entityMapping,
        });
        const mapping = [
            '            // From vendure-v4-entities.json, when this migration was generated',
            '            entities: {',
            '                "Banner": null,',
            '                "Review": "PoolScoped",',
            '            },',
            '        });',
        ].join('\n');
        expect(data).not.toContain('.json"');
        expect(data).toContain(mapping);
        // It drops only the join tables of the plugin entities which the mapping migrated
        expect(deferred).toContain(['await removeLegacyChannelTables(queryRunner, {', mapping].join('\n'));
    });

    it('names the package of each entity that a plugin package declares', () => {
        const data = getChannelsDataTemplate('v4-upgrade-3-data', 1700000000002, {
            entityMapping: {
                mapping: { Brand: 'StoreAware', Quote: 'StoreRecord' },
                source: 'vendure-v4-upgrade.json',
                packages: { Quote: '@acme/quotes-plugin' },
            },
        });
        expect(data).toContain(
            [
                '            // From vendure-v4-upgrade.json and the package.json of the plugins, when this migration was generated',
                '            entities: {',
                '                "Brand": "StoreAware",',
                '                "Quote": "StoreRecord", // @acme/quotes-plugin',
                '            },',
            ].join('\n'),
        );
    });

    it('keeps deduplicateTranslations in the schema migration of the upgrade', () => {
        const template = getTemplate(
            'v4-upgrade-2-schema',
            1700000000001,
            [formatted[1]],
            [],
            ['product_translation'],
        );
        expect(template).toContain('import { deduplicateTranslations } from "@vendure/core";');
        expect(template).not.toContain('migrateChannelsFromV3');
    });

    // A generated migration must compile in a project with the default tsconfig, which has no
    // resolveJsonModule. @vendure/core resolves to the source of the functions it imports.
    it('generates migrations which type-check', () => {
        const pluginStep = (phase: UpgradeStep['phase'], name: string): UpgradeStep => ({
            package: '@acme/quotes-plugin',
            phase,
            import: '@acme/quotes-plugin/upgrade',
            export: name,
            options: { batchSize: 100 },
        });
        const entityMapping = {
            mapping: { Review: 'PoolScoped', Banner: null, Quote: 'StoreRecord', Offer: 'Skip' },
            source: 'vendure-v4-upgrade.json',
            packages: { Quote: '@acme/quotes-plugin' },
            skipped: { Offer: '@acme/offers-plugin' },
        };
        const templates = {
            '1700000000000-v4-upgrade-1-prepare.ts': getChannelsPrepareTemplate(
                'v4-upgrade-1-prepare',
                1700000000000,
            ),
            '1700000000001-v4-upgrade-2-schema.ts': getTemplate(
                'v4-upgrade-2-schema',
                1700000000001,
                ['        await queryRunner.query(`SELECT 1`);'],
                [],
                ['product_translation'],
            ),
            '1700000000000-v4-upgrade-0-prepare.ts': getUpgradeStepsPrepareTemplate(
                'v4-upgrade-0-prepare',
                1699999999999,
                { steps: [pluginStep('before-schema', 'snapshotQuoteTaxes')] },
            ),
            '1700000000002-v4-upgrade-3-data.ts': getChannelsDataTemplate(
                'v4-upgrade-3-data',
                1700000000002,
                {
                    decisions: {
                        customerPools: 'per-seller',
                        sellerChannels: { brand: 'seller' },
                        pluginSteps: { '@acme/quotes-plugin': { moveQuotes: { batchSize: 10 } } },
                    },
                    entityMapping,
                    upgradeSteps: [pluginStep('after-channels', 'moveQuotes')],
                },
            ),
            '1700000000003-v4-upgrade-4-deferred-schema.ts': getChannelsDeferredSchemaTemplate(
                'v4-upgrade-4-deferred-schema',
                1700000000003,
                {
                    statements: ['        await queryRunner.query(`DROP TABLE "api_key_channels_channel"`);'],
                    entityMapping,
                    upgradeSteps: [pluginStep('finish', 'removeLegacyChannelTables')],
                },
            ),
            '1700000000004-v4-upgrade-order-pricing-backfill.ts': getOrderPricingBackfillTemplate(
                'v4-upgrade-order-pricing-backfill',
                1700000000004,
                { v37: false, rescaledLines: 2, quoteColumns: false },
                { v38RescaleRan: true, importedOrders: 'none' },
            ),
        };
        // Inside the package, so that typeorm resolves from its node_modules
        const dir = fs.mkdtempSync(path.join(__dirname, '..', '.migration-template-'));
        try {
            const files = Object.entries(templates).map(([file, template]) => {
                fs.writeFileSync(path.join(dir, file), template);
                return path.join(dir, file);
            });
            const stub = path.join(dir, 'vendure-core.ts');
            const source = (name: string) =>
                path.join(__dirname, 'migration-utils', name).split(path.sep).join('/');
            fs.writeFileSync(
                stub,
                `export { migrateChannelsFromV3, prepareChannelsMigration, removeLegacyChannelTables } from '${source('v4_0_channels')}';\n` +
                    `export { deduplicateTranslations } from '${source('translation-deduplication')}';\n` +
                    `export { customerPoolPreset } from '${source('v4_0_upgrade_decisions')}';\n` +
                    `export { backfillOrderPricingSnapshot } from '${source('v4_0_order_pricing_backfill')}';\n`,
            );
            // The module of the upgrade steps of a plugin
            const steps = path.join(dir, 'quotes-upgrade.ts');
            fs.writeFileSync(
                steps,
                `import type { QueryRunner } from 'typeorm';\n` +
                    ['snapshotQuoteTaxes', 'moveQuotes', 'removeLegacyChannelTables']
                        .map(
                            name =>
                                `export async function ${name}(queryRunner: QueryRunner, options?: { batchSize?: number }): Promise<void> {}\n`,
                        )
                        .join(''),
            );
            const api = new API({ cwd: dir });
            try {
                const program = api.createProgram(files, {
                    noEmit: true,
                    strict: true,
                    skipLibCheck: true,
                    experimentalDecorators: true,
                    emitDecoratorMetadata: true,
                    target: ScriptTarget.ES2021,
                    module: ModuleKind.NodeNext,
                    moduleResolution: ModuleResolutionKind.NodeNext,
                    esModuleInterop: true,
                    paths: { '@vendure/core': [stub], '@acme/quotes-plugin/upgrade': [steps] },
                });
                const diagnostics = files.flatMap(file => [
                    ...program.getSyntacticDiagnostics(file),
                    ...program.getSemanticDiagnostics(file),
                ]);
                expect(formatDiagnostics(diagnostics, program)).toBe('');
            } finally {
                api.close();
            }
        } finally {
            fs.removeSync(dir);
        }
    }, 120_000);
});

// OSS-1835: the migrations that the generator adds after the schema migration of a v3 database.
describe('getOrderPricingBackfillTemplate()', () => {
    const backfill = (upgrade: { v37: boolean; rescaledLines: number }) =>
        getOrderPricingBackfillTemplate('v4-order-pricing-backfill', 1700000000001, upgrade);

    it('runs the backfill outside a transaction', () => {
        const template = backfill({ v37: false, rescaledLines: 0 });
        expect(template).toContain('export class V4OrderPricingBackfill1700000000001');
        expect(template).toContain('transaction = false as const;');
        // TypeORM's migrationsTransactionMode 'all' refuses a migration that sets `transaction`.
        expect(template).toContain('delete the line below and pass { workers: 1 }');
        expect(template).toContain('await backfillOrderPricingSnapshot(queryRunner, {');
        expect(template).toContain('import { backfillOrderPricingSnapshot } from "@vendure/core";');
        expect(template).not.toContain('v38RescaleRan');
    });

    it('passes v38RescaleRan: false on a database from before 3.8', () => {
        expect(backfill({ v37: true, rescaledLines: 0 })).toMatch(/^ {12}v38RescaleRan: false,$/m);
    });

    it('asks for v38RescaleRan when lines were partly cancelled before 3.8', () => {
        const template = backfill({ v37: false, rescaledLines: 3 });
        expect(template).toContain('3 order line(s) were partly cancelled before Vendure 3.8');
        expect(template).toMatch(/^ {12}\/\/ v38RescaleRan: true,$/m);
    });

    it('writes v38RescaleRan and importedOrders from the decisions of the upgrade', () => {
        const template = getOrderPricingBackfillTemplate(
            'v4-order-pricing-backfill',
            1700000000001,
            { v37: false, rescaledLines: 3, quoteColumns: false },
            { v38RescaleRan: true, importedOrders: 'none' },
        );
        expect(template).toContain(
            [
                '            // From vendure-v4-upgrade.json, when this migration was generated',
                '            v38RescaleRan: true,',
            ].join('\n'),
        );
        expect(template).not.toContain('order line(s) were partly cancelled');
        expect(template).toMatch(/^ {12}isImportedOrder: \(\) => false,$/m);
        expect(template).not.toContain('// isImportedOrder');
    });
});

describe('readUpgradeDecisions()', () => {
    let dir: string;
    beforeAll(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-upgrade-decisions-'));
        vi.spyOn(process, 'cwd').mockReturnValue(dir);
    });
    afterAll(() => {
        vi.restoreAllMocks();
        fs.removeSync(dir);
    });
    const write = (decisions: unknown) =>
        fs.writeFileSync(path.join(dir, 'vendure-v4-upgrade.json'), JSON.stringify(decisions));

    it('reads the decisions of the project root', () => {
        write({ customerPools: 'per-channel', v38RescaleRan: false, rolling: true });
        expect(readUpgradeDecisions()).toEqual({
            customerPools: 'per-channel',
            v38RescaleRan: false,
            rolling: true,
        });
    });

    it('refuses an unknown preset before any file is written', () => {
        write({ customerPools: 'per-brand' });
        expect(() => readUpgradeDecisions()).toThrow(
            '"customerPools" in vendure-v4-upgrade.json must be one of "shared", "per-channel", "per-seller", but is "per-brand"',
        );
    });

    it('refuses an unknown key, such as a typo, which would generate the defaults', () => {
        write({ $schema: './schema.json', customerPool: 'per-seller', rollling: true });
        expect(() => readUpgradeDecisions()).toThrow(
            'vendure-v4-upgrade.json has unknown keys: "customerPool", "rollling".',
        );
    });

    it('checks the options of the plugin upgrade steps', () => {
        expect(
            validateUpgradeDecisions(
                { pluginSteps: { '@acme/quotes-plugin': { moveQuotes: { batchSize: 10 } } } },
                'the v4Upgrade option',
            ),
        ).toEqual({ pluginSteps: { '@acme/quotes-plugin': { moveQuotes: { batchSize: 10 } } } });
        expect(() =>
            validateUpgradeDecisions(
                { pluginSteps: { '@acme/quotes-plugin': { moveQuotes: 10 } } },
                'the v4Upgrade option',
            ),
        ).toThrow(
            '"pluginSteps" in the v4Upgrade option: "@acme/quotes-plugin"."moveQuotes" must be an object',
        );
    });

    it('checks the decisions of the option, and names it', () => {
        expect(() => validateUpgradeDecisions({ rolling: 'yes' }, 'the v4Upgrade option')).toThrow(
            '"rolling" in the v4Upgrade option must be true or false, but is "yes"',
        );
    });

    it('takes vendure-v4-entities.json when the decisions have an empty entities mapping', () => {
        fs.writeFileSync(
            path.join(dir, 'vendure-v4-entities.json'),
            JSON.stringify({ Review: 'PoolScoped' }),
        );
        try {
            expect(readChannelsEntityMapping({ entities: {} }, [])).toEqual({
                mapping: { Review: 'PoolScoped' },
                source: 'vendure-v4-entities.json',
                packages: {},
            });
            expect(readChannelsEntityMapping({ entities: { Brand: 'StoreAware' } }, [])).toEqual({
                mapping: { Brand: 'StoreAware' },
                source: 'vendure-v4-upgrade.json',
                packages: {},
            });
        } finally {
            fs.removeSync(path.join(dir, 'vendure-v4-entities.json'));
        }
    });

    it('adds the entities that plugin packages declare, under those of the project', () => {
        const quote = { package: '@acme/quotes-plugin', entity: 'Quote', shape: 'StoreRecord' as const };
        const template = { package: '@acme/quotes-plugin', entity: 'QuoteTemplate', shape: 'Owned' as const };

        expect(readChannelsEntityMapping({}, [quote, template])).toEqual({
            mapping: { Quote: 'StoreRecord', QuoteTemplate: 'Owned' },
            source: undefined,
            packages: { Quote: '@acme/quotes-plugin', QuoteTemplate: '@acme/quotes-plugin' },
        });
        expect(readChannelsEntityMapping({ entities: { Quote: 'Owned' } }, [quote, template])).toEqual({
            mapping: { Quote: 'Owned', QuoteTemplate: 'Owned' },
            source: 'vendure-v4-upgrade.json',
            packages: { QuoteTemplate: '@acme/quotes-plugin' },
        });
        expect(readChannelsEntityMapping({}, [])).toBeUndefined();
    });

    it('refuses an entity of the mapping which is not an entity of the connection, naming its source', () => {
        class Quote {}
        const connection = { entityMetadatas: [{ target: Quote }, { target: 'quote_line' }] } as any;
        const entityMapping = {
            mapping: { Quote: 'StoreRecord', Offer: 'Owned', Brand: 'StoreAware', Note: null },
            source: 'vendure-v4-upgrade.json',
            packages: { Offer: '@acme/offers-plugin' },
        };

        expect(() => assertMappedEntitiesExist(connection, entityMapping)).toThrow(
            'The entity mapping of the upgrade names entities which are not entities of the Vendure config: ' +
                'Brand (vendure-v4-upgrade.json), ' +
                'Offer (declared by @acme/offers-plugin in "vendure.upgrade.entities" of its package.json).',
        );
        // An entry which is not decided yet is reported by migrateChannelsFromV3(), not here
        expect(() =>
            assertMappedEntitiesExist(connection, {
                ...entityMapping,
                mapping: { Quote: 'StoreRecord', Note: null },
            }),
        ).not.toThrow();
        expect(() => assertMappedEntitiesExist(connection, undefined)).not.toThrow();
    });

    it('skips an entity that a package declares or that is not in the config, but not one of its own', () => {
        class Quote {}
        class Brand {}
        const connection = { entityMetadatas: [{ target: Quote }, { target: Brand }] } as any;
        const quote = { package: '@acme/quotes-plugin', entity: 'Quote', shape: 'StoreRecord' as const };
        const offer = { package: '@acme/offers-plugin', entity: 'Offer', shape: 'Owned' as const };

        const entityMapping = readChannelsEntityMapping(
            { entities: { Quote: 'Skip', Offer: 'Skip', Legacy: 'Skip' } },
            [quote, offer],
        );
        expect(entityMapping).toEqual({
            mapping: { Quote: 'Skip', Offer: 'Skip', Legacy: 'Skip' },
            source: 'vendure-v4-upgrade.json',
            packages: {},
            skipped: { Legacy: null, Offer: '@acme/offers-plugin', Quote: '@acme/quotes-plugin' },
        });
        // Quote is in the config and declared by a package, Offer and Legacy are not in the config
        expect(() => assertMappedEntitiesExist(connection, entityMapping)).not.toThrow();

        const own = readChannelsEntityMapping({ entities: { Brand: 'Skip' } }, []);
        expect(own?.skipped).toEqual({ Brand: null });
        expect(() => assertMappedEntitiesExist(connection, own)).toThrow(
            'The entity mapping of the upgrade (vendure-v4-upgrade.json) skips Brand, which is an entity of the ' +
                'Vendure config that no plugin package declares.',
        );
    });

    it('marks each skipped entity in the generated mapping, and does not defer its join table', () => {
        const data = getChannelsDataTemplate('v4-upgrade-3-data', 1700000000002, {
            entityMapping: {
                mapping: { Brand: 'StoreAware', Quote: 'Skip', Legacy: 'Skip' },
                source: 'vendure-v4-upgrade.json',
                packages: {},
                skipped: { Quote: '@acme/quotes-plugin', Legacy: null },
            },
        });
        expect(data).toContain(
            [
                '                "Brand": "StoreAware",',
                '                "Legacy": "Skip", // Skipped: its v3 Channels join table and rows are left as they are',
                '                "Quote": "Skip", // Skipped: its v3 Channels join table and rows are left as they are. ' +
                    'Declared by @acme/quotes-plugin',
            ].join('\n'),
        );
        class Quote {}
        const connection = {
            options: {},
            entityMetadatas: [{ target: Quote, tableNameWithoutPrefix: 'quote' }],
            namingStrategy: { joinTableName: (table: string) => `${table}_channels_channel` },
        } as any;
        expect(getDeferredChannelJoinTables(connection, { Quote: 'Skip' })).toEqual([
            'api_key_channels_channel',
        ]);
    });

    it('refuses packages that declare an entity differently, until the decisions name it', () => {
        const declared = [
            { package: 'a-plugin', entity: 'Quote', shape: 'StoreRecord' as const },
            { package: 'b-plugin', entity: 'Quote', shape: 'Owned' as const },
        ];
        expect(() => readChannelsEntityMapping({}, declared)).toThrow(
            'Plugin packages declare the same v3 Channels entities differently in "vendure.upgrade.entities": ' +
                'Quote (quote_channels_channel) by a-plugin, b-plugin',
        );
        expect(readChannelsEntityMapping({ entities: { Quote: 'StoreRecord' } }, declared)?.mapping).toEqual({
            Quote: 'StoreRecord',
        });
    });

    it('refuses an unknown kind of a seller Channel', () => {
        write({ sellerChannels: { brand: 'seller-and-stor' } });
        expect(() => readUpgradeDecisions()).toThrow(
            'The kind of Channel "brand" in "sellerChannels" of vendure-v4-upgrade.json must be one of "store", "seller", "seller-and-store", but is "seller-and-stor"',
        );
    });

    it('refuses a decision of the wrong type', () => {
        write({ v38RescaleRan: 'yes' });
        expect(() => readUpgradeDecisions()).toThrow('must be true or false');
    });

    it('reads nothing when the project has no file', () => {
        fs.removeSync(path.join(dir, 'vendure-v4-upgrade.json'));
        expect(readUpgradeDecisions()).toBeUndefined();
    });
});

describe('customerPoolPreset()', () => {
    const channel = (code: string, sellerId: ID | null) => ({ code, sellerId }) as unknown as V3Channel;

    it('gives no poolForChannel for one shared pool', () => {
        expect(customerPoolPreset('shared')).toBeUndefined();
    });

    it('gives each Channel a pool of its own', () => {
        expect(customerPoolPreset('per-channel')?.(channel('eu', 2))).toBe('eu');
    });

    it('gives the Channels of one Seller one pool', () => {
        const poolOf = customerPoolPreset('per-seller');
        expect(poolOf?.(channel('eu', 2))).toBe('seller-2');
        expect(poolOf?.(channel('us', 2))).toBe('seller-2');
        expect(poolOf?.(channel('solo', null))).toBe('channel-solo');
        // A Channel without a Seller never shares the pool of a Seller
        expect(poolOf?.(channel('seller-2', null))).toBe('channel-seller-2');
    });
});

describe('getOrderPricingConstraintsTemplate()', () => {
    it('sets the constraints, and reverts them', () => {
        const template = getOrderPricingConstraintsTemplate('v4-order-pricing-constraints', 1700000000002);
        expect(template).toContain('export class V4OrderPricingConstraints1700000000002');
        expect(template).toContain('await finishOrderPricingSnapshotColumns(queryRunner);');
        expect(template).toContain('await revertOrderPricingSnapshotColumns(queryRunner);');
        expect(template).not.toContain('transaction = false');
    });

    // OSS-1839: the constraints migration drops the 3.9 quote columns, which its down() adds back.
    it('adds back the 3.9 quote columns on revert, when the database had them', () => {
        const template = getOrderPricingConstraintsTemplate('v4-order-pricing-constraints', 1700000000002, {
            restoreQuoteColumns: true,
        });
        expect(template).toContain(
            'await revertOrderPricingSnapshotColumns(queryRunner, { restoreQuoteColumns: true });',
        );
    });
});

describe('getTimestamptzMigrationTemplate()', () => {
    it('converts the date columns, and reverts them', () => {
        const template = getTimestamptzMigrationTemplate('v4-upgrade-timestamptz', 1700000000000, 138);
        expect(template).toContain('export class V4UpgradeTimestamptz1700000000000');
        expect(template).toContain(
            'import { migrateTimestampColumnsToTimestamptz, revertTimestamptzMigration } from "@vendure/core";',
        );
        expect(template).toContain('await migrateTimestampColumnsToTimestamptz(queryRunner);');
        expect(template).toContain('await revertTimestamptzMigration(queryRunner);');
        expect(template).toContain('// Converts the 138 date columns which are still `timestamp`');
        // The helper needs a transaction, which is the default for migrations.
        expect(template).not.toContain('transaction = false');
    });
});

/**
 * Reproduces the column and join column naming of `SnakeNamingStrategy` from the
 * `typeorm-naming-strategies` package, e.g. `languageCode` -> `language_code` and
 * `base` -> `base_id`. The package is not a dependency of `@vendure/core`.
 */
class SnakeCaseNamingStrategy extends DefaultNamingStrategy implements NamingStrategyInterface {
    columnName(propertyName: string, customName: string | undefined, embeddedPrefixes: string[]): string {
        return snakeCase(embeddedPrefixes.concat(customName ?? propertyName).join('_'));
    }

    joinColumnName(relationName: string, referencedColumnName: string): string {
        return snakeCase(`${relationName}_${referencedColumnName}`);
    }
}

/**
 * End-to-end: product_translation is recreated without the unique constraint, to match a database
 * created before the constraint existed. In the `withDuplicates: true` cases it also holds duplicate
 * rows. `generateMigration` must de-duplicate product_translation, and no other table, before adding
 * the constraint. After the generated steps run, product_translation must hold one row per
 * (baseId, languageCode) and have the constraint. The suite runs with the default naming strategy
 * and with a snake_case strategy, whose physical column names differ from the entity property
 * names (OSS-856).
 */
describe.each([
    {
        naming: 'default',
        namingStrategy: undefined,
        columnName: (name: string) => name,
        expectedTargets: ['product_translation'],
    },
    {
        naming: 'snake_case',
        namingStrategy: new SnakeCaseNamingStrategy(),
        columnName: snakeCase,
        expectedTargets: [
            {
                tableName: 'product_translation',
                columns: { languageCode: 'language_code', baseId: 'base_id', updatedAt: 'updated_at' },
            },
        ],
    },
])(
    'generateMigration de-duplicates translation tables gaining the unique constraint ($naming naming)',
    ({ naming, namingStrategy, columnName, expectedTargets }) => {
        const col = (propertyName: string) => `"${columnName(propertyName)}"`;

        /** Evaluates the array which the generated migration passes to `deduplicateTranslations`. */
        function extractDeduplicationTargets(migrationFile: string) {
            const src = fs.readFileSync(migrationFile, 'utf-8');
            const args = /await deduplicateTranslations\(queryRunner, ([\s\S]*?)\);\n/.exec(src)?.[1];
            expect(args).toBeDefined();
            // eslint-disable-next-line @typescript-eslint/no-implied-eval
            return new Function(`return ${String(args)};`)();
        }

        describe.each([{ withDuplicates: true }, { withDuplicates: false }])(
            'withDuplicates: $withDuplicates',
            ({ withDuplicates }) => {
                const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `vendure-migrate-dedupe-${naming}-`));
                const dbPath = path.join(tmpDir, 'test.sqlite');
                const outputDir = path.join(tmpDir, 'migrations');
                const config = {
                    dbConnectionOptions: {
                        type: 'better-sqlite3' as const,
                        database: dbPath,
                        logging: false as const,
                        namingStrategy,
                    },
                };

                beforeAll(async () => {
                    // Build the current schema, then recreate product_translation without the unique
                    // constraint. This matches a database created before the constraint existed.
                    // Then insert the test rows.
                    const seed = await generateMigration(config, {
                        name: 'seed',
                        outputDir,
                        fromEmpty: true,
                    });
                    const db = new BetterSqlite3(dbPath);
                    db.pragma('foreign_keys = OFF');
                    runUpStatements(db, seed as string);
                    const { sql: createSql } = db
                        .prepare(
                            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'product_translation'",
                        )
                        .get() as { sql: string };
                    const withoutConstraint = createSql.replace(
                        new RegExp(
                            `,\\s*CONSTRAINT "UQ_[0-9a-f]+" UNIQUE \\(${col('languageCode')}, ${col('baseId')}\\)`,
                        ),
                        '',
                    );
                    expect(withoutConstraint).not.toBe(createSql);
                    db.exec('DROP TABLE "product_translation"');
                    db.exec(withoutConstraint);
                    // The newer duplicate gets the lower id. If `deduplicateTranslations` keeps the newer
                    // duplicate, the row with the latest updatedAt won, not the row with the highest id.
                    const rows = withDuplicates
                        ? [
                              ['2024-06-01 00:00:00', 'en', 'newer duplicate'],
                              ['2024-01-01 00:00:00', 'en', 'older duplicate'],
                              ['2024-01-01 00:00:00', 'de', 'not a duplicate'],
                          ]
                        : [
                              ['2024-01-01 00:00:00', 'en', 'english'],
                              ['2024-01-01 00:00:00', 'de', 'not a duplicate'],
                          ];
                    const insert = db.prepare(
                        `INSERT INTO "product_translation" (${[
                            'createdAt',
                            'updatedAt',
                            'languageCode',
                            'name',
                            'slug',
                            'description',
                            'baseId',
                        ]
                            .map(col)
                            .join(', ')}) VALUES ('2024-01-01 00:00:00', ?, ?, ?, 'p', '', 1)`,
                    );
                    for (const row of rows) {
                        insert.run(...row);
                    }
                    db.close();
                }, 60_000);

                afterAll(() => {
                    fs.removeSync(tmpDir);
                });

                it('emits the de-duplication step for exactly the affected table, and applying it succeeds', async () => {
                    const migrationFile = await generateMigration(config, { name: 'add-unique', outputDir });
                    expect(migrationFile).toBeDefined();
                    const src = fs.readFileSync(migrationFile as string, 'utf-8');
                    expect(src).toContain('import { deduplicateTranslations } from "@vendure/core";');
                    const targets = extractDeduplicationTargets(migrationFile as string);
                    expect(targets).toEqual(expectedTargets);

                    // Run what the migration runs: `deduplicateTranslations` with the generated arguments,
                    // then the generated DDL.
                    const dataSource = await new DataSource({ ...config.dbConnectionOptions }).initialize();
                    const queryRunner = dataSource.createQueryRunner();
                    try {
                        await deduplicateTranslations(queryRunner, targets);
                    } finally {
                        await queryRunner.release();
                        await dataSource.destroy();
                    }
                    const db = new BetterSqlite3(dbPath);
                    db.pragma('foreign_keys = OFF');
                    runUpStatements(db, migrationFile as string);
                    const rows = db
                        .prepare(
                            `SELECT ${col('languageCode')} AS "languageCode", "name" FROM "product_translation" ORDER BY ${col('languageCode')}`,
                        )
                        .all() as Array<{ languageCode: string; name: string }>;
                    expect(rows).toEqual(
                        withDuplicates
                            ? [
                                  { languageCode: 'de', name: 'not a duplicate' },
                                  { languageCode: 'en', name: 'newer duplicate' },
                              ]
                            : [
                                  { languageCode: 'de', name: 'not a duplicate' },
                                  { languageCode: 'en', name: 'english' },
                              ],
                    );
                    const { sql } = db
                        .prepare(
                            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'product_translation'",
                        )
                        .get() as { sql: string };
                    expect(sql).toContain(`UNIQUE (${col('languageCode')}, ${col('baseId')})`);
                    db.close();
                }, 60_000);
            },
        );
    },
);

// OSS-856
describe('deduplicateTranslations() with a missing column', () => {
    async function withTable(
        rows: string[],
        run: (dataSource: DataSource) => Promise<void>,
        languageCodeColumn = 'languageCode',
    ) {
        const dataSource = await new DataSource({
            type: 'better-sqlite3',
            database: ':memory:',
            logging: false,
        }).initialize();
        try {
            await dataSource.query(
                'CREATE TABLE "thing_translation" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, ' +
                    `"${languageCodeColumn}" varchar NOT NULL, "baseId" integer)`,
            );
            for (const row of rows) {
                await dataSource.query(
                    `INSERT INTO "thing_translation" ("${languageCodeColumn}", "baseId") VALUES ('${row}', 1)`,
                );
            }
            await run(dataSource);
        } finally {
            await dataSource.destroy();
        }
    }

    it('throws a clear error when a key column is missing, before counting duplicates', async () => {
        await withTable(
            [],
            async dataSource => {
                await expect(
                    deduplicateTranslations(dataSource.createQueryRunner(), 'thing_translation'),
                ).rejects.toThrow(
                    'Cannot de-duplicate the thing_translation table: it has no column named "languageCode"',
                );
            },
            'language_code',
        );
    });

    it('does nothing, silently, when the table has no duplicates', async () => {
        const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await withTable(['en', 'de'], async dataSource => {
                await deduplicateTranslations(dataSource.createQueryRunner(), 'thing_translation');
                expect(await dataSource.query('SELECT COUNT(*) AS "count" FROM "thing_translation"')).toEqual(
                    [{ count: 2 }],
                );
            });
            expect(consoleLog).not.toHaveBeenCalled();
        } finally {
            consoleLog.mockRestore();
        }
    });

    it('does nothing, silently, when the table does not exist', async () => {
        const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await withTable([], async dataSource => {
                await deduplicateTranslations(dataSource.createQueryRunner(), 'missing_translation');
            });
            expect(consoleLog).not.toHaveBeenCalled();
        } finally {
            consoleLog.mockRestore();
        }
    });

    it('throws a clear error when the table has duplicates', async () => {
        await withTable(['en', 'en'], async dataSource => {
            await expect(
                deduplicateTranslations(dataSource.createQueryRunner(), 'thing_translation'),
            ).rejects.toThrow(
                'Cannot de-duplicate the thing_translation table: it has no column named "updatedAt"',
            );
        });
    });
});

// A table whose `code` was unique on its own, as `facet.code` in v3, and is unique per owner after.
@Entity('unique_code_thing')
class UniqueCodeThingBefore {
    @PrimaryGeneratedColumn() id: number;
    @Column({ unique: true }) code: string;
}

@Entity('unique_code_thing')
@Index(['code', 'owner'], { unique: true })
class UniqueCodeThingAfter {
    @PrimaryGeneratedColumn() id: number;
    @Column() code: string;
    @Column({ default: '' }) owner: string;
}

// On SQLite TypeORM recreates a table to change a column, and kept the unique constraint of a
// column that is no longer unique, so every later generate rebuilt the table.
describe('a column which is no longer unique on SQLite', () => {
    it('loses its unique constraint, and a second generate finds nothing', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-migrate-stale-unique-'));
        const database = path.join(tmpDir, 'test.sqlite');
        try {
            const before = await new DataSource({
                type: 'better-sqlite3',
                database,
                entities: [UniqueCodeThingBefore],
                synchronize: true,
            }).initialize();
            await before.query(`INSERT INTO "unique_code_thing" ("code") VALUES ('a')`);
            await before.destroy();

            const after = await new DataSource({
                type: 'better-sqlite3',
                database,
                entities: [UniqueCodeThingAfter],
            }).initialize();
            try {
                const { upQueries } = await logSchemaChanges(after);
                expect(upQueries.some(q => q.query.includes('temporary_unique_code_thing'))).toBe(true);
                expect(upQueries.some(q => /UNIQUE \("code"\)/.test(q.query))).toBe(false);
                for (const query of upQueries) {
                    await after.query(query.query, query.parameters);
                }
                // Two rows with the same code and different owners are allowed now
                await after.query(`INSERT INTO "unique_code_thing" ("code", "owner") VALUES ('a', 'x')`);
                expect((await logSchemaChanges(after)).upQueries).toEqual([]);
            } finally {
                await after.destroy();
            }
        } finally {
            fs.removeSync(tmpDir);
        }
    });

    it('keeps the unique constraint of a column which the entity declares unique', () => {
        const metadata = {
            tableName: 'thing',
            uniques: [{ columns: [{ databaseName: 'code' }] }],
        } as any;
        const sql =
            'CREATE TABLE "temporary_thing" ("id" integer PRIMARY KEY, "code" varchar NOT NULL, ' +
            '"sku" varchar NOT NULL, CONSTRAINT "UQ_1" UNIQUE ("code"), CONSTRAINT "UQ_2" UNIQUE ("sku"), ' +
            'CONSTRAINT "UQ_3" UNIQUE ("code", "sku"))';
        const [query] = withoutStaleSqliteUniqueConstraints([metadata], [new Query(sql)]);
        expect(query.query).toBe(
            'CREATE TABLE "temporary_thing" ("id" integer PRIMARY KEY, "code" varchar NOT NULL, ' +
                '"sku" varchar NOT NULL, CONSTRAINT "UQ_1" UNIQUE ("code"), CONSTRAINT "UQ_3" UNIQUE ("code", "sku"))',
        );
        const other = new Query(sql.replace('temporary_thing', 'temporary_other'));
        expect(withoutStaleSqliteUniqueConstraints([metadata], [other])[0]).toBe(other);
    });
});

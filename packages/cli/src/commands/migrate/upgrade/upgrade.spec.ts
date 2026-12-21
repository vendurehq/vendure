import { defaultChannelJoinTable, InvalidUpgradeDecisionsError } from '@vendure/common/lib/upgrade-steps';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as typeorm from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../../command-host/__tests__/command-harness.js';

import { loadUpgradeDecisions } from './decisions-file.js';
import { detectUpgradeState, UpgradeStep } from './phase.js';
import { PREFLIGHT_CODES, PreflightInput, runPreflight, versionFindings } from './preflight.js';
import { upgradeStatusDefinition } from './status/upgrade-status.command.js';
import { UpgradeStatusOutput } from './status/upgrade-status.schema.js';
import {
    connectionOptionsFromUrl,
    databaseIdentity,
    openUpgradeConnection,
    SchemaReader,
} from './upgrade-database.js';
import { targetConnectionOptions } from './upgrade-target.js';

const projectCore = vi.hoisted(() => ({ version: '3.9.1' as string | undefined }));

vi.mock('../../../shared/project-core.js', () => ({
    requireFromProjectCore: () => typeorm,
    requireFromProject: (name: string) => {
        if (name === '@vendure/core/package.json' && projectCore.version) {
            return { version: projectCore.version };
        }
        throw new Error(`Cannot find module '${name}'`);
    },
}));

/** A schema in memory, as the phase detection and the preflight read it. */
function fakeSchema(
    tables: Record<string, Record<string, { type?: string; nullable?: boolean; hasNull?: boolean }>>,
    options: { type?: SchemaReader['type']; executed?: string[] } = {},
): SchemaReader {
    return {
        type: options.type ?? 'sqlite',
        hasTable: table => Promise.resolve(table in tables),
        column: (table, column) => {
            const c = tables[table]?.[column];
            return Promise.resolve(
                c ? { type: c.type ?? 'varchar', nullable: c.nullable ?? false } : undefined,
            );
        },
        hasNull: (table, column) => Promise.resolve(!!tables[table]?.[column]?.hasNull),
        tables: () => Promise.resolve(Object.keys(tables)),
        executedMigrations: () => Promise.resolve(options.executed ?? []),
    };
}

const v3Tables = () => ({
    channel: {},
    product: { createdAt: { type: 'timestamp without time zone' } },
    order: { subTotal: {} },
    product_channels_channel: {},
});

const v4Tables = () => ({
    store: {},
    product: { createdAt: { type: 'timestamp with time zone' } },
    order: { pricingStatus: {}, total: {} },
});

function statesOf(steps: Array<{ step: UpgradeStep; state: string }>) {
    return Object.fromEntries(steps.map(s => [s.step, s.state]));
}

describe('detectUpgradeState()', () => {
    it('finds a v3 database, and names the preview as the next step', async () => {
        const state = await detectUpgradeState(fakeSchema(v3Tables(), { type: 'postgres' }));
        expect(state.phase).toBe('v3');
        expect(state.steps.every(s => s.state === 'pending' || s.step === 'plugin-steps-before-schema')).toBe(
            true,
        );
        expect(state.next?.path).toEqual(['migrate', 'upgrade', 'preview']);
    });

    it('lists the before-schema steps of the plugins as pending on a v3 database that has them', async () => {
        const state = await detectUpgradeState(fakeSchema(v3Tables()), { beforeSchemaSteps: true });
        expect(state.phase).toBe('v3');
        expect(statesOf(state.steps)['plugin-steps-before-schema']).toBe('pending');
        const without = await detectUpgradeState(fakeSchema(v3Tables()));
        expect(statesOf(without.steps)['plugin-steps-before-schema']).toBe('not-applicable');
    });

    it('finds a v3 database on which only the 0-prepare migration ran, and names generate', async () => {
        const state = await detectUpgradeState(
            fakeSchema(v3Tables(), { type: 'postgres', executed: ['V4Upgrade0Prepare1700000000000'] }),
            { beforeSchemaSteps: true },
        );
        expect(state.phase).toBe('prepared');
        expect(statesOf(state.steps)['plugin-steps-before-schema']).toBe('done');
        expect(state.next?.path).toEqual(['migrate', 'upgrade', 'generate']);
    });

    it('counts the 0-prepare migration as done after the upgrade', async () => {
        const state = await detectUpgradeState(
            fakeSchema(v4Tables(), { type: 'postgres', executed: ['V4Upgrade0Prepare1700000000000'] }),
        );
        expect(state.phase).toBe('migrated');
        expect(statesOf(state.steps)['plugin-steps-before-schema']).toBe('done');
    });

    it('leaves out the timestamptz step on a database other than Postgres', async () => {
        const state = await detectUpgradeState(fakeSchema(v3Tables()));
        expect(state.phase).toBe('v3');
        expect(statesOf(state.steps).timestamptz).toBe('not-applicable');
    });

    it('finds a partly migrated database: schema done, data and backfill not', async () => {
        const state = await detectUpgradeState(
            fakeSchema({
                ...v3Tables(),
                store: {},
                order: { pricingStatus: {}, total: { nullable: true, hasNull: true } },
            }),
        );
        expect(state.phase).toBe('in-progress');
        expect(statesOf(state.steps)).toEqual({
            'plugin-steps-before-schema': 'not-applicable',
            timestamptz: 'not-applicable',
            'channels-schema': 'done',
            'channels-data': 'pending',
            'order-pricing-schema': 'done',
            'order-pricing-backfill': 'pending',
            'order-pricing-constraints': 'pending',
            'legacy-tables': 'pending',
        });
        expect(state.next?.path).toEqual(['migrate', 'upgrade', 'run']);
    });

    it('finds a rolling deployment that only needs finish', async () => {
        const state = await detectUpgradeState(
            fakeSchema({ ...v4Tables(), channel: {}, v4_seller_channel: {} }, { type: 'postgres' }),
        );
        expect(state.phase).toBe('finish-pending');
        expect(state.next?.path).toEqual(['migrate', 'upgrade', 'finish']);
    });

    it('finds a migrated database, with nothing to do', async () => {
        const state = await detectUpgradeState(fakeSchema(v4Tables(), { type: 'postgres' }));
        expect(state.phase).toBe('migrated');
        expect(state.next).toBeNull();
    });

    it('finds a database without Vendure tables', async () => {
        expect(await detectUpgradeState(fakeSchema({}))).toEqual({ phase: 'empty', steps: [], next: null });
    });
});

describe('runPreflight()', () => {
    const decisions = {
        file: '/p/vendure-v4-upgrade.json',
        exists: false,
        decisions: {},
        entitiesSource: null,
    };
    const input = (overrides: Partial<PreflightInput> = {}): PreflightInput => ({
        db: fakeSchema(v3Tables()),
        phase: 'v3',
        database: { type: 'postgres', host: 'db', database: 'shop' },
        decisions,
        config: { synchronize: false, hasMigrationPatterns: true, migrations: { names: [] } },
        coreVersion: '3.9.0',
        ...overrides,
    });
    const codes = async (overrides: Partial<PreflightInput> = {}) =>
        (await runPreflight(input(overrides))).findings.map(f => `${f.severity} ${f.code}`);

    it('passes a ready v3 database, with only the backup reminder', async () => {
        expect(await codes()).toEqual(['info backup-consent']);
    });

    it('refuses synchronize', async () => {
        expect(
            await codes({
                config: { synchronize: true, hasMigrationPatterns: false, migrations: undefined },
            }),
        ).toContain('blocker synchronize-on');
    });

    it('refuses v3 migrations that have not run', async () => {
        const result = await runPreflight(
            input({
                db: fakeSchema(v3Tables(), { executed: ['A1'] }),
                config: {
                    synchronize: false,
                    hasMigrationPatterns: true,
                    migrations: { names: ['A1', 'B2'] },
                },
            }),
        );
        expect(result.pendingMigrations).toEqual(['B2']);
        expect(result.findings[0]).toMatchObject({ code: 'pending-v3-migrations', severity: 'blocker' });
        expect(result.findings[0].message).toContain('B2');
    });

    it('lists pending migrations without a finding once the upgrade has started', async () => {
        const result = await runPreflight(
            input({
                phase: 'in-progress',
                config: {
                    synchronize: false,
                    hasMigrationPatterns: true,
                    migrations: { names: ['V4Upgrade1'] },
                },
            }),
        );
        expect(result.pendingMigrations).toEqual(['V4Upgrade1']);
        expect(result.findings.map(f => f.code)).toEqual(['backup-consent']);
    });

    it('refuses migration patterns that match nothing on a database with applied migrations', async () => {
        expect(await codes({ db: fakeSchema(v3Tables(), { executed: ['A1'] }) })).toContain(
            'blocker migrations-unmatched',
        );
    });

    it('warns when the migration files cannot be loaded', async () => {
        expect(
            await codes({
                config: {
                    synchronize: false,
                    hasMigrationPatterns: true,
                    migrations: { error: 'Unexpected token' },
                },
            }),
        ).toContain('warning migrations-unreadable');
    });

    it('skips the config checks with --db-url', async () => {
        expect(await codes({ config: undefined })).toEqual(['info config-skipped', 'info backup-consent']);
    });

    it('refuses a plugin join table that the entity mapping does not cover', async () => {
        const db = fakeSchema({
            ...v3Tables(),
            brand_channels_channel: {},
            wishlist_stores: {},
            legacy_x_channels_channel: {},
        });
        const findings = (await runPreflight(input({ db }))).findings;
        const missing = findings.find(f => f.code === PREFLIGHT_CODES.entitiesMappingMissing);
        expect(missing?.message).toContain('brand_channels_channel, legacy_x_channels_channel');
        const mapped = await runPreflight(
            input({
                db,
                decisions: {
                    ...decisions,
                    decisions: {
                        entities: {
                            Brand: 'StoreAware',
                            LegacyThing: { shape: 'Owned', channelJoinTable: 'legacy_x_channels_channel' },
                        },
                    },
                },
            }),
        );
        expect(mapped.findings.map(f => f.code)).not.toContain(PREFLIGHT_CODES.entitiesMappingMissing);
    });

    it('takes the entities that plugin packages declare, under the mapping of the project', async () => {
        const db = fakeSchema({ ...v3Tables(), quote_channels_channel: {}, template_channels: {} });
        const quotes = (shape: 'StoreRecord' | 'Owned', pkg = '@acme/quotes-plugin') => ({
            package: pkg,
            entity: 'Quote',
            shape,
        });
        const declared = {
            ...decisions,
            packageEntities: [
                quotes('StoreRecord'),
                {
                    package: '@acme/quotes-plugin',
                    entity: 'QuoteTemplate',
                    shape: 'Owned' as const,
                    channelJoinTable: 'template_channels',
                },
            ],
        };
        expect(await codes({ db, decisions: declared })).toEqual(['info backup-consent']);

        const overridden = await runPreflight(
            input({ db, decisions: { ...declared, decisions: { entities: { Quote: 'Owned' } } } }),
        );
        expect(overridden.findings[0]).toMatchObject({
            code: PREFLIGHT_CODES.entitiesPackageOverridden,
            severity: 'info',
        });
        expect(overridden.findings[0].message).toContain('Quote (@acme/quotes-plugin: StoreRecord)');

        const conflicting = await runPreflight(
            input({
                db,
                decisions: {
                    ...declared,
                    packageEntities: [...declared.packageEntities, quotes('Owned', '@other/quotes-plugin')],
                },
            }),
        );
        expect(conflicting.findings.map(f => `${f.severity} ${f.code}`)).toEqual([
            'blocker entities-package-conflict',
            'blocker entities-mapping-missing',
            'info backup-consent',
        ]);
        expect(conflicting.findings[0].message).toContain(
            'The packages @acme/quotes-plugin, @other/quotes-plugin declare the v3 Channels entities Quote',
        );
        expect(conflicting.findings[1].message).toContain('quote_channels_channel');
    });

    it('stops blocking on the join table of a skipped entity, and says that it is left', async () => {
        const db = fakeSchema({ ...v3Tables(), quote_channels_channel: {}, legacy_x_channels_channel: {} });
        const skipped = await runPreflight(
            input({
                db,
                decisions: {
                    ...decisions,
                    decisions: {
                        entities: {
                            Quote: 'Skip',
                            LegacyThing: { shape: 'Skip', channelJoinTable: 'legacy_x_channels_channel' },
                        },
                    },
                    packageEntities: [
                        { package: '@acme/quotes-plugin', entity: 'Quote', shape: 'StoreRecord' },
                    ],
                },
            }),
        );

        expect(skipped.findings.map(f => `${f.severity} ${f.code}`)).toEqual([
            'info entities-skipped',
            'info backup-consent',
        ]);
        expect(skipped.findings[0].message).toContain(
            'skips LegacyThing (legacy_x_channels_channel), ' +
                'Quote (quote_channels_channel, declared by @acme/quotes-plugin)',
        );
    });

    it('blocks a short Skip of an entity that packages declare with different join tables', async () => {
        const db = fakeSchema({ ...v3Tables(), a_quote: {}, b_quote: {} });
        const packageEntities = [
            {
                package: 'a-plugin',
                entity: 'Quote',
                shape: 'StoreRecord' as const,
                channelJoinTable: 'a_quote',
            },
            { package: 'b-plugin', entity: 'Quote', shape: 'Owned' as const, channelJoinTable: 'b_quote' },
        ];
        const ambiguous = await runPreflight(
            input({
                db,
                decisions: { ...decisions, decisions: { entities: { Quote: 'Skip' } }, packageEntities },
            }),
        );
        expect(ambiguous.findings[0]).toMatchObject({
            code: PREFLIGHT_CODES.entitiesPackageConflict,
            severity: 'blocker',
        });
        expect(ambiguous.findings[0].message).toContain(
            'skips Quote, which the packages a-plugin, b-plugin declare with different v3 join tables, ' +
                'and does not name the join tables a_quote, b_quote',
        );

        const named = await runPreflight(
            input({
                db,
                decisions: {
                    ...decisions,
                    decisions: {
                        entities: {
                            Quote: { shape: 'Skip', channelJoinTable: 'a_quote' },
                            OtherQuote: { shape: 'Skip', channelJoinTable: 'b_quote' },
                        },
                    },
                    packageEntities,
                },
            }),
        );
        expect(named.findings.map(f => `${f.severity} ${f.code}`)).toEqual([
            'info entities-skipped',
            'info backup-consent',
        ]);
    });

    it('names the default join table of an entity as the naming strategy of TypeORM does', () => {
        const naming = new typeorm.DefaultNamingStrategy();
        for (const entity of ['Quote', 'QuoteTemplate', 'B2BAccount', 'HTMLPage', 'Item2Go', 'ABTest']) {
            const table = naming.tableName(entity, undefined);
            expect(defaultChannelJoinTable(entity)).toBe(
                naming.joinTableName(table, 'channel', 'channels', ''),
            );
        }
    });

    it('checks nothing on a migrated database', async () => {
        expect(
            await codes({
                phase: 'migrated',
                config: { synchronize: true, hasMigrationPatterns: false, migrations: undefined },
            }),
        ).toEqual([]);
    });
});

describe('versionFindings()', () => {
    it('takes 3.7 and later', () => {
        expect(versionFindings('3.7.0')).toEqual([]);
        expect(versionFindings('3.9.2')).toEqual([]);
        expect(versionFindings('4.0.0-next.1')).toEqual([]);
    });

    it('refuses a release before 3.7', () => {
        expect(versionFindings('3.6.4')[0]).toMatchObject({
            code: 'version-unsupported',
            severity: 'blocker',
        });
        expect(versionFindings('2.3.0')[0].code).toBe('version-unsupported');
    });

    it('warns when the version is unknown', () => {
        expect(versionFindings(undefined)[0]).toMatchObject({ code: 'version-unknown', severity: 'warning' });
    });
});

describe('loadUpgradeDecisions()', () => {
    let dir: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-decisions-'));
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const write = (name: string, value: unknown) =>
        fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));

    it('has no decisions without a file', () => {
        expect(loadUpgradeDecisions(dir)).toEqual({
            file: path.join(dir, 'vendure-v4-upgrade.json'),
            exists: false,
            decisions: {},
            entitiesSource: null,
        });
    });

    it('reads every decision', () => {
        const decisions = {
            $schema: './schema.json',
            customerPools: 'per-seller',
            defaultChannelAssignments: 'store',
            defaultChannelIsStorefront: false,
            sellerChannels: { bobs: 'seller' },
            entities: { Brand: 'StoreAware', Note: null },
            importedOrders: 'none',
            v38RescaleRan: true,
            rolling: true,
        };
        write('vendure-v4-upgrade.json', decisions);
        expect(loadUpgradeDecisions(dir)).toMatchObject({
            exists: true,
            decisions,
            entitiesSource: 'decisions',
        });
    });

    it('takes the entity mapping from vendure-v4-entities.json when the decisions have none', () => {
        write('vendure-v4-upgrade.json', { rolling: false });
        write('vendure-v4-entities.json', { Brand: { shape: 'StoreAware', channelJoinTable: 'brands' } });
        expect(loadUpgradeDecisions(dir)).toMatchObject({
            decisions: {
                rolling: false,
                entities: { Brand: { shape: 'StoreAware', channelJoinTable: 'brands' } },
            },
            entitiesSource: 'entities-file',
        });
    });

    it('takes vendure-v4-entities.json when the decisions have an empty entity mapping, as core does', () => {
        write('vendure-v4-upgrade.json', { entities: {} });
        write('vendure-v4-entities.json', { Brand: 'StoreAware' });
        expect(loadUpgradeDecisions(dir)).toMatchObject({
            decisions: { entities: { Brand: 'StoreAware' } },
            entitiesSource: 'entities-file',
        });
    });

    it('takes Skip as the value of an entity, in both files', () => {
        write('vendure-v4-upgrade.json', {
            entities: { Quote: 'Skip', Offer: { shape: 'Skip', channelJoinTable: 'offers' } },
        });
        expect(loadUpgradeDecisions(dir).decisions.entities).toEqual({
            Quote: 'Skip',
            Offer: { shape: 'Skip', channelJoinTable: 'offers' },
        });
        write('vendure-v4-upgrade.json', {});
        write('vendure-v4-entities.json', { Quote: 'Skip' });
        expect(loadUpgradeDecisions(dir).decisions.entities).toEqual({ Quote: 'Skip' });
    });

    it('refuses an unknown key, a wrong value and broken JSON, naming the key', () => {
        write('vendure-v4-upgrade.json', { customerPool: 'shared', rolling: 'yes' });
        let error: InvalidUpgradeDecisionsError | undefined;
        try {
            loadUpgradeDecisions(dir);
        } catch (e) {
            error = e as InvalidUpgradeDecisionsError;
        }
        expect(error).toBeInstanceOf(InvalidUpgradeDecisionsError);
        expect(error?.problems.join('\n')).toMatch(/rolling/);
        expect(error?.problems.join('\n')).toMatch(/customerPool/);
        write('vendure-v4-upgrade.json', '{ nope');
        expect(() => loadUpgradeDecisions(dir)).toThrow(InvalidUpgradeDecisionsError);
    });

    it('reads vendure-v4-entities.json from the working directory, wherever the decisions file is', () => {
        fs.mkdirSync(path.join(dir, 'upgrade'));
        write('upgrade/decisions.json', { rolling: true });
        write('vendure-v4-entities.json', { Brand: 'StoreAware' });
        expect(loadUpgradeDecisions(dir, 'upgrade/decisions.json')).toMatchObject({
            decisions: { rolling: true, entities: { Brand: 'StoreAware' } },
            entitiesSource: 'entities-file',
        });
    });

    it('refuses a decisions file the caller names that does not exist', () => {
        expect(() => loadUpgradeDecisions(dir, 'other.json')).toThrow('does not exist');
    });
});

describe('connectionOptionsFromUrl()', () => {
    it('reads Postgres, MySQL, MariaDB and SQLite URLs', () => {
        expect(connectionOptionsFromUrl('postgresql://u:p@h:5433/shop?schema=v3')).toEqual({
            type: 'postgres',
            url: 'postgresql://u:p@h:5433/shop?schema=v3',
            schema: 'v3',
        });
        expect(connectionOptionsFromUrl('mysql://h/shop')).toMatchObject({ type: 'mysql' });
        expect(connectionOptionsFromUrl('mariadb://h/shop')).toMatchObject({ type: 'mariadb' });
        expect(connectionOptionsFromUrl('sqlite:./data/shop.sqlite')).toEqual({
            type: 'better-sqlite3',
            database: './data/shop.sqlite',
        });
    });

    it('refuses another protocol, a URL without a database and a string that is no URL', () => {
        expect(() => connectionOptionsFromUrl('mongodb://h/shop')).toThrow('"mongodb" is not supported');
        expect(() => connectionOptionsFromUrl('postgres://h')).toThrow('names no database');
        expect(() => connectionOptionsFromUrl('shop')).toThrow('not a URL');
    });

    it('names a database whose URL does not parse, without throwing', () => {
        expect(databaseIdentity({ type: 'postgres', url: 'postgres://u:p#w@/' } as never)).toMatchObject({
            type: 'postgres',
        });
        expect(databaseIdentity({ type: 'postgres', url: 'not a url' } as never)).toEqual({
            type: 'postgres',
        });
    });

    it('names the database without credentials', () => {
        expect(
            databaseIdentity(connectionOptionsFromUrl('postgres://u:secret@h:5433/shop?schema=v3')),
        ).toEqual({
            type: 'postgres',
            host: 'h',
            port: 5433,
            database: 'shop',
            schema: 'v3',
        });
    });
});

describe('vendure migrate upgrade (SQLite)', () => {
    let dir: string;
    let file: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-upgrade-'));
        file = path.join(dir, 'shop.sqlite');
        vi.spyOn(process, 'cwd').mockReturnValue(dir);
        projectCore.version = '3.9.1';
    });
    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    function createDatabase(statements: string[]) {
        const db = new Database(file);
        for (const statement of statements) {
            db.exec(statement);
        }
        db.close();
    }

    const v3Statements = [
        'CREATE TABLE "channel" ("id" integer PRIMARY KEY, "code" varchar)',
        'CREATE TABLE "product" ("id" integer PRIMARY KEY, "createdAt" datetime)',
        'CREATE TABLE "order" ("id" integer PRIMARY KEY, "subTotal" integer)',
        'CREATE TABLE "product_channels_channel" ("productId" integer, "channelId" integer)',
        'CREATE TABLE "migrations" ("id" integer PRIMARY KEY, "timestamp" bigint, "name" varchar)',
        `INSERT INTO "migrations" ("timestamp", "name") VALUES (1, 'V3Init1')`,
    ];

    const status = (input: Record<string, unknown> = {}) =>
        runCommandInHarness(upgradeStatusDefinition, { dbUrl: `sqlite:${file}`, ...input });

    it('reports a v3 database as JSON, and passes its preflight', async () => {
        createDatabase(v3Statements);
        const { envelope, exitCode } = await status();
        expect(exitCode).toBe(0);
        const output = envelope.output as UpgradeStatusOutput;
        expect(output.phase).toBe('v3');
        expect(output.database).toEqual({ type: 'better-sqlite3', database: file });
        expect(output.findings.map(f => f.code)).toEqual(['config-skipped', 'backup-consent']);
        expect(output.decisions).toEqual({
            file: path.join(dir, 'vendure-v4-upgrade.json'),
            exists: false,
            entitiesSource: null,
        });
    });

    it('fails on a blocker: a plugin join table without a mapping', async () => {
        createDatabase([
            ...v3Statements,
            'CREATE TABLE "brand_channels_channel" ("brandId" integer, "channelId" integer)',
        ]);
        const { envelope, exitCode } = await status();
        expect(envelope.status).toBe('failed');
        expect(exitCode).toBe(1);
        expect((envelope.output as UpgradeStatusOutput).findings.map(f => f.code)).toContain(
            'entities-mapping-missing',
        );
    });

    it('fails on a project whose core is older than 3.7', async () => {
        createDatabase(v3Statements);
        projectCore.version = '3.6.2';
        const { envelope } = await status();
        expect((envelope.output as UpgradeStatusOutput).findings[0].code).toBe('version-unsupported');
    });

    it('reports a partly migrated database', async () => {
        createDatabase([
            ...v3Statements,
            'CREATE TABLE "store" ("id" integer PRIMARY KEY)',
            'ALTER TABLE "order" ADD COLUMN "pricingStatus" varchar',
            'ALTER TABLE "order" ADD COLUMN "total" integer',
            'INSERT INTO "order" ("subTotal") VALUES (100)',
        ]);
        const output = (await status()).envelope.output as UpgradeStatusOutput;
        expect(output.phase).toBe('in-progress');
        expect(output.next?.path).toEqual(['migrate', 'upgrade', 'run']);
        expect(statesOf(output.steps)['order-pricing-backfill']).toBe('pending');
    });

    it('says there is nothing to do on a migrated database', async () => {
        createDatabase([
            'CREATE TABLE "store" ("id" integer PRIMARY KEY)',
            'CREATE TABLE "product" ("id" integer PRIMARY KEY, "createdAt" datetime)',
            'CREATE TABLE "order" ("id" integer PRIMARY KEY, "pricingStatus" varchar NOT NULL, "total" integer NOT NULL)',
        ]);
        const { envelope, exitCode } = await status();
        expect(exitCode).toBe(0);
        expect(envelope.output).toMatchObject({ phase: 'migrated', next: null, findings: [] });
    });

    it('refuses an invalid decisions file with its code', async () => {
        createDatabase(v3Statements);
        fs.writeFileSync(path.join(dir, 'vendure-v4-upgrade.json'), JSON.stringify({ rolling: 1 }));
        const { envelope } = await status();
        expect(envelope.error?.code).toBe('migrate.upgrade-decisions-invalid');
    });

    it('refuses a database file that does not exist, and does not create it', async () => {
        const { envelope } = await status();
        expect(envelope.error?.code).toBe('migrate.upgrade-database-unreadable');
        expect(fs.existsSync(file)).toBe(false);
    });

    it('refuses an invalid --db-url', async () => {
        const { envelope } = await status({ dbUrl: 'mongodb://h/shop' });
        expect(envelope.error?.code).toBe('migrate.upgrade-db-url-invalid');
    });

    it('opens the database read-only', async () => {
        createDatabase(v3Statements);
        const connection = await openUpgradeConnection(
            connectionOptionsFromUrl(`sqlite:${file}`),
            dir,
            false,
        );
        try {
            await expect(connection.queryRunner.query('DELETE FROM "channel"')).rejects.toThrow(/readonly/i);
            expect(await connection.reader.executedMigrations()).toEqual(['V3Init1']);
            expect(await connection.reader.tables()).toContain('product_channels_channel');
        } finally {
            await connection.close();
        }
    });
});

describe('targetConnectionOptions()', () => {
    const configured = {
        type: 'postgres',
        host: 'localhost',
        entityPrefix: 'shop_',
        schema: 'v3',
        migrations: ['migrations/*.ts'],
        migrationsTableName: 'shop_migrations',
        synchronize: false,
    } as never;

    it('reads the --db-url database with the prefix, migrations and schema of the config', () => {
        expect(
            targetConnectionOptions(configured, { type: 'postgres', url: 'postgres://reader@db/shop' }),
        ).toEqual({
            type: 'postgres',
            url: 'postgres://reader@db/shop',
            entityPrefix: 'shop_',
            schema: 'v3',
            migrations: ['migrations/*.ts'],
            migrationsTableName: 'shop_migrations',
        });
    });

    it('keeps the schema that the URL names', () => {
        expect(
            targetConnectionOptions(configured, {
                type: 'postgres',
                url: 'postgres://reader@db/shop?schema=live',
                schema: 'live',
            } as never),
        ).toMatchObject({ schema: 'live' });
    });

    it('takes the config schema only for Postgres', () => {
        expect(
            targetConnectionOptions(configured, { type: 'mysql', url: 'mysql://reader@db/shop' }),
        ).not.toHaveProperty('schema');
    });

    it('uses the config without --db-url, and the URL without a config', () => {
        expect(targetConnectionOptions(configured, undefined)).toBe(configured);
        const fromUrl = { type: 'better-sqlite3', database: 'shop.sqlite' } as const;
        expect(targetConnectionOptions(undefined, fromUrl)).toBe(fromUrl);
    });
});

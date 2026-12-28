import { customerPoolPreset, runUpgradePreviews } from '@vendure/core/upgrade';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as typeorm from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../../../command-host/__tests__/command-harness.js';

import { PLUGIN_STEPS_SECTION } from './plugin-step-previews.js';
import { upgradePreviewDefinition } from './upgrade-preview.command.js';
import { compareCounts, PREVIEW_CODES, previewCounts, previewFindings } from './upgrade-preview.findings.js';
import { formatOtherPreviews, formatRoleAssignments } from './upgrade-preview.render.js';
import { output, PREVIEW_SECTIONS, UpgradePreviewOutput } from './upgrade-preview.schema.js';

const V3_SCHEMA = path.join(
    __dirname,
    '../../../../../../core/src/migration-utils/__fixtures__/v3.7-sqlite-schema.sql',
);

const project = vi.hoisted(() => {
    const config: { dbConnectionOptions: Record<string, unknown> } = { dbConnectionOptions: {} };
    // The modules of the upgrade steps of the plugins, by import path
    const modules: Record<string, Record<string, unknown>> = {};
    return { dir: '', config, modules };
});
const bundle = vi.hoisted(() => ({
    runUpgradePreviews: vi.fn(),
    customerPoolPreset: vi.fn(),
}));

vi.mock('../../migration-project.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../../migration-project.js')>()),
    openMigrationProject: () =>
        Promise.resolve({ config: project.config, resolvedBy: 'test', projectDir: '/' }),
}));

vi.mock('../../../../shared/project-core.js', () => ({
    requireFromProjectCore: () => typeorm,
    requireFromProject: (name: string) => {
        if (name === '@vendure/core/package.json') {
            return { version: '3.7.4' };
        }
        if (project.modules[name]) {
            return project.modules[name];
        }
        throw new Error(`Cannot find module '${name}'`);
    },
}));

// The bundle is built into dist. The tests run the same previews from the source of core.
vi.mock('../../../../shared/upgrade-previews/upgrade-previews.js', () => ({
    loadUpgradePreviews: () => Promise.resolve(bundle),
}));

/** A v3.7 SQLite database with two Channels, and an Administrator with a Role on the default Channel. */
async function createV3Database(file: string, extraStatements: string[] = []) {
    const dataSource = new typeorm.DataSource({ type: 'better-sqlite3', database: file });
    await dataSource.initialize();
    const statements = fs
        .readFileSync(V3_SCHEMA, 'utf-8')
        .split('\n')
        .filter(line => !line.startsWith('--'))
        .join('\n')
        .split(/;\n/)
        .filter(statement => statement.trim());
    const channel = (code: string) =>
        `INSERT INTO "channel" ("code", "token", "defaultLanguageCode", "availableLanguageCodes",
            "defaultCurrencyCode", "availableCurrencyCodes", "pricesIncludeTax", "sellerId")
         VALUES ('${code}', '${code}', 'en', 'en', 'USD', 'USD', 0, 1)`;
    for (const statement of [
        ...statements,
        `INSERT INTO "seller" ("name") VALUES ('Default seller')`,
        channel('__default_channel__'),
        channel('uk'),
        `INSERT INTO "global_settings" ("availableLanguages") VALUES ('en')`,
        `INSERT INTO "role" ("code", "description", "permissions") VALUES ('catalog', 'Catalog', 'Authenticated,ReadCatalog')`,
        `INSERT INTO "role_channels_channel" ("roleId", "channelId") VALUES (1, 1)`,
        `INSERT INTO "user" ("identifier") VALUES ('head-office@example.com')`,
        `INSERT INTO "administrator" ("firstName", "lastName", "emailAddress", "userId") VALUES ('H', 'O', 'head-office@example.com', 1)`,
        `INSERT INTO "user_roles_role" ("userId", "roleId") VALUES (1, 1)`,
        ...extraStatements,
    ]) {
        await dataSource.query(statement);
    }
    await dataSource.destroy();
}

function writeJson(name: string, value: unknown) {
    fs.writeFileSync(path.join(project.dir, name), JSON.stringify(value));
}

const preview = (input: Record<string, unknown> = {}) => runCommandInHarness(upgradePreviewDefinition, input);

describe('vendure migrate upgrade preview', () => {
    let file: string;

    beforeEach(() => {
        project.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-upgrade-preview-'));
        vi.spyOn(process, 'cwd').mockReturnValue(project.dir);
        file = path.join(project.dir, 'shop.sqlite');
        project.config = { dbConnectionOptions: { type: 'better-sqlite3', database: file } };
        bundle.runUpgradePreviews.mockReset().mockImplementation(runUpgradePreviews);
        bundle.customerPoolPreset.mockReset().mockImplementation(customerPoolPreset);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(project.dir, { recursive: true, force: true });
    });

    it('runs every section on a v3 database, and needs the open decisions from a person', async () => {
        await createV3Database(file);
        const before = fs.readFileSync(file);

        const { envelope, exitCode } = await preview();

        expect(envelope.status).toBe('incomplete');
        expect(exitCode).toBe(3);
        const result = output.parse(envelope.output);
        expect(result.sections).toEqual([
            'channels',
            'role-assignments',
            'slug-conflicts',
            'timestamptz',
            'order-pricing',
            'stock-settings',
            'plugin-steps',
        ]);
        expect(result.previews.pluginSteps).toEqual([]);
        expect(result.previews.channels?.after.stores).toBe(2);
        expect(result.previews.roleAssignments?.defaultChannelGrants.assignmentCount).toBe(1);
        expect(result.previews.orderPricing?.orders).toBe(0);
        expect(result.previews.orderPricing?.detachedShippingLines).toBe(0);
        expect(result.previews.stockSettings?.trackInventory.globalValue).toBe(true);
        expect(result.counts).toMatchObject({
            'channels.before.channels': 2,
            'channels.after.stores': 2,
            'roleAssignments.defaultChannelGrants': 1,
        });
        const decisions = result.findings.filter(f => f.severity === 'decision').map(f => f.code);
        expect(decisions).toEqual([PREVIEW_CODES.defaultChannelAssignments, PREVIEW_CODES.customerPools]);
        expect(envelope.needs).toEqual([
            expect.objectContaining({
                kind: 'person',
                action: 'decide',
                code: PREVIEW_CODES.defaultChannelAssignments,
            }),
            expect.objectContaining({ kind: 'person', code: PREVIEW_CODES.customerPools }),
        ]);
        expect(fs.readFileSync(file).equals(before)).toBe(true);
    });

    it('is ok once the decisions file answers the decisions, and passes them to the previews', async () => {
        await createV3Database(file);
        writeJson('vendure-v4-upgrade.json', {
            defaultChannelAssignments: 'store',
            customerPools: 'shared',
            sellerChannels: { uk: 'store' },
            entities: { BuyerAccount: 'PoolScoped' },
        });
        // A plugin package declares the shape of its entity
        writeJson('package.json', {
            name: 'shop',
            dependencies: { '@vendure/core': '4.0.0', '@acme/quotes-plugin': '1.0.0' },
        });
        const pluginDir = path.join(project.dir, 'node_modules/@acme/quotes-plugin');
        fs.mkdirSync(pluginDir, { recursive: true });
        fs.writeFileSync(
            path.join(pluginDir, 'package.json'),
            JSON.stringify({
                name: '@acme/quotes-plugin',
                version: '1.2.0',
                vendure: { upgrade: { entities: { Quote: 'StoreRecord' } } },
            }),
        );

        const { envelope, exitCode } = await preview();

        expect(envelope.status).toBe('ok');
        expect(exitCode).toBe(0);
        expect(bundle.runUpgradePreviews.mock.calls[0][1]).toEqual({
            only: [
                'channels',
                'roleAssignments',
                'slugConflicts',
                'timestamptz',
                'orderPricing',
                'stockSettings',
            ],
            defaultChannelAssignments: 'store',
            sellerChannels: { uk: 'store' },
            // With the join table of each entity, which the preview cannot read from the v4 entities
            entities: {
                BuyerAccount: { shape: 'PoolScoped', channelJoinTable: 'buyer_account_channels_channel' },
                Quote: { shape: 'StoreRecord', channelJoinTable: 'quote_channels_channel' },
            },
        });
        const result = envelope.output as UpgradePreviewOutput;
        expect(result.pluginEntities).toEqual([
            {
                entity: 'BuyerAccount',
                shape: 'PoolScoped',
                channelJoinTable: 'buyer_account_channels_channel',
                source: 'project',
            },
            {
                entity: 'Quote',
                shape: 'StoreRecord',
                channelJoinTable: 'quote_channels_channel',
                source: 'package',
                package: '@acme/quotes-plugin',
                version: '1.2.0',
            },
        ]);
        expect(result.previews.roleAssignments?.defaultChannelGrants.defaultChannelAssignments).toBe('store');
    });

    // OSS-2097 — migrateStoreRecordEntity() leaves such a row without a Store
    it('lists the rows of plugin entities that are in no Channel', async () => {
        const withChannels = (table: string, column: string) => [
            `CREATE TABLE "${table}" ("id" integer PRIMARY KEY)`,
            `CREATE TABLE "${table}_channels_channel" (
                "${column}" integer NOT NULL REFERENCES "${table}" ("id"),
                "channelId" integer NOT NULL REFERENCES "channel" ("id"),
                PRIMARY KEY ("${column}", "channelId"))`,
            `INSERT INTO "${table}" ("id") VALUES (1), (2), (3)`,
            `INSERT INTO "${table}_channels_channel" SELECT 1, MIN("id") FROM "channel"`,
        ];
        await createV3Database(file, [
            ...withChannels('quote', 'quoteId'),
            ...withChannels('brand', 'brandId'),
            ...withChannels('address_note', 'addressNoteId'),
        ]);
        writeJson('vendure-v4-upgrade.json', {
            defaultChannelAssignments: 'global',
            customerPools: 'shared',
            sellerChannels: { uk: 'store' },
            // The rows of a Child follow their parent, so it does not matter that they have no Channel
            entities: { Quote: 'StoreRecord', Brand: 'StoreAware', AddressNote: 'Child' },
        });

        const { envelope } = await preview({ only: ['channels'] });

        const result = envelope.output as UpgradePreviewOutput;
        expect(result.previews.channels?.report.review.entityRowsInNoChannel).toEqual([
            { entity: 'Brand', shape: 'StoreAware', rows: 2, sampleIds: ['2', '3'] },
            { entity: 'Quote', shape: 'StoreRecord', rows: 2, sampleIds: ['2', '3'] },
        ]);
        const finding = result.findings.find(f => f.code === 'plugin-rows-in-no-channel');
        expect(finding?.severity).toBe('warning');
        expect(finding?.message).toContain('Quote: 2 rows (ids 2, 3)');
        expect(finding?.message).not.toContain('Brand');
    });

    describe('the upgrade steps of the plugins', () => {
        /** A project with an installed plugin package that declares the steps. */
        function installPlugin(steps: unknown[]) {
            writeJson('package.json', {
                name: 'shop',
                dependencies: { '@vendure/core': '4.0.0', '@acme/quotes-plugin': '1.0.0' },
            });
            const dir = path.join(project.dir, 'node_modules/@acme/quotes-plugin');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(
                path.join(dir, 'package.json'),
                JSON.stringify({
                    name: '@acme/quotes-plugin',
                    version: '1.2.0',
                    vendure: { upgrade: { steps } },
                }),
            );
        }

        afterEach(() => {
            for (const name of Object.keys(project.modules)) {
                delete project.modules[name];
            }
        });

        it('runs the preview of each step read-only, with the options of the decisions file', async () => {
            await createV3Database(file);
            installPlugin([
                {
                    phase: 'before-schema',
                    import: '@acme/quotes-plugin/upgrade',
                    export: 'snapshotQuotes',
                    description: 'Copies the tax of each Quote',
                },
                {
                    phase: 'after-channels',
                    import: '@acme/quotes-plugin/upgrade',
                    export: 'moveQuotes',
                    options: { batchSize: 500, currency: 'USD' },
                    preview: 'previewMoveQuotes',
                },
            ]);
            writeJson('vendure-v4-upgrade.json', {
                defaultChannelAssignments: 'global',
                customerPools: 'shared',
                pluginSteps: { '@acme/quotes-plugin': { moveQuotes: { currency: 'EUR' } } },
            });
            const previewMoveQuotes = vi.fn(async (queryRunner: typeorm.QueryRunner, options: unknown) => {
                const [{ n }] = await queryRunner.query('SELECT COUNT(*) AS n FROM "channel"');
                // The connection is read-only
                await expect(queryRunner.query('DELETE FROM "channel"')).rejects.toThrow();
                return {
                    summary: `Moves the Quotes of ${String(n)} Channels`,
                    findings: [{ code: 'quotes-without-owner', severity: 'warning', message: '2 Quotes' }],
                };
            });
            project.modules['@acme/quotes-plugin/upgrade'] = {
                snapshotQuotes: () => Promise.resolve(),
                moveQuotes: () => Promise.resolve(),
                previewMoveQuotes,
            };

            const { envelope } = await preview();

            expect(envelope.status, JSON.stringify(envelope.error)).toBe('ok');
            expect(previewMoveQuotes.mock.calls[0][1]).toEqual({ batchSize: 500, currency: 'EUR' });
            const result = envelope.output as UpgradePreviewOutput;
            expect(result.previews.pluginSteps).toEqual([
                expect.objectContaining({
                    package: '@acme/quotes-plugin',
                    export: 'snapshotQuotes',
                    phase: 'before-schema',
                    summary: null,
                }),
                expect.objectContaining({
                    export: 'moveQuotes',
                    phase: 'after-channels',
                    summary: 'Moves the Quotes of 2 Channels',
                }),
            ]);
            expect(result.findings).toContainEqual(
                expect.objectContaining({
                    code: '@acme/quotes-plugin:quotes-without-owner',
                    severity: 'warning',
                }),
            );
        });

        it('needs a decision a step asks for, and blocks on a step its module does not export', async () => {
            await createV3Database(file);
            installPlugin([
                {
                    phase: 'after-channels',
                    import: '@acme/quotes-plugin/upgrade',
                    export: 'moveQuotes',
                    preview: 'previewMoveQuotes',
                },
                { phase: 'finish', import: '@acme/quotes-plugin/upgrade', export: 'dropLegacyQuotes' },
            ]);
            writeJson('vendure-v4-upgrade.json', {
                defaultChannelAssignments: 'global',
                customerPools: 'shared',
                pluginSteps: { '@acme/quotes-plugin': { moveQuote: {} } },
            });
            const previewMoveQuotes = vi.fn((_queryRunner: typeorm.QueryRunner, _options?: unknown) =>
                Promise.resolve({
                    summary: 'Moves 3 Quotes',
                    findings: [{ code: 'currency', severity: 'decision', message: 'Which currency?' }],
                }),
            );
            project.modules['@acme/quotes-plugin/upgrade'] = {
                moveQuotes: () => Promise.resolve(),
                previewMoveQuotes,
            };

            const { envelope } = await preview({ only: ['plugin-steps'] });

            // A step without options is called without them, and so is its preview
            expect(previewMoveQuotes.mock.calls[0][1]).toBeUndefined();
            expect(bundle.runUpgradePreviews).not.toHaveBeenCalled();
            expect(envelope.status).toBe('failed');
            const result = envelope.output as UpgradePreviewOutput;
            expect(result.sections).toEqual(['plugin-steps']);
            const codes = result.findings.map(f => [f.code, f.severity]);
            expect(codes).toEqual(
                expect.arrayContaining([
                    ['plugin-step-decisions-unknown', 'warning'],
                    ['@acme/quotes-plugin:currency', 'decision'],
                    ['plugin-step-missing', 'blocker'],
                ]),
            );
            const decision = result.findings.find(f => f.code === '@acme/quotes-plugin:currency');
            expect(decision?.fix?.description).toContain('"pluginSteps"');
        });

        it('refuses an invalid declaration with a coded error', async () => {
            await createV3Database(file);
            installPlugin([{ phase: 'after-schema', import: 'other-package', export: 'moveQuotes' }]);

            const { envelope } = await preview();

            expect(envelope.status).toBe('error');
            expect(envelope.error?.code, envelope.error?.message).toBe('migrate.upgrade-steps-invalid');
        });

        it('says that the package.json of the project is not valid JSON', async () => {
            await createV3Database(file);
            fs.writeFileSync(path.join(project.dir, 'package.json'), '{ "name": ');

            const { envelope } = await preview();

            expect(envelope.status).toBe('error');
            expect(envelope.error?.code).toBe('migrate.upgrade-steps-invalid');
            expect(envelope.error?.message).toContain('package.json is not valid JSON');
            expect(envelope.error?.message).not.toContain('declares in "vendure.upgrade"');
        });
    });

    it('lets the flags override the decisions file', async () => {
        await createV3Database(file);
        writeJson('vendure-v4-upgrade.json', {
            defaultChannelAssignments: 'store',
            sellerChannels: { uk: 'seller' },
        });

        await preview({ defaultChannelAssignments: 'global', store: ['uk'], only: ['channels'] });

        expect(bundle.runUpgradePreviews.mock.calls[0][1]).toMatchObject({
            only: ['channels'],
            defaultChannelAssignments: 'global',
            sellerChannels: { uk: 'store' },
        });
    });

    it("applies the customerPools preset of the decisions file with core's customerPoolPreset", async () => {
        await createV3Database(file);
        writeJson('vendure-v4-upgrade.json', {
            customerPools: 'per-channel',
            defaultChannelAssignments: 'global',
        });

        const { envelope } = await preview({ only: ['channels'] });

        expect(bundle.customerPoolPreset).toHaveBeenCalledWith('per-channel');
        expect(bundle.runUpgradePreviews.mock.calls[0][1].poolForChannel).toEqual(expect.any(Function));
        expect((envelope.output as UpgradePreviewOutput).previews.channels?.pools).toEqual(
            expect.arrayContaining(['__default_channel__', 'uk']),
        );
    });

    // The pre-upgrade role assignment preview: it reads an unchanged v3 database, without the
    // project's core, and cannot write
    it('runs only the role assignment preview with --only role-assignments', async () => {
        await createV3Database(file);
        const before = fs.readFileSync(file);

        const { envelope } = await preview({
            only: ['role-assignments'],
            defaultChannelAssignments: 'global',
        });

        expect(envelope.status).toBe('ok');
        const result = envelope.output as UpgradePreviewOutput;
        expect(result.sections).toEqual(['role-assignments']);
        expect(Object.keys(result.previews)).toEqual(['roleAssignments']);
        expect(result.previews.roleAssignments?.migration).toEqual({ userCount: 1, assignmentCount: 1 });
        expect(result.previews.roleAssignments?.defaultChannelGrants.users).toEqual([
            { userId: '1', identifier: 'head-office@example.com', roleCodes: ['catalog'] },
        ]);
        expect(fs.readFileSync(file).equals(before)).toBe(true);
    });

    it('writes the preview with --out, and compares the counts with --compare', async () => {
        await createV3Database(file);
        writeJson('vendure-v4-upgrade.json', {
            defaultChannelAssignments: 'global',
            customerPools: 'shared',
        });

        const saved = await preview({ out: 'previews/before.json' });
        expect((saved.envelope.output as UpgradePreviewOutput).outputFile).toBe(
            path.join(project.dir, 'previews/before.json'),
        );
        const same = await preview({ compare: 'previews/before.json' });
        expect(same.envelope.status).toBe('ok');
        expect((same.envelope.output as UpgradePreviewOutput).comparison).toMatchObject({
            matches: true,
            differences: [],
        });

        // A third Channel changes the counts
        const dataSource = new typeorm.DataSource({ type: 'better-sqlite3', database: file });
        await dataSource.initialize();
        await dataSource.query(
            `INSERT INTO "channel" ("code", "token", "defaultLanguageCode", "availableLanguageCodes",
                "defaultCurrencyCode", "availableCurrencyCodes", "pricesIncludeTax", "sellerId")
             VALUES ('de', 'de', 'en', 'en', 'EUR', 'EUR', 0, 1)`,
        );
        await dataSource.destroy();
        const changed = await preview({ compare: 'previews/before.json' });

        expect(changed.envelope.status).toBe('failed');
        expect(changed.exitCode).toBe(1);
        expect((changed.envelope.output as UpgradePreviewOutput).comparison?.differences).toContainEqual({
            count: 'channels.after.stores',
            saved: 2,
            current: 3,
        });
    });

    it('fails --compare when the two previews share no section', async () => {
        await createV3Database(file);
        writeJson('vendure-v4-upgrade.json', {
            defaultChannelAssignments: 'global',
            customerPools: 'shared',
        });
        await preview({ only: ['role-assignments'], out: 'roles.json' });

        const { envelope, exitCode } = await preview({ only: ['stock-settings'], compare: 'roles.json' });

        expect(envelope.status).toBe('failed');
        expect(exitCode).toBe(1);
        expect((envelope.output as UpgradePreviewOutput).comparison).toMatchObject({
            matches: false,
            compared: 0,
        });
    });

    it('refuses a --compare file without counts', async () => {
        writeJson('other.json', { hello: 1 });
        const { envelope } = await preview({ compare: 'other.json' });
        expect(envelope.error?.code).toBe('migrate.upgrade-preview-compare-invalid');
    });

    it('refuses a database which the v4 migration has changed', async () => {
        await createV3Database(file, [`CREATE TABLE "store" ("id" integer PRIMARY KEY)`]);
        const { envelope } = await preview();
        expect(envelope.error?.code).toBe('migrate.upgrade-preview-not-v3');
        expect(bundle.runUpgradePreviews).not.toHaveBeenCalled();
    });

    it('fails on a preflight blocker, such as synchronize', async () => {
        await createV3Database(file);
        project.config.dbConnectionOptions.synchronize = true;
        writeJson('vendure-v4-upgrade.json', {
            defaultChannelAssignments: 'global',
            customerPools: 'shared',
        });
        const { envelope, exitCode } = await preview({ only: ['stock-settings'] });
        expect(envelope.status).toBe('failed');
        expect(exitCode).toBe(1);
        expect((envelope.output as UpgradePreviewOutput).findings[0].code).toBe('synchronize-on');
    });

    it('reads the database of --db-url with the entityPrefix of the config', async () => {
        await createV3Database(file);
        project.config = {
            dbConnectionOptions: { type: 'postgres', host: 'elsewhere', entityPrefix: '' },
        };
        const { envelope } = await preview({ dbUrl: `sqlite:${file}`, only: ['stock-settings'] });
        expect(envelope.status).toBe('ok');
        expect((envelope.output as UpgradePreviewOutput).database).toEqual({
            type: 'better-sqlite3',
            database: file,
        });
    });

    it('refuses a Channel given two kinds', async () => {
        const { envelope } = await preview({ seller: ['uk'], store: ['uk'] });
        expect(envelope.status).toBe('error');
        expect(envelope.error?.message).toContain('"uk" is given two kinds');
    });

    it('refuses an invalid decisions file', async () => {
        writeJson('vendure-v4-upgrade.json', { customerPools: 'everywhere' });
        const { envelope } = await preview();
        expect(envelope.error?.code).toBe('migrate.upgrade-decisions-invalid');
        expect(envelope.error?.message).toContain('customerPools');
    });

    it('never writes the database', () => {
        expect(upgradePreviewDefinition.behavior).toBe('readonly');
    });
});

describe('the counts of a preview', () => {
    it('compares the sections that both previews ran, in full', () => {
        expect(
            compareCounts(
                { 'channels.a': 1, 'channels.b': 2, 'channels.gone': 3, slugConflicts: 0 },
                { 'channels.a': 1, 'channels.b': 5, 'orderPricing.orders': 4 },
            ),
        ).toEqual({
            matches: false,
            compared: 3,
            differences: [
                { count: 'channels.b', saved: 2, current: 5 },
                // Its v3 table is gone, so the current preview has no count
                { count: 'channels.gone', saved: 3, current: null },
            ],
            notCompared: ['orderPricing.orders', 'slugConflicts'],
        });
    });

    it('does not match previews that share no section', () => {
        expect(
            compareCounts({ 'roleAssignments.users': 1 }, { 'stockSettings.channelsToOverwrite': 0 }),
        ).toEqual({
            matches: false,
            compared: 0,
            differences: [],
            notCompared: ['roleAssignments.users', 'stockSettings.channelsToOverwrite'],
        });
    });

    it('leaves out the counts of tables that do not exist', () => {
        const counts = previewCounts({
            orderPricing: {
                orders: 3,
                detachedShippingLines: 2,
                detachedOrderLines: 4,
                detachedSurcharges: 0,
                v38: { ran: true, rescaledLines: 1 },
                v39QuoteColumns: false,
                upgradePlugin: { missing: [], stagedOrders: 0 },
            },
            slugConflicts: [],
        });
        expect(counts).toEqual({
            'orderPricing.orders': 3,
            'orderPricing.detachedShippingLines': 2,
            'orderPricing.detachedOrderLines': 4,
            'orderPricing.detachedSurcharges': 0,
            'orderPricing.v38RescaledLines': 1,
            slugConflicts: 0,
        });
    });
});

describe('the order pricing section', () => {
    const orderPricing = (detachedShippingLines: number, detachedOrderLines = 0) => ({
        orders: 3,
        detachedShippingLines,
        detachedOrderLines,
        detachedSurcharges: 0,
        v38: { ran: true, rescaledLines: 0 },
        v39QuoteColumns: false,
        upgradePlugin: { missing: [], stagedOrders: 0 },
    });

    it('names the rows of no Order, when there are any', () => {
        expect(formatOtherPreviews({ orderPricing: orderPricing(2, 1) }).slice(0, 2)).toEqual([
            'Order pricing: 3 Orders to convert',
            '  rows of no Order, kept and also converted: 1 order line, 2 shipping lines',
        ]);
        expect(formatOtherPreviews({ orderPricing: orderPricing(0) }).join('\n')).not.toContain(
            'rows of no Order',
        );
    });
});

describe('the timestamptz section', () => {
    const timestamptz = (
        overrides: Partial<NonNullable<UpgradePreviewOutput['previews']['timestamptz']>> = {},
    ) => ({
        sessionTimezone: 'UTC',
        processTimezone: 'Europe/Vienna',
        columns: [{ schema: 'public', table: 'order', column: 'createdAt', filledByDatabase: true }],
        offsetByMonth: [{ month: '2026-01', hours: 0, orders: 40, conclusive: true }],
        mismatches: [],
        partitionKeyColumns: [],
        ...overrides,
    });
    const findings = (overrides: Parameters<typeof timestamptz>[0]) =>
        previewFindings({ timestamptz: timestamptz(overrides) }, { decisions: {} });

    it('has no finding when the migration takes the timezones and the tables', () => {
        expect(findings({})).toEqual([]);
    });

    it('names processTimezone when the data was not written in the timezone of this process', () => {
        const [finding, ...others] = findings({
            mismatches: [
                { month: '2026-01', hours: 0, expectedHours: 1, orders: 40 },
                { month: '2026-07', hours: 0, expectedHours: 2, orders: 41 },
            ],
        });
        expect(others).toEqual([]);
        expect(finding).toMatchObject({ code: 'timestamptz-process-timezone', severity: 'warning' });
        expect(finding.message).toContain('Europe/Vienna');
        expect(finding.message).toContain('2026-01: 0h, expected 1h; 2026-07: 0h, expected 2h');
        // No offset in any month: the process ran in the timezone of the session
        expect(finding.fix?.description).toContain("processTimezone: 'UTC'");
    });

    it('does not guess the timezone when the orders show an offset', () => {
        const finding = findings({
            offsetByMonth: [{ month: '2026-01', hours: 9, orders: 40, conclusive: true }],
            mismatches: [{ month: '2026-01', hours: 9, expectedHours: 1, orders: 40 }],
        }).find(f => f.code === 'timestamptz-process-timezone');
        expect(finding?.fix?.description).toContain('processTimezone');
        expect(finding?.fix?.description).not.toContain("processTimezone: '");
    });

    it('names a timezone that cannot be checked, and the tables partitioned by a date', () => {
        const result = findings({
            timezoneError: 'Cannot check the timezone "Factory"',
            partitionKeyColumns: [{ schema: 'public', table: 'event', column: 'createdAt' }],
        });
        expect(result).toEqual([
            expect.objectContaining({
                code: 'timestamptz-process-timezone',
                message: expect.stringContaining('Cannot check the timezone "Factory"'),
            }),
            expect.objectContaining({
                code: 'timestamptz-partition-key',
                severity: 'warning',
                message: expect.stringContaining('event (createdAt)'),
            }),
        ]);
    });

    it('prints the timezone of this process', () => {
        expect(formatOtherPreviews({ timestamptz: timestamptz() })[0]).toBe(
            'timestamp columns to convert to timestamptz: 1 (session timezone UTC, timezone of this process Europe/Vienna)',
        );
    });
});

describe('the role assignment section', () => {
    it('renders as lines', () => {
        const lines = formatRoleAssignments({
            migration: { userCount: 2, assignmentCount: 3 },
            administrators: { userCount: 1, superAdminCount: 1, assignmentCount: 2 },
            customersWithRoles: {
                userCount: 1,
                assignmentCount: 1,
                roles: [{ roleId: '3', roleCode: 'b2b', holderCount: 1 }],
            },
            customersLosingAccess: 1,
            customerChannelChanges: [
                { channelId: '2', channelCode: 'uk', customersLosingAccess: 1, customersGainingAccess: 0 },
            ],
            customerRoleDroppedPermissions: [],
            rolesWithoutChannels: [],
            rolesBecomingGlobal: [{ roleId: '4', roleCode: 'ops', channelCodes: ['uk', 'de'] }],
            defaultChannelGrants: {
                defaultChannelAssignments: 'global',
                assignmentCount: 1,
                users: [{ userId: '2', identifier: 'head-office@example.com', roleCodes: ['catalog'] }],
            },
            storeRolesWithGlobalOnlyPermissions: [],
        });
        expect(lines).toEqual([
            'Role assignments written: 3, for 2 Users',
            '  Administrators and API keys: 1 User (1 SuperAdmin), 2 assignments',
            '  Customers with other Roles: 1 User, 1 assignment',
            '    b2b: 1 holder',
            "Grants on the default Channel ('global': in every Store): 1",
            '  head-office@example.com: catalog',
            'Customers losing access to a Channel: 1',
            '  uk: 1 lose, 0 gain',
            'Roles of several Channels, which become global Roles:',
            '  ops: uk, de',
        ]);
    });
});

describe('the output that the publish smoke test checks', () => {
    // The "publish & install" workflow runs the preview of the published CLI on a v3 project, and
    // checks the shape of its output with .github/workflows/scripts/upgrade-preview-smoke.js. This
    // is a real output of the command: if the schema changes, update the fixture and the script.
    it('has the shape of the output schema', () => {
        const file = path.join(
            __dirname,
            '../../../../../../../.github/workflows/fixtures/upgrade-preview/envelope.json',
        );
        const envelope = JSON.parse(fs.readFileSync(file, 'utf-8'));

        expect(envelope.status).toBe('ok');
        expect(output.parse(envelope.output)).toEqual(envelope.output);
        // The schema accepts a fixture without a section that was added later
        expect(envelope.output.sections).toEqual([...Object.keys(PREVIEW_SECTIONS), PLUGIN_STEPS_SECTION]);
    });
});

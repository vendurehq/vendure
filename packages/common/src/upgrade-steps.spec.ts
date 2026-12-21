import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
    assertUpgradeDecisions,
    defaultChannelJoinTable,
    findUpgradeDeclarations,
    findUpgradeSteps,
    InvalidUpgradeDecisionsError,
    mergeUpgradeEntityMapping,
    readProjectUpgradeEntityMapping,
    readUpgradeDecisionsFile,
    readUpgradeDeclarations,
    readUpgradeEntityMappingFile,
    readUpgradeStepDeclarations,
    unknownUpgradeStepDecisions,
    UpgradeStepDeclarationError,
    upgradeStepDecisionsProblems,
    upgradeStepOptions,
    UpgradeEntityShape,
    upgradeDecisionsProblems,
    upgradeEntityMappingProblems,
    upgradeStepsOfPhase,
} from './upgrade-steps';

const declaring = (steps: unknown, name = '@acme/quotes-plugin') => ({
    name,
    version: '1.2.0',
    vendure: { upgrade: { steps } },
});

describe('readUpgradeStepDeclarations()', () => {
    it('reads the steps of a package, with its name and version', () => {
        expect(
            readUpgradeStepDeclarations(
                declaring([
                    {
                        phase: 'after-channels',
                        import: '@acme/quotes-plugin/upgrade',
                        export: 'moveQuotes',
                        options: { batchSize: 500 },
                        preview: 'previewMoveQuotes',
                        description: 'Moves the Quotes',
                        future: 'ignored',
                    },
                    { phase: 'finish', import: '@acme/quotes-plugin', export: 'dropQuoteChannels' },
                ]),
            ),
        ).toEqual([
            {
                package: '@acme/quotes-plugin',
                version: '1.2.0',
                phase: 'after-channels',
                import: '@acme/quotes-plugin/upgrade',
                export: 'moveQuotes',
                options: { batchSize: 500 },
                preview: 'previewMoveQuotes',
                description: 'Moves the Quotes',
            },
            {
                package: '@acme/quotes-plugin',
                version: '1.2.0',
                phase: 'finish',
                import: '@acme/quotes-plugin',
                export: 'dropQuoteChannels',
            },
        ]);
    });

    it('reads nothing from a package without the entry', () => {
        expect(readUpgradeStepDeclarations({ name: 'x', vendure: { cliPlugin: './cli.js' } })).toEqual([]);
        expect(readUpgradeStepDeclarations(undefined)).toEqual([]);
    });

    it('lists every problem of an invalid entry', () => {
        let error: unknown;
        try {
            readUpgradeStepDeclarations(
                declaring([
                    { phase: 'after-schema', import: 'other-package/upgrade', export: 'move-quotes' },
                    { phase: 'finish', import: '@acme/quotes-plugin', export: 'a', options: [] },
                    { phase: 'finish', import: '@acme/quotes-plugin', export: 'a', preview: 1 },
                    { phase: 'finish', import: '@acme/quotes-plugin', export: 'b', description: 'a\nb' },
                ]),
            );
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(UpgradeStepDeclarationError);
        expect((error as UpgradeStepDeclarationError).packageName).toBe('@acme/quotes-plugin');
        expect((error as UpgradeStepDeclarationError).problems).toEqual([
            'vendure.upgrade.steps[0].phase must be one of "before-schema", "after-channels", "finish", but is "after-schema"',
            'vendure.upgrade.steps[0].import must be the package "@acme/quotes-plugin" or a subpath of it, but is "other-package/upgrade"',
            'vendure.upgrade.steps[0].export must be the name of an export, but is "move-quotes"',
            'vendure.upgrade.steps[1].options must be an object',
            'vendure.upgrade.steps[2].export "a" is declared twice',
            'vendure.upgrade.steps[2].preview must be the name of an export, but is 1',
            'vendure.upgrade.steps[3].description must be one line',
        ]);
    });

    it('refuses a reserved word as the name of an export or a preview', () => {
        let error: unknown;
        try {
            readUpgradeStepDeclarations(
                declaring([
                    { phase: 'finish', import: '@acme/quotes-plugin', export: 'default' },
                    { phase: 'finish', import: '@acme/quotes-plugin', export: 'class', preview: 'await' },
                    { phase: 'finish', import: '@acme/quotes-plugin', export: 'QueryRunner' },
                ]),
            );
        } catch (e) {
            error = e;
        }
        expect((error as UpgradeStepDeclarationError).problems).toEqual([
            'vendure.upgrade.steps[0].export must be the name of an export, but is "default"',
            'vendure.upgrade.steps[1].export must be the name of an export, but is "class"',
            'vendure.upgrade.steps[1].preview must be the name of an export, but is "await"',
        ]);
    });

    it('refuses an entry without a steps array or an entities object', () => {
        for (const upgrade of [[], {}, { steps: {} }]) {
            expect(() => readUpgradeStepDeclarations({ name: 'x', vendure: { upgrade } })).toThrow(
                '"vendure.upgrade" must be an object with a "steps" array, an "entities" object, or both',
            );
        }
    });
});

describe('readUpgradeDeclarations()', () => {
    const declaringEntities = (entities: unknown) => ({
        name: '@acme/quotes-plugin',
        version: '1.2.0',
        vendure: { upgrade: { entities } },
    });

    it('reads the entities of a package without steps', () => {
        expect(
            readUpgradeDeclarations(
                declaringEntities({
                    Quote: 'StoreRecord',
                    QuoteTemplate: {
                        shape: 'Owned',
                        channelJoinTable: 'template_channels',
                        future: 'ignored',
                    },
                }),
            ),
        ).toEqual({
            steps: [],
            entities: [
                { package: '@acme/quotes-plugin', version: '1.2.0', entity: 'Quote', shape: 'StoreRecord' },
                {
                    package: '@acme/quotes-plugin',
                    version: '1.2.0',
                    entity: 'QuoteTemplate',
                    shape: 'Owned',
                    channelJoinTable: 'template_channels',
                },
            ],
        });
    });

    it('lists every problem of the entities', () => {
        let error: unknown;
        try {
            readUpgradeDeclarations(
                declaringEntities({
                    'quote-entity': 'StoreRecord',
                    Quote: 'Global',
                    QuoteLine: null,
                    QuoteTemplate: { shape: 'Owned', channelJoinTable: 'public.template' },
                    QuoteNote: { channelJoinTable: 'note_channels' },
                    QuoteDraft: 'Skip',
                }),
            );
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(UpgradeStepDeclarationError);
        expect((error as UpgradeStepDeclarationError).problems).toEqual([
            'vendure.upgrade.entities has the key "quote-entity", which is not a class name',
            'vendure.upgrade.entities.Quote must be one of "StoreAware", "StoreRecord", "Owned", "PoolScoped", ' +
                '"Child", or an object with a "shape", but is "Global"',
            'vendure.upgrade.entities.QuoteLine must be one of "StoreAware", "StoreRecord", "Owned", "PoolScoped", ' +
                '"Child", or an object with a "shape", but is null',
            'vendure.upgrade.entities.QuoteTemplate.channelJoinTable must be the name of a table, but is "public.template"',
            'vendure.upgrade.entities.QuoteNote.shape must be one of "StoreAware", "StoreRecord", "Owned", ' +
                '"PoolScoped", "Child", but is undefined',
            // Only the project's mapping can skip an entity
            'vendure.upgrade.entities.QuoteDraft must be one of "StoreAware", "StoreRecord", "Owned", ' +
                '"PoolScoped", "Child", or an object with a "shape", but is "Skip"',
        ]);
    });

    it('refuses entities that are not an object', () => {
        expect(() => readUpgradeDeclarations(declaringEntities(['Quote']))).toThrow(
            'vendure.upgrade.entities must be an object of entity names and their v4 shapes',
        );
    });
});

describe('mergeUpgradeEntityMapping()', () => {
    const declared = (pkg: string, entity: string, shape: UpgradeEntityShape, channelJoinTable?: string) => ({
        package: pkg,
        entity,
        shape,
        ...(channelJoinTable ? { channelJoinTable } : {}),
    });

    it('adds the entities of the packages to the mapping of the project', () => {
        const merged = mergeUpgradeEntityMapping({ Brand: 'StoreAware' }, [
            declared('@acme/quotes-plugin', 'QuoteTemplate', 'Owned', 'template_channels'),
            declared('@acme/quotes-plugin', 'Quote', 'StoreRecord'),
        ]);

        expect(merged.mapping).toEqual({
            Brand: 'StoreAware',
            Quote: 'StoreRecord',
            QuoteTemplate: { shape: 'Owned', channelJoinTable: 'template_channels' },
        });
        expect(merged.entities).toEqual([
            {
                entity: 'Brand',
                shape: 'StoreAware',
                channelJoinTable: 'brand_channels_channel',
                source: 'project',
            },
            {
                entity: 'Quote',
                shape: 'StoreRecord',
                channelJoinTable: 'quote_channels_channel',
                source: 'package',
                package: '@acme/quotes-plugin',
            },
            {
                entity: 'QuoteTemplate',
                shape: 'Owned',
                channelJoinTable: 'template_channels',
                source: 'package',
                package: '@acme/quotes-plugin',
            },
        ]);
        expect(merged.overridden).toEqual([]);
        expect(merged.conflicts).toEqual([]);
    });

    it('lets the project override a package, by entity and by join table, and fills in its null entries', () => {
        const merged = mergeUpgradeEntityMapping(
            {
                Quote: 'Owned',
                MyTemplate: { shape: 'StoreAware', channelJoinTable: 'quote_template_channels_channel' },
                ShoppingList: null,
            },
            [
                declared('@acme/quotes-plugin', 'Quote', 'StoreRecord'),
                declared('@acme/quotes-plugin', 'QuoteTemplate', 'Owned'),
                declared('@acme/lists-plugin', 'ShoppingList', 'StoreRecord'),
            ],
        );

        expect(merged.mapping).toEqual({
            Quote: 'Owned',
            MyTemplate: { shape: 'StoreAware', channelJoinTable: 'quote_template_channels_channel' },
            ShoppingList: 'StoreRecord',
        });
        expect(merged.overridden.map(e => e.entity)).toEqual(['Quote', 'QuoteTemplate']);
        expect(merged.entities.find(e => e.entity === 'ShoppingList')?.source).toBe('package');
    });

    it('leaves out packages that conflict, until the project names the entity', () => {
        const packages = [
            declared('a-plugin', 'Quote', 'StoreRecord'),
            declared('b-plugin', 'Quote', 'Owned'),
            declared('c-plugin', 'Offer', 'Owned', 'quote_channels_channel'),
            declared('a-plugin', 'Brand', 'StoreAware'),
            declared('d-plugin', 'Brand', 'StoreAware'),
        ];
        const merged = mergeUpgradeEntityMapping(undefined, packages);

        expect(merged.mapping).toEqual({ Brand: 'StoreAware' });
        expect(merged.conflicts).toEqual([
            {
                entities: ['Offer', 'Quote'],
                channelJoinTables: ['quote_channels_channel'],
                packages: ['a-plugin', 'b-plugin', 'c-plugin'],
            },
        ]);

        const resolved = mergeUpgradeEntityMapping({ Quote: 'StoreRecord' }, packages);
        expect(resolved.conflicts).toEqual([]);
        expect(resolved.mapping).toEqual({ Brand: 'StoreAware', Quote: 'StoreRecord' });
    });

    it('skips an entity of a package, with the join table that the package declares', () => {
        const merged = mergeUpgradeEntityMapping(
            {
                Quote: 'Skip',
                QuoteTemplate: 'Skip',
                Legacy: { shape: 'Skip', channelJoinTable: 'old_channels' },
            },
            [
                { ...declared('@acme/quotes-plugin', 'Quote', 'StoreRecord'), version: '2.1.0' },
                declared('@acme/quotes-plugin', 'QuoteTemplate', 'Owned', 'template_channels'),
            ],
        );

        expect(merged.mapping).toEqual({
            Quote: 'Skip',
            QuoteTemplate: { shape: 'Skip', channelJoinTable: 'template_channels' },
            Legacy: { shape: 'Skip', channelJoinTable: 'old_channels' },
        });
        expect(merged.entities).toEqual([
            { entity: 'Legacy', shape: 'Skip', channelJoinTable: 'old_channels', source: 'project' },
            {
                entity: 'Quote',
                shape: 'Skip',
                channelJoinTable: 'quote_channels_channel',
                source: 'project',
                package: '@acme/quotes-plugin',
                version: '2.1.0',
            },
            {
                entity: 'QuoteTemplate',
                shape: 'Skip',
                channelJoinTable: 'template_channels',
                source: 'project',
                package: '@acme/quotes-plugin',
            },
        ]);
        expect(merged.overridden.map(e => e.entity)).toEqual(['Quote', 'QuoteTemplate']);
        expect(merged.conflicts).toEqual([]);
    });

    it('settles a conflict of packages by skipping the entity', () => {
        const merged = mergeUpgradeEntityMapping({ Quote: 'Skip' }, [
            declared('a-plugin', 'Quote', 'StoreRecord'),
            declared('b-plugin', 'Quote', 'Owned'),
        ]);

        expect(merged.conflicts).toEqual([]);
        expect(merged.mapping).toEqual({ Quote: 'Skip' });
    });

    it('refuses a short Skip of an entity that packages declare with different join tables', () => {
        const packages = [
            declared('a-plugin', 'Quote', 'StoreRecord', 'a_quote_channels'),
            declared('b-plugin', 'Quote', 'Owned', 'b_quote_channels'),
        ];
        for (const order of [packages, [...packages].reverse()]) {
            const merged = mergeUpgradeEntityMapping({ Quote: 'Skip' }, order);
            expect(merged.conflicts).toEqual([
                {
                    entities: ['Quote'],
                    channelJoinTables: ['a_quote_channels', 'b_quote_channels'],
                    packages: ['a-plugin', 'b-plugin'],
                    skipped: true,
                },
            ]);
        }
    });

    it('takes the join table that a long Skip names, and needs each other declared join table named', () => {
        const packages = [
            declared('a-plugin', 'Quote', 'StoreRecord', 'a_quote_channels'),
            declared('b-plugin', 'Quote', 'Owned', 'b_quote_channels'),
        ];
        const one = mergeUpgradeEntityMapping(
            { Quote: { shape: 'Skip', channelJoinTable: 'b_quote_channels' } },
            packages,
        );
        expect(one.conflicts).toEqual([
            {
                entities: ['Quote'],
                channelJoinTables: ['a_quote_channels'],
                packages: ['a-plugin'],
                skipped: true,
            },
        ]);

        const both = mergeUpgradeEntityMapping(
            {
                Quote: { shape: 'Skip', channelJoinTable: 'b_quote_channels' },
                OtherQuote: { shape: 'Skip', channelJoinTable: 'a_quote_channels' },
            },
            packages,
        );
        expect(both.conflicts).toEqual([]);
        expect(both.mapping).toEqual({
            Quote: { shape: 'Skip', channelJoinTable: 'b_quote_channels' },
            OtherQuote: { shape: 'Skip', channelJoinTable: 'a_quote_channels' },
        });
        // Each entry names the package whose join table it skips, whatever the order of the packages
        for (const order of [packages, [...packages].reverse()]) {
            const merged = mergeUpgradeEntityMapping(
                {
                    Quote: { shape: 'Skip', channelJoinTable: 'b_quote_channels' },
                    OtherQuote: { shape: 'Skip', channelJoinTable: 'a_quote_channels' },
                },
                order,
            );
            expect(merged.entities.map(e => [e.entity, e.channelJoinTable, e.package])).toEqual([
                ['OtherQuote', 'a_quote_channels', 'a-plugin'],
                ['Quote', 'b_quote_channels', 'b-plugin'],
            ]);
        }
    });

    it('refuses a short Skip of such an entity even when other entries name each join table', () => {
        const merged = mergeUpgradeEntityMapping(
            {
                Quote: 'Skip',
                AQuote: { shape: 'Skip', channelJoinTable: 'a_quote_channels' },
                BQuote: { shape: 'Skip', channelJoinTable: 'b_quote_channels' },
            },
            [
                declared('a-plugin', 'Quote', 'StoreRecord', 'a_quote_channels'),
                declared('b-plugin', 'Quote', 'Owned', 'b_quote_channels'),
            ],
        );
        expect(merged.conflicts).toEqual([
            {
                entities: ['Quote'],
                channelJoinTables: ['a_quote_channels', 'b_quote_channels'],
                packages: ['a-plugin', 'b-plugin'],
                skipped: true,
            },
        ]);
    });

    it('skips an entity that packages declare with the same join table', () => {
        const merged = mergeUpgradeEntityMapping({ Quote: 'Skip' }, [
            declared('a-plugin', 'Quote', 'StoreRecord', 'quote_channels'),
            declared('b-plugin', 'Quote', 'Owned', 'quote_channels'),
        ]);

        expect(merged.conflicts).toEqual([]);
        expect(merged.mapping).toEqual({ Quote: { shape: 'Skip', channelJoinTable: 'quote_channels' } });
    });

    it('names the default join table as TypeORM does', () => {
        expect(defaultChannelJoinTable('QuoteTemplate')).toBe('quote_template_channels_channel');
        expect(defaultChannelJoinTable('B2BAccount')).toBe('b2_b_account_channels_channel');
    });
});

describe('findUpgradeSteps()', () => {
    let dir: string;

    const write = (file: string, value: unknown) => {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), JSON.stringify(value));
    };

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-steps-'));
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('reads the installed dependencies, by package name, from the node_modules folders up the tree', () => {
        const project = path.join(dir, 'apps/server');
        write('apps/server/package.json', {
            name: 'server',
            dependencies: { 'z-plugin': '1', '@acme/quotes-plugin': '1', missing: '1' },
            devDependencies: { 'dev-plugin': '1' },
        });
        // Hoisted to the root of a workspace
        write(
            'node_modules/z-plugin/package.json',
            declaring([{ phase: 'before-schema', import: 'z-plugin', export: 'z' }], 'z-plugin'),
        );
        write(
            'apps/server/node_modules/@acme/quotes-plugin/package.json',
            declaring([
                { phase: 'finish', import: '@acme/quotes-plugin', export: 'b' },
                { phase: 'before-schema', import: '@acme/quotes-plugin', export: 'a' },
            ]),
        );
        write(
            'node_modules/dev-plugin/package.json',
            declaring([{ phase: 'finish', import: 'dev-plugin', export: 'd' }], 'dev-plugin'),
        );

        const steps = findUpgradeSteps(project);

        expect(steps.map(s => `${s.package} ${s.export}`)).toEqual([
            '@acme/quotes-plugin b',
            '@acme/quotes-plugin a',
            'z-plugin z',
        ]);
        expect(upgradeStepsOfPhase(steps, 'before-schema').map(s => s.export)).toEqual(['a', 'z']);
    });

    it('reports a dependency whose package.json is not valid JSON as a declaration error', () => {
        write('package.json', { name: 'server', dependencies: { 'broken-plugin': '1' } });
        fs.mkdirSync(path.join(dir, 'node_modules/broken-plugin'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'node_modules/broken-plugin/package.json'), '{ "name": ');

        let error: unknown;
        try {
            findUpgradeSteps(dir);
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(UpgradeStepDeclarationError);
        expect((error as UpgradeStepDeclarationError).packageName).toBe('broken-plugin');
        expect((error as UpgradeStepDeclarationError).file).toBe(
            path.join(dir, 'node_modules/broken-plugin/package.json'),
        );
    });

    it('reports a project package.json that is not valid JSON by its file', () => {
        fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": ');

        let error: unknown;
        try {
            findUpgradeSteps(dir);
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(UpgradeStepDeclarationError);
        expect((error as UpgradeStepDeclarationError).file).toBe(path.join(dir, 'package.json'));
    });

    it('orders the packages by code unit, whatever the locale', () => {
        write('package.json', { name: 'server', dependencies: { 'a-plugin': '1', 'Z-plugin': '1' } });
        for (const name of ['a-plugin', 'Z-plugin']) {
            write(
                `node_modules/${name}/package.json`,
                declaring([{ phase: 'finish', import: name, export: 'step' }], name),
            );
        }
        expect(findUpgradeSteps(dir).map(s => s.package)).toEqual(['Z-plugin', 'a-plugin']);
    });

    it('finds nothing without a package.json', () => {
        expect(findUpgradeSteps(dir)).toEqual([]);
    });

    it('reads the entities of the dependencies, with their steps', () => {
        write('package.json', { name: 'server', dependencies: { 'b-plugin': '1', 'a-plugin': '1' } });
        write('node_modules/b-plugin/package.json', {
            name: 'b-plugin',
            vendure: {
                upgrade: {
                    entities: { Brand: 'StoreAware' },
                    steps: [{ phase: 'finish', import: 'b-plugin', export: 'step' }],
                },
            },
        });
        write('node_modules/a-plugin/package.json', {
            name: 'a-plugin',
            vendure: { upgrade: { entities: { Quote: 'StoreRecord' } } },
        });

        const declarations = findUpgradeDeclarations(dir);

        expect(declarations.entities.map(e => `${e.package} ${e.entity}`)).toEqual([
            'a-plugin Quote',
            'b-plugin Brand',
        ]);
        expect(declarations.steps.map(s => s.export)).toEqual(['step']);
    });
});

describe('the options of a step', () => {
    const step = {
        package: '@acme/quotes-plugin',
        phase: 'after-channels' as const,
        import: '@acme/quotes-plugin',
        export: 'moveQuotes',
        options: { batchSize: 500, currency: 'USD' },
    };

    it('takes the options of the decisions over those of the declaration, key by key', () => {
        expect(
            upgradeStepOptions(step, { '@acme/quotes-plugin': { moveQuotes: { currency: 'EUR' } } }),
        ).toEqual({ batchSize: 500, currency: 'EUR' });
        expect(upgradeStepOptions({ ...step, options: undefined })).toBeUndefined();
    });

    it('checks the shape of pluginSteps, and finds the entries of steps that do not exist', () => {
        expect(upgradeStepDecisionsProblems({ a: { b: {} } })).toEqual([]);
        expect(upgradeStepDecisionsProblems({ a: [], b: { c: 1 } })).toEqual([
            '"a" must be an object of step exports',
            '"b"."c" must be an object of options',
        ]);
        expect(upgradeStepDecisionsProblems([])).toEqual(['must be an object of packages']);
        expect(
            unknownUpgradeStepDecisions([step], {
                '@acme/quotes-plugin': { moveQuotes: {}, moveQuote: {} },
                '@acme/other': { x: {} },
            }),
        ).toEqual(['@acme/quotes-plugin moveQuote', '@acme/other x']);
    });
});

describe('upgradeDecisionsProblems()', () => {
    it('accepts every decision', () => {
        expect(
            upgradeDecisionsProblems({
                $schema: './schema.json',
                customerPools: 'per-channel',
                defaultChannelAssignments: 'store',
                defaultChannelIsStorefront: false,
                sellerChannels: { brand: 'seller-and-store' },
                entities: {
                    Quote: 'StoreRecord',
                    Note: null,
                    Legacy: { shape: 'Skip', channelJoinTable: 'x' },
                },
                importedOrders: 'none',
                v38RescaleRan: true,
                rolling: false,
                pluginSteps: { '@acme/quotes-plugin': { moveQuotes: { batchSize: 10 } } },
            }),
        ).toEqual([]);
    });

    it('refuses an unknown key, such as a typo, which would generate the defaults', () => {
        expect(upgradeDecisionsProblems({ customerPool: 'per-seller', rollling: true })).toEqual([
            'unknown keys "customerPool", "rollling". The known keys are customerPools, ' +
                'defaultChannelAssignments, defaultChannelIsStorefront, sellerChannels, entities, ' +
                'importedOrders, v38RescaleRan, rolling, pluginSteps',
        ]);
    });

    it('refuses a key that only an object prototype has', () => {
        const value = JSON.parse('{"constructor": 1, "toString": 2, "__proto__": 3}');
        expect(upgradeDecisionsProblems(value)).toEqual([
            'unknown keys "constructor", "toString", "__proto__". The known keys are customerPools, ' +
                'defaultChannelAssignments, defaultChannelIsStorefront, sellerChannels, entities, ' +
                'importedOrders, v38RescaleRan, rolling, pluginSteps',
        ]);
    });

    it('lists every value of the wrong type', () => {
        expect(
            upgradeDecisionsProblems({
                customerPools: 'per-brand',
                rolling: 'yes',
                sellerChannels: { brand: 'seller-and-stor' },
                pluginSteps: { '@acme/quotes-plugin': { moveQuotes: 10 } },
                $schema: 1,
            }),
        ).toEqual([
            '"$schema" must be a string',
            '"customerPools" must be one of "shared", "per-channel", "per-seller", but is "per-brand"',
            '"sellerChannels": the kind of Channel "brand" must be one of "store", "seller", "seller-and-store", ' +
                'but is "seller-and-stor"',
            '"rolling" must be true or false, but is "yes"',
            '"pluginSteps": "@acme/quotes-plugin"."moveQuotes" must be an object of options',
        ]);
        expect(upgradeDecisionsProblems([])).toEqual(['must be a JSON object of upgrade decisions']);
    });

    it('names the source of the decisions when it throws', () => {
        expect(() => assertUpgradeDecisions({ rolling: 'yes' }, 'the v4Upgrade option')).toThrow(
            'the v4Upgrade option is not valid: "rolling" must be true or false, but is "yes"',
        );
        expect(assertUpgradeDecisions({ rolling: true }, 'the v4Upgrade option')).toEqual({ rolling: true });
    });
});

describe('upgradeEntityMappingProblems()', () => {
    it('accepts a shape, Skip, an entry with a join table, and null', () => {
        expect(
            upgradeEntityMappingProblems({
                Quote: 'Owned',
                Legacy: 'Skip',
                QuoteTemplate: { shape: 'StoreAware', channelJoinTable: 'qt_channels' },
                Note: null,
            }),
        ).toEqual([]);
    });

    it('refuses an unknown shape, an unknown key of an entry and a join table which is not a string', () => {
        expect(
            upgradeEntityMappingProblems({
                Quote: 'Pool',
                Offer: { shape: 'Owned', table: 'offer' },
                Brand: { shape: 'Owned', channelJoinTable: 1 },
            }),
        ).toEqual([
            expect.stringContaining('the entity "Quote" must have one of "StoreAware"'),
            expect.stringContaining('the entity "Offer"'),
            expect.stringContaining('the entity "Brand"'),
        ]);
        expect(upgradeEntityMappingProblems('Owned')).toEqual([
            'must be an object of entity names and their v4 shapes',
        ]);
    });
});

describe('the upgrade files of a project', () => {
    let dir: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-upgrade-files-'));
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const write = (file: string, content: unknown) =>
        fs.writeFileSync(
            path.join(dir, file),
            typeof content === 'string' ? content : JSON.stringify(content),
        );

    it('reads the decisions file, and gives no decisions without one', () => {
        expect(readUpgradeDecisionsFile(dir)).toEqual({
            file: path.join(dir, 'vendure-v4-upgrade.json'),
            exists: false,
            decisions: {},
        });
        write('vendure-v4-upgrade.json', { customerPools: 'per-channel', rolling: true });
        expect(readUpgradeDecisionsFile(dir)).toEqual({
            file: path.join(dir, 'vendure-v4-upgrade.json'),
            exists: true,
            decisions: { customerPools: 'per-channel', rolling: true },
        });
    });

    it('refuses a named file that does not exist, invalid JSON, and invalid decisions', () => {
        expect(() => readUpgradeDecisionsFile(dir, 'other.json')).toThrow(
            `${path.join(dir, 'other.json')} is not valid: the file does not exist`,
        );
        write('vendure-v4-upgrade.json', '{');
        expect(() => readUpgradeDecisionsFile(dir)).toThrow(InvalidUpgradeDecisionsError);
        write('vendure-v4-upgrade.json', { rolling: 'yes' });
        let error: InvalidUpgradeDecisionsError | undefined;
        try {
            readUpgradeDecisionsFile(dir);
        } catch (e) {
            error = e as InvalidUpgradeDecisionsError;
        }
        expect(error?.source).toBe(path.join(dir, 'vendure-v4-upgrade.json'));
        expect(error?.problems).toEqual(['"rolling" must be true or false, but is "yes"']);
    });

    it('reads the entity mapping file without checking its entries', () => {
        expect(readUpgradeEntityMappingFile(dir)).toEqual({
            file: path.join(dir, 'vendure-v4-entities.json'),
            exists: false,
            mapping: {},
        });
        write('vendure-v4-entities.json', { Quote: 'Pool' });
        expect(readUpgradeEntityMappingFile(dir).mapping).toEqual({ Quote: 'Pool' });
        write('vendure-v4-entities.json', '["Quote"]');
        expect(() => readUpgradeEntityMappingFile(dir)).toThrow('must be a JSON object');
    });

    it('takes the entities of the decisions, or else the checked entity mapping file', () => {
        expect(readProjectUpgradeEntityMapping(dir, {})).toBeUndefined();
        write('vendure-v4-entities.json', { Review: 'PoolScoped' });
        // An empty mapping in the decisions says nothing, so the file is read
        expect(readProjectUpgradeEntityMapping(dir, { entities: {} })).toEqual({
            mapping: { Review: 'PoolScoped' },
            source: 'entities-file',
        });
        expect(readProjectUpgradeEntityMapping(dir, { entities: { Brand: 'StoreAware' } })).toEqual({
            mapping: { Brand: 'StoreAware' },
            source: 'decisions',
        });
        write('vendure-v4-entities.json', { Review: 'Pool' });
        expect(() => readProjectUpgradeEntityMapping(dir, {})).toThrow(InvalidUpgradeDecisionsError);
    });
});

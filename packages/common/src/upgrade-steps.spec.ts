import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
    defaultChannelJoinTable,
    findUpgradeDeclarations,
    findUpgradeSteps,
    mergeUpgradeEntityMapping,
    readUpgradeDeclarations,
    readUpgradeStepDeclarations,
    unknownUpgradeStepDecisions,
    UpgradeStepDeclarationError,
    upgradeStepDecisionsProblems,
    upgradeStepOptions,
    UpgradeEntityShape,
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

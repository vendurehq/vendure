import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
    findUpgradeSteps,
    readUpgradeStepDeclarations,
    unknownUpgradeStepDecisions,
    UpgradeStepDeclarationError,
    upgradeStepDecisionsProblems,
    upgradeStepOptions,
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

    it('refuses an entry without a steps array', () => {
        expect(() => readUpgradeStepDeclarations({ name: 'x', vendure: { upgrade: [] } })).toThrow(
            '"vendure.upgrade" must be an object with a "steps" array',
        );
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

/*
 * E2E tests for the `vendure add` subcommands. They run the built CLI with `--json` in a copy of
 * the test project and build up one plugin, one command at a time.
 */
import { COMMAND_EXIT_CODES } from '@vendure/common/lib/command';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestProject, installCliPluginFixture } from './cli-test-utils.js';

const cliPath = join(import.meta.dirname, '..', 'dist', 'cli.js');
const FIXTURE_DIR = join(import.meta.dirname, 'fixtures', 'test-project');

interface Run {
    envelope: any;
    exitCode: number;
    stderr: string;
}

function runCli(cwd: string, args: string[]): Promise<Run> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [cliPath, ...args], {
            cwd,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, VENDURE_CLI_NON_INTERACTIVE: '1' },
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
        child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
        child.on('error', reject);
        child.on('close', code => {
            const exitCode = code ?? -1;
            if (!args.includes('--json')) {
                resolve({ envelope: undefined, exitCode, stderr });
                return;
            }
            try {
                resolve({ envelope: JSON.parse(stdout), exitCode, stderr });
            } catch {
                reject(new Error(`vendure ${args.join(' ')} wrote no JSON document: ${stdout}${stderr}`));
            }
        });
    });
}

describe('vendure add subcommands', { timeout: 120_000 }, () => {
    let dir: string;
    const add = (...args: string[]) => runCli(dir, ['add', ...args, '--json']);
    const read = (path: string) => readFileSync(join(dir, path), 'utf-8');
    const pluginDir = 'src/plugins/reviews';

    beforeAll(() => {
        // Inside the repository, so the project resolves `@vendure/core` from its `node_modules`.
        dir = join(import.meta.dirname, 'fixtures', `.tmp-add-${randomBytes(6).toString('hex')}`);
        const source = join(import.meta.dirname, 'fixtures', 'test-project');
        // The migrate spec writes its database and migrations into the fixture while it runs.
        const shared = [join(source, 'test.db'), join(source, 'migrations')];
        cpSync(source, dir, { recursive: true, filter: path => !shared.some(s => path.startsWith(s)) });
    });

    afterAll(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it('creates a plugin and adds it to the Vendure config', async () => {
        const { envelope, exitCode } = await add('plugin', 'reviews');

        expect(exitCode).toBe(0);
        expect(envelope).toMatchObject({ status: 'ok', output: { plugin: 'ReviewsPlugin' } });
        expect(existsSync(join(dir, pluginDir, 'reviews.plugin.ts'))).toBe(true);
        expect(read('src/vendure-config.ts')).toContain('ReviewsPlugin.init({})');
    });

    it('adds an entity to the plugin', async () => {
        const { envelope } = await add(
            'entity',
            'ProductReview',
            '--plugin',
            'ReviewsPlugin',
            '--custom-fields',
        );

        expect(envelope).toMatchObject({
            status: 'ok',
            output: { entity: 'ProductReview', plugin: 'ReviewsPlugin' },
        });
        expect(read(`${pluginDir}/entities/product-review.entity.ts`)).toContain('class ProductReview');
        expect(read(`${pluginDir}/reviews.plugin.ts`)).toMatch(/entities: \[ProductReview\]/);
    });

    it('adds a CRUD service for the entity, and a basic service', async () => {
        const crud = await add(
            'service',
            'ProductReviewService',
            '--plugin',
            'ReviewsPlugin',
            '--entity',
            'ProductReview',
        );
        const basic = await add('service', 'ReviewService', '--plugin', 'ReviewsPlugin');

        expect(crud.envelope).toMatchObject({ status: 'ok', output: { entity: 'ProductReview' } });
        expect(basic.envelope).toMatchObject({ status: 'ok', output: { entity: null } });
        expect(read(`${pluginDir}/services/product-review.service.ts`)).toContain(
            'getRepository(ctx, ProductReview)',
        );
        // TypeORM 1.x takes `relations` as an object, not a path array
        expect(read(`${pluginDir}/services/product-review.service.ts`)).toContain(
            'relations: relations && findOptionsArrayToObject<ProductReview>(relations)',
        );
        expect(read(`${pluginDir}/services/product-review.service.ts`)).toMatch(
            /import \{[^}]*\bfindOptionsArrayToObject\b[^}]*\} from '@vendure\/core'/,
        );
        expect(read(`${pluginDir}/reviews.plugin.ts`)).toMatch(/providers: \[[^\]]*ProductReviewService/);
    });

    it('adds a job queue to a service', async () => {
        const { envelope } = await add(
            'job-queue',
            '--plugin',
            'ReviewsPlugin',
            '--service',
            'ReviewService',
            '--name',
            'review-indexing',
        );

        expect(envelope).toMatchObject({ status: 'ok', output: { triggerMethod: 'triggerReviewIndexing' } });
        expect(read(`${pluginDir}/services/review.service.ts`)).toContain("name: 'review-indexing'");
    });

    it('adds the CRUD API of an entity service', async () => {
        const { envelope } = await add(
            'api-extension',
            '--plugin',
            'ReviewsPlugin',
            '--service',
            'ProductReviewService',
        );

        expect(envelope).toMatchObject({ status: 'ok', output: { crud: true } });
        expect(read(`${pluginDir}/reviews.plugin.ts`)).toContain('adminApiExtensions');
    });

    it('asks for an operation name for a service without an entity', async () => {
        const { envelope, exitCode } = await add(
            'api-extension',
            '--plugin',
            'ReviewsPlugin',
            '--service',
            'ReviewService',
        );

        expect(envelope).toMatchObject({
            status: 'incomplete',
            needs: [
                { kind: 'input', field: 'queryName' },
                { kind: 'input', field: 'mutationName' },
            ],
        });
        expect(exitCode).toBe(COMMAND_EXIT_CODES.incomplete);
    });

    it('adds a named query for a service without an entity', async () => {
        const { envelope } = await add(
            'api-extension',
            '--plugin',
            'ReviewsPlugin',
            '--service',
            'ReviewService',
            '--query-name',
            'reviewCount',
        );

        expect(envelope).toMatchObject({ status: 'ok', output: { crud: false } });
        expect(read(`${pluginDir}/services/review.service.ts`)).toContain('async reviewCount(');
    });

    it('adds Dashboard extensions to the plugin', async () => {
        const { envelope } = await add('dashboard', '--plugin', 'ReviewsPlugin');

        expect(envelope).toMatchObject({ status: 'ok' });
        expect(existsSync(join(dir, pluginDir, 'dashboard', 'index.tsx'))).toBe(true);
        expect(read(`${pluginDir}/reviews.plugin.ts`)).toContain("dashboard: './dashboard/index.tsx'");
    });

    it('lists the missing inputs, with the plugins to choose from', async () => {
        const { envelope } = await add('entity');

        expect(envelope.status).toBe('incomplete');
        expect(envelope.needs).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ field: 'name' }),
                expect.objectContaining({ field: 'plugin', choices: ['ReviewsPlugin'] }),
            ]),
        );
    });

    it('reports a plugin, a service or a file that does not fit as coded errors', async () => {
        const missingPlugin = await add('entity', 'Other', '--plugin', 'MissingPlugin');
        const missingService = await add(
            'job-queue',
            '--plugin',
            'ReviewsPlugin',
            '--service',
            'Nope',
            '--name',
            'x1',
        );
        const existingFile = await add('entity', 'ProductReview', '--plugin', 'ReviewsPlugin');

        expect(missingPlugin.envelope.error).toMatchObject({ code: 'add.plugin-not-found' });
        expect(missingService.envelope.error).toMatchObject({ code: 'add.service-not-found' });
        expect(existingFile.envelope.error).toMatchObject({ code: 'add.file-exists' });
    });

    it('still runs the subcommands for the older flags', async () => {
        const { exitCode, stderr } = await runCli(dir, [
            'add',
            '-e',
            'ReviewVote',
            '--selected-plugin',
            'ReviewsPlugin',
        ]);

        expect(exitCode, stderr).toBe(0);
        expect(existsSync(join(dir, pluginDir, 'entities', 'review-vote.entity.ts'))).toBe(true);
    });

    // The CLI guide shows `vendure add -p MyPlugin`, a name `add plugin` would not take as typed.
    it('takes the plugin names the older flag took', async () => {
        const { exitCode, stderr } = await runCli(dir, ['add', '-p', 'ExtraPlugin']);

        expect(exitCode, stderr).toBe(0);
        expect(existsSync(join(dir, 'src/plugins/extra/extra.plugin.ts'))).toBe(true);
        expect(read('src/plugins/extra/extra.plugin.ts')).toContain('class ExtraPlugin');
    });

    // On `vendure add`, `--plugin` creates a plugin, so the text names the subcommand to run.
    it('names the subcommand to run when an older flag lacks an input', async () => {
        const { exitCode, stderr } = await runCli(dir, ['add', '-e', 'Review']);

        expect(exitCode).toBe(COMMAND_EXIT_CODES.incomplete);
        expect(stderr).toContain('vendure add entity --name "Review"');
        expect(stderr).toContain('--plugin');
    });
});

// A config that is not a VendureConfig in the source, such as a Cloud Config, lists its plugins in a
// call that a package describes in its manifest.
describe('vendure add plugin with a plugin list a package describes', { timeout: 120_000 }, () => {
    const extensionConfig = (plugins: string) =>
        [
            "import { defineShopConfig, defineShopExtension } from '@vendure-e2e/plugin-list-cli-plugin';",
            '',
            "const erp = defineShopExtension({ id: 'erp', plugins: [] });",
            `const store = defineShopExtension({ id: 'store', plugins: ${plugins} });`,
            '',
            'export const config = defineShopConfig({ plugins: [erp, store] });',
            '',
        ].join('\n');

    function projectWithExtensionConfig(plugins: string) {
        const project = createTestProject('add-plugin-list');
        installCliPluginFixture(project, 'plugin-list-cli-plugin');
        project.writeFile('tsconfig.json', readFileSync(join(FIXTURE_DIR, 'tsconfig.json'), 'utf-8'));
        rmSync(join(project.projectDir, 'vendure-config.ts'));
        project.writeFile('src/vendure-config.ts', extensionConfig(plugins));
        return project;
    }

    it('adds the plugin to the default extension, and the other add commands find it', async () => {
        const project = projectWithExtensionConfig('[]');
        try {
            const created = await runCli(project.projectDir, ['add', 'plugin', 'reviews', '--json']);
            const entity = await runCli(project.projectDir, [
                'add',
                'entity',
                'ProductReview',
                '--plugin',
                'ReviewsPlugin',
                '--json',
            ]);
            const service = await runCli(project.projectDir, [
                'add',
                'service',
                'ReviewService',
                '--plugin',
                'ReviewsPlugin',
                '--json',
            ]);

            expect(created.exitCode, created.stderr).toBe(0);
            expect(created.envelope).toMatchObject({ status: 'ok', output: { plugin: 'ReviewsPlugin' } });
            const config = project.readFile('src/vendure-config.ts');
            expect(config).toContain("defineShopExtension({ id: 'erp', plugins: [] })");
            expect(config).toContain("id: 'store', plugins: [ReviewsPlugin.init({})]");
            expect(config).toContain("import { ReviewsPlugin } from './plugins/reviews/reviews.plugin';");
            expect(project.fileExists('src/plugins/reviews/reviews.plugin.ts')).toBe(true);
            expect(entity.envelope).toMatchObject({ status: 'ok', output: { plugin: 'ReviewsPlugin' } });
            expect(service.envelope).toMatchObject({ status: 'ok' });
            expect(project.fileExists('src/plugins/reviews/services/review.service.ts')).toBe(true);
        } finally {
            project.cleanup();
        }
    });

    it('finds the list in the file --config names by the end of its path', async () => {
        const project = projectWithExtensionConfig('[]');
        try {
            const { envelope, exitCode, stderr } = await runCli(project.projectDir, [
                'add',
                'plugin',
                'reviews',
                '--config',
                'vendure-config.ts',
                '--json',
            ]);

            expect(exitCode, stderr).toBe(0);
            expect(envelope.output.addedTo).toBe(
                join(realpathSync(project.projectDir), 'src', 'vendure-config.ts'),
            );
            expect(project.readFile('src/vendure-config.ts')).toContain(
                "id: 'store', plugins: [ReviewsPlugin.init({})]",
            );
        } finally {
            project.cleanup();
        }
    });

    it('reports a --config file with neither a plugin list nor a VendureConfig as a coded error', async () => {
        const project = projectWithExtensionConfig('[]');
        try {
            project.writeFile('src/other.ts', 'export const other = 1;\n');
            const { envelope, exitCode } = await runCli(project.projectDir, [
                'add',
                'plugin',
                'reviews',
                '--config',
                'src/other.ts',
                '--json',
            ]);

            expect(exitCode).toBe(1);
            expect(envelope.error.code).toBe('add.vendure-config-not-found');
            expect(envelope.error.message).toContain('"src/other.ts" declares no VendureConfig.');
            expect(envelope.error.message).toContain(
                'or to a plugin list declared with defineShopExtension() from @vendure-e2e/plugin-list-cli-plugin.',
            );
            expect(project.fileExists('src/plugins')).toBe(false);
        } finally {
            project.cleanup();
        }
    });

    it('names the file and line of a list it cannot edit, and writes nothing', async () => {
        const project = projectWithExtensionConfig('someOtherPlugins');
        try {
            const { envelope, exitCode } = await runCli(project.projectDir, [
                'add',
                'plugin',
                'reviews',
                '--json',
            ]);

            expect(exitCode).toBe(1);
            expect(envelope).toMatchObject({
                status: 'error',
                error: {
                    code: 'add.plugin-list-not-editable',
                    message:
                        'Could not add the plugin to the plugin list at src/vendure-config.ts:4: "plugins" of ' +
                        'defineShopExtension() is not an array literal. Nothing was written.',
                },
            });
            expect(project.readFile('src/vendure-config.ts')).toBe(extensionConfig('someOtherPlugins'));
            expect(project.fileExists('src/plugins')).toBe(false);
        } finally {
            project.cleanup();
        }
    });
});

// Several extensions, none with the default id: `--extension` says which one gets the plugin.
describe('vendure add plugin with several extensions and no default', { timeout: 120_000 }, () => {
    const twoExtensions = [
        "import { defineShopConfig, defineShopExtension } from '@vendure-e2e/plugin-list-cli-plugin';",
        '',
        "const erp = defineShopExtension({ id: 'erp', plugins: [] });",
        "const crm = defineShopExtension({ id: 'crm', plugins: [] });",
        '',
        'export const config = defineShopConfig({ plugins: [erp, crm] });',
        '',
    ].join('\n');

    function projectWithTwoExtensions() {
        const project = createTestProject('add-plugin-extension');
        installCliPluginFixture(project, 'plugin-list-cli-plugin');
        project.writeFile('tsconfig.json', readFileSync(join(FIXTURE_DIR, 'tsconfig.json'), 'utf-8'));
        rmSync(join(project.projectDir, 'vendure-config.ts'));
        project.writeFile('src/vendure-config.ts', twoExtensions);
        return project;
    }

    it('adds the plugin to the extension that --extension names', async () => {
        const project = projectWithTwoExtensions();
        try {
            const { envelope, exitCode, stderr } = await runCli(project.projectDir, [
                'add',
                'plugin',
                'reviews',
                '--extension',
                'crm',
                '--json',
            ]);

            expect(exitCode, stderr).toBe(0);
            expect(envelope).toMatchObject({ status: 'ok', output: { plugin: 'ReviewsPlugin' } });
            const config = project.readFile('src/vendure-config.ts');
            expect(config).toContain("defineShopExtension({ id: 'erp', plugins: [] })");
            expect(config).toContain("id: 'crm', plugins: [ReviewsPlugin.init({})]");
            expect(project.fileExists('src/plugins/reviews/reviews.plugin.ts')).toBe(true);
        } finally {
            project.cleanup();
        }
    });

    it('stops under --json without --extension, and the fixes name the flag', async () => {
        const project = projectWithTwoExtensions();
        try {
            const { envelope, exitCode, stderr } = await runCli(project.projectDir, [
                'add',
                'plugin',
                'reviews',
                '--json',
            ]);

            expect(exitCode).toBe(1);
            expect(envelope).toMatchObject({
                status: 'error',
                error: {
                    code: 'add.plugin-list-not-editable',
                    fixes: [
                        { path: ['add', 'plugin'], input: { name: 'reviews', extension: 'erp' } },
                        { path: ['add', 'plugin'], input: { name: 'reviews', extension: 'crm' } },
                    ],
                },
            });
            expect(project.readFile('src/vendure-config.ts')).toBe(twoExtensions);
            expect(project.fileExists('src/plugins')).toBe(false);
        } finally {
            project.cleanup();
        }
    });

    it('names the extensions found for an id that matches none, and writes nothing', async () => {
        const project = projectWithTwoExtensions();
        try {
            const { envelope, exitCode } = await runCli(project.projectDir, [
                'add',
                'plugin',
                'reviews',
                '--extension',
                'nope',
                '--json',
            ]);

            expect(exitCode).toBe(1);
            expect(envelope).toMatchObject({
                status: 'error',
                error: {
                    code: 'add.extension-not-found',
                    message:
                        'Could not find the extension "nope" to add the plugin to: the ids found are "erp", ' +
                        '"crm". Nothing was written.',
                },
            });
            expect(project.readFile('src/vendure-config.ts')).toBe(twoExtensions);
            expect(project.fileExists('src/plugins')).toBe(false);
        } finally {
            project.cleanup();
        }
    });
});

// A project with both a VendureConfig and a call a package describes: the call is used, unless
// --config names the VendureConfig file.
describe('vendure add plugin with a VendureConfig and a described plugin list', { timeout: 120_000 }, () => {
    let dir: string;
    const read = (path: string) => readFileSync(join(dir, path), 'utf-8');

    beforeAll(() => {
        // Inside the repository, so the project resolves `@vendure/core` and the VendureConfig type.
        dir = join(import.meta.dirname, 'fixtures', `.tmp-add-both-${randomBytes(6).toString('hex')}`);
        const shared = [join(FIXTURE_DIR, 'test.db'), join(FIXTURE_DIR, 'migrations')];
        cpSync(FIXTURE_DIR, dir, { recursive: true, filter: path => !shared.some(s => path.startsWith(s)) });
        const fixture = join(import.meta.dirname, 'fixtures', 'cli-plugins', 'plugin-list-cli-plugin');
        cpSync(fixture, join(dir, 'node_modules', '@vendure-e2e', 'plugin-list-cli-plugin'), {
            recursive: true,
        });
        const packageJson = JSON.parse(read('package.json'));
        packageJson.dependencies['@vendure-e2e/plugin-list-cli-plugin'] = '1.0.0';
        packageJson.vendure = { cli: { plugins: ['@vendure-e2e/plugin-list-cli-plugin'] } };
        writeFileSync(join(dir, 'package.json'), JSON.stringify(packageJson, null, 2));
        writeFileSync(
            join(dir, 'src', 'extension.ts'),
            "import { defineShopExtension } from '@vendure-e2e/plugin-list-cli-plugin';\n\n" +
                "export const store = defineShopExtension({ id: 'store', plugins: [] });\n",
        );
    });

    afterAll(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it('adds the plugin to the VendureConfig file that --config names', async () => {
        const { envelope, exitCode, stderr } = await runCli(dir, [
            'add',
            'plugin',
            'first',
            '--config',
            'src/vendure-config.ts',
            '--json',
        ]);

        expect(exitCode, stderr).toBe(0);
        expect(envelope).toMatchObject({ status: 'ok', output: { plugin: 'FirstPlugin' } });
        expect(read('src/vendure-config.ts')).toContain('FirstPlugin.init({})');
        expect(read('src/extension.ts')).not.toContain('FirstPlugin');
    });

    it('adds the plugin to the described list, not the VendureConfig, without --config', async () => {
        const { envelope, exitCode, stderr } = await runCli(dir, ['add', 'plugin', 'second', '--json']);

        expect(exitCode, stderr).toBe(0);
        expect(envelope).toMatchObject({ status: 'ok', output: { plugin: 'SecondPlugin' } });
        expect(read('src/extension.ts')).toContain('plugins: [SecondPlugin.init({})]');
        expect(read('src/vendure-config.ts')).not.toContain('SecondPlugin');
    });
});

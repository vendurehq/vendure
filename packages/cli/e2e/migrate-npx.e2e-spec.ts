/**
 * E2E tests for `vendure migrate` run the way `npx @vendure/cli` runs it: the built CLI sits in a
 * `node_modules` of its own with only its declared dependencies, so `@vendure/core` and `typeorm`
 * resolve only from the project. The project's own `typescript` throws when it is loaded, because
 * the CLI compiles the config with its own TypeScript, whatever version the project has.
 *
 * The CLI must be built first: `bunx nx build cli`.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { CliCommandResult, createSimulatedGlobalInstall, SimulatedGlobalInstall } from './cli-test-utils.js';

const FIXTURE_DIR = join(import.meta.dirname, 'fixtures', 'test-project');
const CORE_PACKAGE_DIR = join(import.meta.dirname, '..', '..', 'core');

describe('vendure migrate from a CLI installed outside the project', { timeout: 120_000 }, () => {
    let cli: SimulatedGlobalInstall;
    let projectDir: string;
    let configPath: string;
    let originalConfig: string;

    beforeAll(() => {
        cli = createSimulatedGlobalInstall([]);
        projectDir = join(tmpdir(), 'vendure-cli-e2e', `migrate-npx-${process.pid}-${Date.now()}`);
        mkdirSync(join(projectDir, 'migrations'), { recursive: true });
        cpSync(join(FIXTURE_DIR, 'src'), join(projectDir, 'src'), { recursive: true });
        cpSync(join(FIXTURE_DIR, 'tsconfig.json'), join(projectDir, 'tsconfig.json'));
        cpSync(join(FIXTURE_DIR, 'package.json'), join(projectDir, 'package.json'));
        mkdirSync(join(projectDir, 'node_modules', '@vendure'), { recursive: true });
        symlinkSync(
            CORE_PACKAGE_DIR,
            join(projectDir, 'node_modules', '@vendure', 'core'),
            process.platform === 'win32' ? 'junction' : 'dir',
        );
        const typescriptDir = join(projectDir, 'node_modules', 'typescript');
        mkdirSync(typescriptDir);
        writeFileSync(
            join(typescriptDir, 'package.json'),
            JSON.stringify({ name: 'typescript', version: '6.0.2', main: 'index.js' }),
        );
        writeFileSync(
            join(typescriptDir, 'index.js'),
            "throw new Error('The CLI loaded the TypeScript of the project');\n",
        );
        configPath = join(projectDir, 'src', 'vendure-config.ts');
        originalConfig = readFileSync(configPath, 'utf-8');
    });

    beforeEach(() => {
        writeFileSync(configPath, originalConfig);
    });

    afterAll(() => {
        cli?.cleanup();
        if (projectDir) {
            rmSync(projectDir, { recursive: true, force: true });
        }
    });

    const vendure = (args: string[]) => cli.runCliCommand(args, { cwd: projectDir });

    function envelope(result: CliCommandResult): any {
        const lines = result.stdout.trim().split('\n');
        return JSON.parse(lines[lines.length - 1]);
    }

    /** Replaces the config's empty plugin list with a plugin whose configuration never settles. */
    function useConfigThatNeverSettles() {
        writeFileSync(
            configPath,
            originalConfig.replace(
                'plugins: [],',
                `plugins: [
        (() => {
            const { VendurePlugin } = require('@vendure/core');
            @VendurePlugin({ configuration: () => new Promise<never>(() => undefined) })
            class NeverConfigured {}
            return NeverConfigured;
        })(),
    ],`,
            ),
        );
    }

    it('generates, runs and reverts a migration', async () => {
        const generated = await vendure(['migrate', 'generate', 'initial', '--json']);
        expect(generated.exitCode).toBe(0);
        expect(envelope(generated)).toMatchObject({
            status: 'ok',
            output: { file: expect.stringContaining('initial') },
        });

        const ran = await vendure(['migrate', 'run', '--json']);
        expect(ran.exitCode).toBe(0);
        expect(envelope(ran)).toMatchObject({
            status: 'ok',
            output: { migrationsRan: [expect.stringContaining('Initial')] },
        });

        const asked = envelope(await vendure(['migrate', 'revert', '--json']));
        expect(asked.status).toBe('incomplete');
        const reverted = await vendure([
            'migrate',
            'revert',
            '--revert-migration',
            asked.needs[0].digest,
            '--json',
        ]);
        expect(reverted.exitCode).toBe(0);
        expect(envelope(reverted)).toMatchObject({ status: 'ok', output: { reverted: true } });
    });

    it('generates the GraphQL schema', async () => {
        const result = await vendure(['schema', '--api', 'admin', '--dir', projectDir, '--format', 'sdl']);

        expect(result.exitCode).toBe(0);
        expect(readFileSync(join(projectDir, 'schema.graphql'), 'utf-8')).toContain('type Query');
    });

    it('fails with a coded error when the config cannot be loaded', async () => {
        writeFileSync(configPath, `${originalConfig}\nthrow new Error('broken config');\n`);

        for (const command of ['run', 'revert', 'generate']) {
            const args = command === 'generate' ? ['generate', 'broken'] : [command];
            const result = await vendure(['migrate', ...args, '--json']);

            expect(result.exitCode).toBe(1);
            expect(envelope(result).error).toMatchObject({
                code: 'migrate.config-unreadable',
                message: expect.stringContaining('broken config'),
            });
        }
    });

    // #5001 — the command used to exit with code 0 after about 3 seconds, having run nothing
    it('fails when the config never finishes loading', async () => {
        useConfigThatNeverSettles();

        const result = await vendure(['migrate', 'run', '--json']);

        expect(result.exitCode).toBe(1);
        expect(envelope(result).error.code).toBe('cli.unfinished');
    });

    it('fails when the config never finishes loading, with the older --run flag', async () => {
        useConfigThatNeverSettles();

        const result = await vendure(['migrate', '--run']);

        expect(result.exitCode).toBe(1);
        expect(result.stderr + result.stdout).toContain('"migrate run" stopped before it finished');
    });
});

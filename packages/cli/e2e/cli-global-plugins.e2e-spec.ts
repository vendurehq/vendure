import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
    CliTestProject,
    createSimulatedGlobalInstall,
    createTestProject,
    installCliPluginFixture,
    SimulatedGlobalInstall,
} from './cli-test-utils.js';

/**
 * Exercises the CLI as it behaves when installed globally: its own package
 * inside a global `node_modules`, plugin packages beside it, and no project in
 * the directory it is run from.
 *
 * The rest of the e2e suite runs `dist/cli.js` straight out of the repository,
 * where the CLI is not inside any `node_modules` at all, so nothing there can
 * reach this code path.
 */
describe('Globally installed CLI plugins E2E', () => {
    let globalInstall: SimulatedGlobalInstall | undefined;
    let project: CliTestProject | undefined;

    afterEach(() => {
        globalInstall?.cleanup();
        globalInstall = undefined;
        project?.cleanup();
        project = undefined;
    });

    it('reports a globally installed plugin that is not enabled, and how to enable it', async () => {
        globalInstall = createSimulatedGlobalInstall(['cloud-cli-plugin']);

        const result = await globalInstall.runCliCommand(['project', 'list']);

        expect(result.stderr).toContain('Unknown command "project"');
        expect(result.stderr).toContain('installed but not enabled');
        expect(result.stderr).toContain('vendure plugins add --global @vendure-e2e/cloud-cli-plugin');
        expect(result.exitCode).toBe(1);
    });

    it('runs a globally enabled plugin command from a directory with no project', async () => {
        globalInstall = createSimulatedGlobalInstall(['cloud-cli-plugin']);

        const enabled = await globalInstall.runCliCommand([
            'plugins',
            'add',
            '--global',
            '@vendure-e2e/cloud-cli-plugin',
        ]);
        expect(enabled.stdout).toContain('for this machine');

        const result = await globalInstall.runCliCommand(['project', 'list']);

        expect(result.stdout).toContain('cloud-project');
        expect(result.exitCode).toBe(0);
    });

    it('enables a plugin from the environment alone, writing nothing', async () => {
        globalInstall = createSimulatedGlobalInstall(['cloud-cli-plugin']);

        const result = await globalInstall.runCliCommand(['project', 'list'], {
            env: { VENDURE_CLI_PLUGINS: '@vendure-e2e/cloud-cli-plugin' },
        });

        expect(result.stdout).toContain('cloud-project');
        expect(result.exitCode).toBe(0);
    });

    // OSS-2119: under --json, stderr holds JSON events only.
    it('gives --project and --dir to a globally enabled plugin command, with nothing on stderr', async () => {
        globalInstall = createSimulatedGlobalInstall(['cloud-cli-plugin']);

        const result = await globalInstall.runCliCommand(
            ['cloud', 'context', '--project', 'my-shop', '--dir', 'dist', '--json'],
            { env: { VENDURE_CLI_PLUGINS: '@vendure-e2e/cloud-cli-plugin' } },
        );

        expect(result.stderr).toBe('');
        expect(JSON.parse(result.stdout).output).toEqual({ project: 'my-shop', dir: 'dist' });
        expect(result.exitCode).toBe(0);
    });

    it('reports the global scope for a globally installed plugin', async () => {
        globalInstall = createSimulatedGlobalInstall(['cloud-cli-plugin']);

        const result = await globalInstall.runCliCommand(['plugins', '--json']);

        const { plugins } = JSON.parse(result.stdout).output;
        expect(plugins).toEqual([
            expect.objectContaining({
                packageName: '@vendure-e2e/cloud-cli-plugin',
                scope: 'global',
                status: 'not-enabled',
            }),
        ]);
    });

    /**
     * Guards the fixture itself. If it ever gained the packages a project
     * supplies, every test below would pass whether or not the CLI loads them
     * from the project, which is the flaw that let two such imports through.
     */
    it('provides only the packages the CLI declares', () => {
        const install = createSimulatedGlobalInstall([]);
        globalInstall = install;
        const beside = (name: string) => existsSync(join(install.cliDir, 'node_modules', name));

        expect(beside('commander')).toBe(true);
        for (const fromProject of ['typeorm', 'graphql', '@vendure/core']) {
            expect(beside(fromProject)).toBe(false);
        }
    });

    /**
     * A globally installed CLI has only its own production dependencies, so any
     * runtime import of a package it does not declare — `typeorm`, `graphql`,
     * `@vendure/core` — fails before a command can report anything. These run
     * the commands most exposed to that.
     */
    it('runs doctor from a global installation, without the packages only a project has', async () => {
        globalInstall = createSimulatedGlobalInstall([]);

        const result = await globalInstall.runCliCommand(['doctor']);

        expect(result.stderr).not.toContain('Cannot find module');
        expect(result.stdout).toContain('Vendure Doctor');
        expect(result.stdout).toContain('Project');
    });

    it('reports a missing project dependency instead of failing to import', async () => {
        globalInstall = createSimulatedGlobalInstall([]);

        const result = await globalInstall.runCliCommand(['schema', '--api', 'admin']);

        expect(result.stderr).not.toContain('Cannot find module');
    });

    it('reports an invalid machine-wide config without stopping the whole CLI', async () => {
        globalInstall = createSimulatedGlobalInstall([]);
        writeFileSync(globalInstall.configPath, JSON.stringify({ plugins: {} }));

        const result = await globalInstall.runCliCommand(['--version']);

        expect(result.stderr).toContain('Expected "plugins" to be an array of strings');
        // The version still prints: a broken config must not take out the
        // commands needed to fix it.
        expect(result.stdout).toMatch(/\d+\.\d+\.\d+/);
    });

    it('reports an unreadable machine-wide config as a file, not as a package', async () => {
        globalInstall = createSimulatedGlobalInstall([]);
        writeFileSync(globalInstall.configPath, '{ not json');

        const result = await globalInstall.runCliCommand(['--version']);

        expect(result.stderr).toContain('No CLI plugins were loaded from it');
        expect(result.stderr).toContain(globalInstall.configPath);
        // A file has no package name and cannot be disabled like one.
        expect(result.stderr).not.toContain('Failed to load CLI plugin');
        expect(result.stderr).not.toContain('plugins remove');
    });

    it('refuses to remove a plugin the environment variable supplies, and says why', async () => {
        globalInstall = createSimulatedGlobalInstall(['cloud-cli-plugin']);

        const result = await globalInstall.runCliCommand(
            ['plugins', 'remove', '--global', '@vendure-e2e/cloud-cli-plugin'],
            { env: { VENDURE_CLI_PLUGINS: '@vendure-e2e/cloud-cli-plugin' } },
        );

        // Removing it from the file would change nothing, so reporting success
        // would be a lie the next invocation contradicts.
        expect(result.stderr).toContain('enabled by the VENDURE_CLI_PLUGINS environment variable');
        expect(result.stdout).not.toContain('Disabled CLI plugin');
        expect(result.exitCode).toBe(1);
    });

    it('writes to the machine-wide list when the directory is not a Vendure project', async () => {
        globalInstall = createSimulatedGlobalInstall(['cloud-cli-plugin']);
        // A directory that is an npm package but has nothing to do with Vendure.
        writeFileSync(
            join(globalInstall.emptyDir, 'package.json'),
            JSON.stringify({ name: 'unrelated', dependencies: { express: '4.0.0' } }),
        );

        const result = await globalInstall.runCliCommand(['plugins', 'add', '@vendure-e2e/cloud-cli-plugin']);

        expect(result.stdout).toContain('for this machine');
        expect(result.stdout).toContain(globalInstall.configPath);
    });

    /**
     * With the CLI installed as a project devDependency, the node_modules it
     * sits in is the project's own, and its packages belong to the project
     * scope alone.
     */
    it('does not report a project dependency as a machine-wide plugin', async () => {
        project = createTestProject('global-scope-isolation');
        const packageName = installCliPluginFixture(project, 'cloud-cli-plugin');

        const result = await project.runCliCommand(['plugins', '--json']);

        const { plugins } = JSON.parse(result.stdout).output;
        expect(plugins).toEqual([
            expect.objectContaining({ packageName, scope: 'project', status: 'enabled' }),
        ]);
    });

    // A plugin enabled for the project is not named in the unknown-command hint.
    it('does not suggest enabling a plugin globally that the project already enables', async () => {
        globalInstall = createSimulatedGlobalInstall(['cloud-cli-plugin']);
        project = createTestProject('unknown-command-hint');
        installCliPluginFixture(project, 'cloud-cli-plugin');

        const result = await globalInstall.runCliCommand(['bogus'], { cwd: project.projectDir });

        expect(result.stderr).toContain('Unknown command "bogus"');
        expect(result.stderr).not.toContain('not enabled');
        expect(result.stderr).not.toContain('plugins add');
        expect(result.stderr).not.toContain('provides CLI commands');
        expect(result.exitCode).toBe(1);
    });

    // CLO-1561: a plugin enabled globally from another project made every
    // command in a project without it print a load failure.
    describe('a globally enabled plugin the project does not have', () => {
        const packageName = '@vendure-e2e/cloud-cli-plugin';
        let configDir: string;

        afterEach(() => rmSync(configDir, { recursive: true, force: true }));

        async function run(args: string[]) {
            configDir = mkdtempSync(join(tmpdir(), 'vendure-cli-e2e-config-'));
            writeFileSync(join(configDir, 'cli.json'), JSON.stringify({ plugins: [packageName] }));
            project = createTestProject('global-plugin-not-installed');
            project.writeFile('bun.lock', '');
            return project.runCliCommand(args, {
                expectError: true,
                env: { VENDURE_CLI_CONFIG_DIR: configDir },
            });
        }

        it('does not report it on an unrelated command', async () => {
            const result = await run(['--version']);

            expect(result.stderr).not.toContain('Failed to load CLI plugin');
            expect(result.stderr).not.toContain('plugins remove');
            expect(result.exitCode).toBe(0);
        });

        it('names the fix for this project when an unknown command could be its own', async () => {
            const result = await run(['project', 'list']);

            expect(result.stderr).toContain('Unknown command "project"');
            expect(result.stderr).toContain(`${packageName} is enabled globally but not installed in `);
            expect(result.stderr).toContain(
                `Install it with: bun add -D ${packageName} && vendure plugins add ${packageName}`,
            );
            expect(result.stderr).not.toContain('plugins remove --global');
            expect(result.exitCode).toBe(1);
        });
    });
});

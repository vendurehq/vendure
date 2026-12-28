/*
 * E2E tests for which project's CLI plugins load in a workspace, observed through a plugin that
 * extends `vendure dev` with `defineCommandExtension`: its flag is in the help of `dev` only when
 * the plugin loaded.
 *
 * To run these tests:
 * npm run vitest -- --config e2e/vitest.e2e.config.mts
 */
import { mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CliTestProject, createTestProject, installCliPluginFixture } from './cli-test-utils.js';

describe('Workspace project plugin loading', () => {
    let project: CliTestProject;
    const extension = '@vendure-e2e/extension-cli-plugin';

    beforeAll(() => {
        project = createTestProject('cli-workspace-plugins');
        // A plugin that extends `dev` shows which project's plugins were loaded for it: its flag
        // is in the help of `dev` only when the plugin loaded.
        installCliPluginFixture(project, 'extension-cli-plugin');
        const server = path.join(project.projectDir, 'server');
        mkdirSync(server);
        for (const name of ['package.json', 'node_modules']) {
            renameSync(path.join(project.projectDir, name), path.join(server, name));
        }
        project.writeFile('package.json', JSON.stringify({ workspaces: ['server'] }));
    });

    afterAll(() => project.cleanup());

    it.each([['dev'], ['dev', '--project', 'server'], ['dev', '--project=server']])(
        'loads the member plugin before parsing %j',
        async (...args) => {
            const result = await project.runCliCommand([...args, '--help']);
            expect(result.stdout).toContain('--cloud-project');
        },
    );

    it('uses the member allowlist for plugin management', async () => {
        const listed = await project.runCliCommand(['plugins', '--json']);
        expect(JSON.parse(listed.stdout).output.plugins).toContainEqual(
            expect.objectContaining({ packageName: extension, scope: 'project', status: 'enabled' }),
        );
        try {
            await project.runCliCommand(['plugins', 'remove', extension]);
            expect(JSON.parse(project.readFile('server/package.json')).vendure.cli.plugins).toEqual([]);
            expect(JSON.parse(project.readFile('package.json')).vendure).toBeUndefined();
        } finally {
            await project.runCliCommand(['plugins', 'add', extension]);
        }
    });

    it('rejects an invalid explicit project before loading plugins', async () => {
        // With --help, a loaded plugin's extension would list --cloud-project.
        const result = await project.runCliCommand(['dev', '--project', 'missing', '--help'], {
            expectError: true,
        });
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain('Invalid --project directory');
        expect(result.stdout).not.toContain('--cloud-project');
    });

    it('reports ambiguous members and lets --project select one', async () => {
        project.writeFile('other/package.json', JSON.stringify({ dependencies: { '@vendure/core': '*' } }));
        project.writeFile('package.json', JSON.stringify({ workspaces: ['server', 'other'] }));
        try {
            const result = await project.runCliCommand(['dev'], { expectError: true });
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain(
                `Multiple Vendure projects found in "${project.projectDir}": other, server.`,
            );
            expect(result.stderr).toContain('Use --project <dir>');
            // A loaded member's extension would list --cloud-project in the help.
            const devHelp = await project.runCliCommand(['dev', '--help']);
            expect(devHelp.stderr).toContain('Multiple Vendure projects found');
            expect(devHelp.stdout).toContain('Usage: vendure dev');
            expect(devHelp.stdout).not.toContain('--cloud-project');
            const help = await project.runCliCommand(['--help']);
            expect(help.stdout).toContain('Usage: vendure');
            expect(help.stderr).toContain('Multiple Vendure projects found');
            const doctor = await project.runCliCommand(['doctor', '--format', 'json'], { expectError: true });
            expect(() => JSON.parse(doctor.stdout)).not.toThrow();
            const rootPackage = project.readFile('package.json');
            const serverPackage = project.readFile('server/package.json');
            const removed = await project.runCliCommand(['plugins', 'remove', extension], {
                expectError: true,
            });
            expect(removed.exitCode).toBe(1);
            expect(removed.stderr).toContain('Multiple Vendure projects found');
            expect(project.readFile('package.json')).toBe(rootPackage);
            expect(project.readFile('server/package.json')).toBe(serverPackage);

            const selected = await project.runCliCommand(['dev', '--project', 'server', '--help']);
            expect(selected.stdout).toContain('--cloud-project');
        } finally {
            project.writeFile('package.json', JSON.stringify({ workspaces: ['server'] }));
        }
    });
});

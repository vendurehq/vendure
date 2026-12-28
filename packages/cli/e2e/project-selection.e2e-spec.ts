/*
 * Runs the CLI from a folder above its projects. `--dir` selects the project to build, and the
 * CLI starts from a parent folder of two projects without reporting that it cannot choose.
 *
 * Requires the CLI to be built.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const cliPath = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
// A TypeScript the fixture projects can compile with.
const typescriptDir = path.join(import.meta.dirname, 'fixtures', 'ts5-project', 'node_modules', 'typescript');

const TIMEOUT_MS = 120_000;

function writeProject(dir: string) {
    mkdirSync(path.join(dir, 'src'), { recursive: true });
    mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    symlinkSync(typescriptDir, path.join(dir, 'node_modules', 'typescript'), 'dir');
    writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({
            name: path.basename(dir),
            private: true,
            dependencies: { '@vendure/core': '4.0.0' },
        }),
    );
    writeFileSync(
        path.join(dir, 'tsconfig.json'),
        JSON.stringify({
            compilerOptions: { module: 'commonjs', target: 'es2019', strict: true, outDir: './dist' },
            include: ['src/**/*.ts'],
        }),
    );
    writeFileSync(path.join(dir, 'src', 'index.ts'), `export const name = '${path.basename(dir)}';\n`);
}

describe('selecting a project from a folder above it', () => {
    let root: string;
    let configDir: string;

    const cli = (args: string[], cwd: string) =>
        spawnSync(process.execPath, [cliPath, ...args], {
            cwd,
            encoding: 'utf-8',
            env: {
                PATH: process.env.PATH,
                HOME: configDir,
                XDG_CONFIG_HOME: configDir,
                CI: 'true',
                VENDURE_CLI_CONFIG_DIR: path.join(configDir, 'vendure'),
                VENDURE_DISABLE_TELEMETRY: 'true',
            },
        });

    beforeAll(() => {
        if (!existsSync(cliPath) || !existsSync(typescriptDir)) {
            throw new Error('The CLI must be built, and "bun install" run, before these tests');
        }
        configDir = mkdtempSync(path.join(tmpdir(), 'vendure-selection-config-'));
        root = mkdtempSync(path.join(tmpdir(), 'vendure-selection-'));
        writeFileSync(
            path.join(root, 'package.json'),
            JSON.stringify({ private: true, workspaces: ['apps/*'] }),
        );
        writeProject(path.join(root, 'apps', 'one'));
        writeProject(path.join(root, 'apps', 'two'));
        // Two projects as direct children of a folder that is no workspace root.
        mkdirSync(path.join(root, 'parent'));
        writeProject(path.join(root, 'parent', 'first'));
        writeProject(path.join(root, 'parent', 'second'));
    });

    afterAll(() => {
        rmSync(root, { recursive: true, force: true });
        rmSync(configDir, { recursive: true, force: true });
    });

    it(
        'builds the project that --dir names from a monorepo root',
        () => {
            const result = cli(['build', 'server', '--no-progress', '--dir', 'apps/one'], root);

            expect(result.stdout + result.stderr).not.toContain('more than one');
            expect(result.status).toBe(0);
            expect(existsSync(path.join(root, 'apps', 'one', 'dist', 'index.js'))).toBe(true);
            expect(existsSync(path.join(root, 'apps', 'two', 'dist'))).toBe(false);
            expect(existsSync(path.join(root, 'dist'))).toBe(false);
        },
        TIMEOUT_MS,
    );

    // 3.x had `vendure dev --project <dir>`, so people type it. It never selects a directory now.
    it(
        'refuses --project, and says to use --dir',
        () => {
            const advice = 'Use --dir <dir> to select the directory of the Vendure project.';
            for (const command of [['dev'], ['build', 'server'], ['mcp'], ['console', 'status']]) {
                const result = cli([...command, '--project', 'apps/two'], root);
                expect(result.status, command.join(' ')).toBe(1);
                expect(result.stderr, command.join(' ')).toContain(`unknown option '--project'. `);
                expect(result.stderr, command.join(' ')).toContain(advice);
            }

            const flag = cli(['dev', '--project=apps/two', '--json'], root);
            const input = cli(['build', '--input', '{"project":"apps/two"}', '--json'], root);
            for (const [result, text] of [
                [flag, advice],
                [input, 'Use the input "dir" to select the directory of the Vendure project.'],
            ] as const) {
                const { error } = JSON.parse(result.stdout);
                expect(error.code).toBe('cli.usage');
                expect(error.message).toContain(text);
            }
            expect(existsSync(path.join(root, 'apps', 'two', 'dist'))).toBe(false);
        },
        TIMEOUT_MS,
    );

    it(
        'prints the help from a folder that holds two projects',
        () => {
            const result = cli(['--help'], path.join(root, 'parent'));

            expect(result.status).toBe(0);
            expect(result.stdout).toContain('Usage');
            expect(result.stderr).not.toMatch(/more than one|ambiguous/i);
        },
        TIMEOUT_MS,
    );
});

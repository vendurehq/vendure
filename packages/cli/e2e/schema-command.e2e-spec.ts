/**
 * E2E tests for `vendure schema` in a monorepo. They run the built CLI (`dist/cli.js`) against
 * `fixtures/schema-monorepo`: a workspace root that has no Vendure dependency of its own, with
 * three projects. Each project has a custom field named after it, which shows in its schema.
 */
import * as fs from 'fs-extra';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { stripAnsi } from '../src/shared/strip-ansi.js';

const CLI_PATH = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const FIXTURE_DIR = path.join(import.meta.dirname, 'fixtures', 'schema-monorepo');
const FLAGS = ['serverFlag', 'otherFlag', 'solutionFlag'];

let workDir: string;
let root: string;

/** Runs `vendure schema` with the built CLI, from `cwd` relative to the monorepo root. */
function schema(args: string[], cwd = '.') {
    const result = spawnSync(process.execPath, [CLI_PATH, 'schema', ...args], {
        cwd: path.join(root, cwd),
        encoding: 'utf-8',
        timeout: 90_000,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...process.env,
            // The CLI config of the machine must not leak into the test.
            VENDURE_CLI_CONFIG_DIR: path.join(workDir, 'cli-config'),
        },
    });
    return {
        exitCode: result.status,
        output: stripAnsi(`${result.stdout}\n${result.stderr}`),
    };
}

/** The custom fields of the fixture projects that the written schema has. */
function flagsIn(file: string): string[] {
    const sdl = fs.readFileSync(file, 'utf-8');
    return FLAGS.filter(flag => sdl.includes(flag));
}

describe('vendure schema in a monorepo', { timeout: 120_000 }, () => {
    beforeAll(() => {
        // A copy outside the repository: the root of the monorepo has no Vendure dependency, so no
        // parent directory of it may have one either.
        workDir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'vendure-cli-schema-e2e-')));
        root = path.join(workDir, 'schema-monorepo');
        fs.copySync(FIXTURE_DIR, root);
        // The projects resolve @vendure/core from the dependencies of the repository.
        fs.ensureSymlinkSync(
            path.join(import.meta.dirname, '..', '..', '..', 'node_modules'),
            path.join(workDir, 'node_modules'),
            'dir',
        );
    });
    afterAll(() => fs.removeSync(workDir));
    afterEach(() => {
        for (const file of fs.readdirSync(root).filter(name => name.endsWith('.graphql'))) {
            fs.removeSync(path.join(root, file));
        }
    });

    describe('from the root of the monorepo', () => {
        it('uses the project that --config points to', () => {
            const result = schema(['--api', 'admin', '--config', 'apps/server/src/vendure-config.ts']);

            expect(result.exitCode).toBe(0);
            // Written to the directory of the project.
            expect(flagsIn(path.join(root, 'apps/server/schema.graphql'))).toEqual(['serverFlag']);
            expect(result.output).not.toContain('Multiple Vendure projects');
        });

        it('uses the project that --project selects', () => {
            const out = path.join(workDir, 'out');
            fs.ensureDirSync(out);

            const result = schema(['--api', 'shop', '--out', out, '--project', 'apps/other']);

            expect(result.exitCode).toBe(0);
            expect(flagsIn(path.join(out, 'schema-shop.graphql'))).toEqual(['otherFlag']);
        });

        it('says to use --project when several projects are found, and none is selected', () => {
            const result = schema(['--api', 'admin']);

            expect(result.exitCode).toBe(1);
            expect(result.output).toContain('Multiple Vendure projects found in');
            expect(result.output).toContain('Use --project <dir> to select one.');
            expect(result.output).not.toContain('Use dev --project');
            expect(fs.existsSync(path.join(root, 'schema.graphql'))).toBe(false);
        });

        it('says to use --project when the monorepo declares no workspaces', () => {
            const rootPackageJson = path.join(root, 'package.json');
            const original = fs.readFileSync(rootPackageJson, 'utf-8');
            fs.writeJsonSync(rootPackageJson, { name: 'schema-monorepo', private: true });
            try {
                const result = schema(['--api', 'admin']);

                expect(result.exitCode).toBe(1);
                expect(result.output).toContain('Multiple Vendure projects found in');
                expect(result.output).toContain('Use --project <dir> to select one.');
                expect(result.output).not.toContain('must be run from a Vendure project directory');
            } finally {
                fs.writeFileSync(rootPackageJson, original);
            }
        });

        it('rejects a --project that is not a Vendure project', () => {
            const result = schema(['--api', 'admin', '--project', 'apps']);

            expect(result.exitCode).toBe(1);
            expect(result.output).toContain('Invalid --project directory');
        });
    });

    describe('from a project whose tsconfig.json is a solution file', () => {
        it('generates the schema', () => {
            const result = schema(['--api', 'admin'], 'apps/solution');

            expect(result.output).not.toContain('Could not find the root directory of the project');
            expect(result.exitCode).toBe(0);
            expect(flagsIn(path.join(root, 'apps/solution/schema.graphql'))).toEqual(['solutionFlag']);
        });

        it('generates the schema from the root with --config', () => {
            const result = schema(['--api', 'admin', '--config', 'apps/solution/src/vendure-config.ts']);

            expect(result.exitCode).toBe(0);
            expect(flagsIn(path.join(root, 'apps/solution/schema.graphql'))).toEqual(['solutionFlag']);
        });
    });
});

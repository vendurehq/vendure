import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { checkProjectCli, resolveCliFrom } from './project.js';

const roots: string[] = [];

/** Writes files under a new temporary directory, and returns its real path. */
function tree(files: Record<string, string>): string {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-mcp-project-')));
    roots.push(root);
    for (const [file, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), content);
    }
    return root;
}

const vendureProject = JSON.stringify({ dependencies: { '@vendure/core': '4.0.0' } });
const cliPackage = (version: string) =>
    JSON.stringify({ name: '@vendure/cli', version, bin: { vendure: 'dist/cli.js' } });

afterEach(() => {
    for (const root of roots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

describe('checkProjectCli()', () => {
    it("accepts the project's own @vendure/cli", () => {
        const root = tree({
            'package.json': vendureProject,
            'node_modules/@vendure/cli/package.json': cliPackage('4.0.0'),
        });

        expect(checkProjectCli(root, path.join(root, 'node_modules/@vendure/cli'), '4.0.0')).toEqual({
            ok: true,
        });
    });

    // npx falls back to a global install when the folder it was started in has none.
    it('refuses another @vendure/cli, and names the version the project installs', () => {
        const root = tree({
            'package.json': vendureProject,
            'node_modules/@vendure/cli/package.json': cliPackage('4.0.0'),
        });
        const global = tree({ 'lib/node_modules/@vendure/cli/package.json': cliPackage('3.8.0') });

        const check = checkProjectCli(root, path.join(global, 'lib/node_modules/@vendure/cli'), '3.8.0');

        expect(check).toMatchObject({
            ok: false,
            reason: 'other-cli',
            runningVersion: '3.8.0',
            local: { version: '4.0.0' },
        });
    });

    it('refuses to serve a project that does not install @vendure/cli', () => {
        const root = tree({ 'package.json': vendureProject });
        const global = tree({ 'lib/node_modules/@vendure/cli/package.json': cliPackage('4.0.0') });

        expect(
            checkProjectCli(root, path.join(global, 'lib/node_modules/@vendure/cli'), '4.0.0'),
        ).toMatchObject({
            ok: false,
            reason: 'not-installed',
        });
    });
});

describe('resolveCliFrom()', () => {
    it('resolves a hoisted install from a monorepo package, with the binary of its package.json', () => {
        const root = tree({
            'node_modules/@vendure/cli/package.json': cliPackage('4.0.0'),
            'apps/server/package.json': vendureProject,
        });

        expect(resolveCliFrom(path.join(root, 'apps/server'))).toEqual({
            dir: path.join(root, 'node_modules/@vendure/cli'),
            version: '4.0.0',
            bin: path.join(root, 'node_modules/@vendure/cli/dist/cli.js'),
        });
    });
});

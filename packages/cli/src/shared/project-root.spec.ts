import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
    AmbiguousVendureProjectError,
    INSIDE_VENDURE_PROJECT,
    projectRootOrThrow,
    resolveProjectRoot,
} from './project-root.js';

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

afterEach(() => {
    for (const root of roots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

describe('resolveProjectRoot() from where an MCP client starts', () => {
    it('finds the project from a subfolder', () => {
        const root = tree({ 'package.json': vendureProject, 'src/plugins/reviews/x.ts': '' });

        expect(
            resolveProjectRoot(path.join(root, 'src/plugins/reviews'), {
                stopAtGitRoot: true,
                workspaces: 'ancestors',
            }),
        ).toEqual({
            kind: 'found',
            dir: root,
        });
    });

    it('finds the project from a git worktree of it', () => {
        const root = tree({ 'package.json': vendureProject, 'src/x.ts': '' });
        const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
        git('init', '-q');
        git('add', '-A');
        git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'init');
        const worktree = path.join(root, '..', `${path.basename(root)}-worktree`);
        roots.push(worktree);
        git('worktree', 'add', '-q', worktree);

        expect(
            resolveProjectRoot(path.join(worktree, 'src'), { stopAtGitRoot: true, workspaces: 'ancestors' }),
        ).toEqual({
            kind: 'found',
            dir: worktree,
        });
    });

    it('finds the one project of a monorepo from its root', () => {
        const root = tree({
            'package.json': JSON.stringify({ private: true, workspaces: ['apps/*'] }),
            'apps/server/package.json': vendureProject,
            'apps/storefront/package.json': JSON.stringify({ dependencies: { next: '15' } }),
        });

        expect(resolveProjectRoot(root, { stopAtGitRoot: true, workspaces: 'ancestors' })).toEqual({
            kind: 'found',
            dir: path.join(root, 'apps/server'),
        });
        // From another package of the monorepo, it walks up to the root and finds it from there.
        expect(
            resolveProjectRoot(path.join(root, 'apps/storefront'), {
                stopAtGitRoot: true,
                workspaces: 'ancestors',
            }),
        ).toEqual({
            kind: 'found',
            dir: path.join(root, 'apps/server'),
        });
    });

    it('lists the projects of a monorepo root that holds more than one', () => {
        const root = tree({
            'package.json': JSON.stringify({ private: true, workspaces: ['apps/*'] }),
            'apps/one/package.json': vendureProject,
            'apps/two/package.json': vendureProject,
        });

        expect(resolveProjectRoot(root, { stopAtGitRoot: true, workspaces: 'ancestors' })).toEqual({
            kind: 'ambiguous',
            root,
            candidates: [path.join(root, 'apps/one'), path.join(root, 'apps/two')],
        });
    });

    // The package-folder search applies only at a git root or a workspace root.
    it('does not take a folder next to an unrelated project for that project', () => {
        const root = tree({
            'apps/shop/package.json': vendureProject,
            'apps/blog/package.json': JSON.stringify({ dependencies: { astro: '5' } }),
        });

        expect(
            resolveProjectRoot(path.join(root, 'apps/blog'), {
                stopAtGitRoot: true,
                workspaces: 'ancestors',
            }),
        ).toEqual({
            kind: 'not-found',
            hints: [],
        });
    });

    it('stops at the git root', () => {
        const outer = tree({ 'package.json': vendureProject, 'inner/package.json': JSON.stringify({}) });
        execFileSync('git', ['init', '-q'], { cwd: path.join(outer, 'inner') });

        expect(
            resolveProjectRoot(path.join(outer, 'inner'), { stopAtGitRoot: true, workspaces: 'ancestors' }),
        ).toEqual({
            kind: 'not-found',
            hints: [],
        });
    });

    // pnpm declares its members in pnpm-workspace.yaml, not in package.json.
    it('lists the projects of a pnpm workspace root that holds more than one', () => {
        const root = tree({
            'package.json': JSON.stringify({ private: true }),
            'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n",
            'apps/one/package.json': vendureProject,
            'apps/two/package.json': vendureProject,
        });

        expect(resolveProjectRoot(root, { stopAtGitRoot: true, workspaces: 'ancestors' })).toMatchObject({
            kind: 'ambiguous',
            candidates: [path.join(root, 'apps/one'), path.join(root, 'apps/two')],
        });
    });

    it('finds nothing outside a Vendure project', () => {
        const root = tree({ 'package.json': JSON.stringify({ dependencies: { express: '5' } }) });

        expect(resolveProjectRoot(root, { stopAtGitRoot: true, workspaces: 'ancestors' })).toEqual({
            kind: 'not-found',
            hints: [],
        });
    });
});

describe('resolveProjectRoot() options', () => {
    const monorepo = () =>
        tree({
            'package.json': JSON.stringify({ private: true, workspaces: ['apps/*'] }),
            'apps/server/package.json': vendureProject,
            'apps/server/src/vendure-config.ts': '',
            'apps/other/package.json': vendureProject,
            'apps/other/src/vendure-config.ts': '',
            'apps/web/package.json': JSON.stringify({ dependencies: { next: '15' } }),
        });

    it('uses the project that `project` names, relative to the working directory', () => {
        const root = monorepo();

        expect(resolveProjectRoot(root, { project: 'apps/other' })).toEqual({
            kind: 'found',
            dir: path.join(root, 'apps/other'),
        });
    });

    it('rejects a `project` that is not a Vendure project, and names the directory', () => {
        const root = monorepo();

        expect(resolveProjectRoot(root, { project: 'apps/web' })).toMatchObject({
            kind: 'invalid',
            dir: path.join(root, 'apps/web'),
            expected: expect.stringContaining('@vendure/core'),
        });
        expect(resolveProjectRoot(root, { project: 'apps/web', accept: 'vendure' })).toMatchObject({
            expected: expect.stringContaining('@vendure scope'),
        });
        expect(resolveProjectRoot(root, { project: 'missing' })).toMatchObject({ kind: 'invalid' });
        expect(() => projectRootOrThrow(resolveProjectRoot(root, { project: 'apps/web' }), root)).toThrow(
            /Invalid --project directory/,
        );
    });

    it('uses the project that `config` belongs to, and prefers `project`', () => {
        const root = monorepo();

        expect(resolveProjectRoot(root, { config: 'apps/other/src/vendure-config.ts' })).toEqual({
            kind: 'found',
            dir: path.join(root, 'apps/other'),
        });
        expect(
            resolveProjectRoot(root, { project: 'apps/server', config: 'apps/other/src/vendure-config.ts' }),
        ).toEqual({ kind: 'found', dir: path.join(root, 'apps/server') });
    });

    it('selects no project for a `config` that is not a file, so it is found in the project', () => {
        const root = monorepo();

        expect(resolveProjectRoot(root, { config: 'vendure-config.ts' })).toMatchObject({
            kind: 'ambiguous',
        });
        expect(resolveProjectRoot(path.join(root, 'apps/server'), { config: 'vendure-config.ts' })).toEqual({
            kind: 'found',
            dir: path.join(root, 'apps/server'),
        });
    });

    it('names --project when a workspace has several projects and none is selected', () => {
        const root = monorepo();

        expect(() => projectRootOrThrow(resolveProjectRoot(root), root)).toThrow(
            AmbiguousVendureProjectError,
        );
        expect(() => projectRootOrThrow(resolveProjectRoot(root), root)).toThrow(
            /Multiple Vendure projects found .*apps\/other, apps\/server\. Use --project <dir> to select one/,
        );
    });

    it('does not pick one of several projects of a monorepo that declares no workspaces', () => {
        const root = monorepo();
        fs.writeFileSync(path.join(root, 'package.json'), '{}');

        expect(resolveProjectRoot(root)).toMatchObject({ kind: 'ambiguous' });
    });

    it('names --project when there is no project', () => {
        const root = tree({ 'package.json': '{}' });

        expect(() => projectRootOrThrow(resolveProjectRoot(root), root)).toThrow(
            /No Vendure project found .* Use --project <dir>/,
        );
    });

    it('names the projects that are direct children, and selects none of them', () => {
        const root = tree({ 'server/package.json': vendureProject, 'shop/package.json': vendureProject });

        expect(resolveProjectRoot(root)).toEqual({
            kind: 'not-found',
            hints: [path.join(root, 'server'), path.join(root, 'shop')],
        });
    });

    it('finds a project in a scoped package folder', () => {
        const root = tree({ 'packages/@acme/server/package.json': vendureProject });

        expect(resolveProjectRoot(root)).toEqual({
            kind: 'found',
            dir: path.join(root, 'packages/@acme/server'),
        });
    });

    it('answers the loose question with any Vendure dependency, and does not look into workspaces', () => {
        const plugin = tree({
            'package.json': JSON.stringify({ devDependencies: { '@vendure/testing': '4.0.0' } }),
            'src/x.ts': '',
        });
        const root = monorepo();

        expect(resolveProjectRoot(path.join(plugin, 'src'), INSIDE_VENDURE_PROJECT)).toEqual({
            kind: 'found',
            dir: plugin,
        });
        expect(resolveProjectRoot(plugin)).toEqual({ kind: 'not-found', hints: [] });
        expect(resolveProjectRoot(root, INSIDE_VENDURE_PROJECT)).toEqual({ kind: 'not-found', hints: [] });
    });
});

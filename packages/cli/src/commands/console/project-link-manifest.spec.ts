import fs from 'fs-extra';
import * as fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { LINK_ID, OTHER_LINK_ID, manifest } from './console.fixtures.js';
import {
    ProjectLinkManifest,
    consoleOriginsForManifest,
    getProjectLinkManifestPath,
    parseProjectLinkManifest,
    readProjectLinkManifest,
    resolveConsoleProjectRoot,
    writeProjectLinkManifestAtomic,
} from './project-link-manifest.js';

const UUID_V7_LINK_ID = '55555555-5555-7555-8555-555555555555';

const temporaryDirectories: string[] = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.removeSync(directory);
    }
});

describe('Project Link Manifest', () => {
    it('parses a manifest without Console origins and resolves it to production', () => {
        expect(parseProjectLinkManifest(structuredClone(manifest), LINK_ID)).toEqual(manifest);
        expect(consoleOriginsForManifest(manifest)).toEqual({
            appOrigin: 'https://console.vendure.io',
            apiOrigin: 'https://api.vendure.io',
        });

        const root = vendureProject();
        const manifestPath = getProjectLinkManifestPath(root);
        fs.ensureDirSync(path.dirname(manifestPath));
        fs.writeJsonSync(manifestPath, manifest);
        const read = readProjectLinkManifest(root);
        expect(read).toMatchObject({ kind: 'valid', manifest });
        if (read.kind === 'valid') {
            expect(consoleOriginsForManifest(read.manifest)).toEqual({
                appOrigin: 'https://console.vendure.io',
                apiOrigin: 'https://api.vendure.io',
            });
        }
    });

    it('parses and reconstructs the exact contract with Console origins', () => {
        const current: ProjectLinkManifest = {
            ...manifest,
            schemaVersion: 1,
            console: {
                appOrigin: 'https://staging.console.vendure.io',
                apiOrigin: 'https://staging.api.vendure.io',
            },
        };

        expect(parseProjectLinkManifest(structuredClone(current), LINK_ID)).toEqual(current);
        expect(consoleOriginsForManifest(current)).toEqual(current.console);
    });

    it('rejects unexpected fields and a mismatched link ID', () => {
        expect(() => parseProjectLinkManifest({ ...manifest, pollingSecret: 'secret' })).toThrow(
            'unexpected or missing fields',
        );
        expect(() => parseProjectLinkManifest(manifest, OTHER_LINK_ID)).toThrow(
            'does not match the created link request',
        );
        expect(() => parseProjectLinkManifest({ ...manifest, schemaVersion: 2 })).toThrow(
            'schemaVersion must be 1',
        );
    });

    it('accepts UUIDs without restricting the server to version 4', () => {
        const versionSevenManifest: ProjectLinkManifest = {
            ...manifest,
            project: { ...manifest.project, id: UUID_V7_LINK_ID },
        };

        expect(parseProjectLinkManifest(versionSevenManifest)).toEqual(versionSevenManifest);
    });

    it.each([
        [
            'a path',
            {
                appOrigin: 'https://console.vendure.io/link',
                apiOrigin: 'https://api.vendure.io',
            },
        ],
        [
            'a query',
            {
                appOrigin: 'https://console.vendure.io',
                apiOrigin: 'https://api.vendure.io?target=staging',
            },
        ],
        [
            'credentials',
            {
                appOrigin: 'https://user:secret@console.vendure.io',
                apiOrigin: 'https://api.vendure.io',
            },
        ],
        [
            'an untrusted host',
            {
                appOrigin: 'https://console.example.com',
                apiOrigin: 'https://api.example.com',
            },
        ],
    ])('rejects Console origins with %s', (_label, console) => {
        expect(() =>
            parseProjectLinkManifest({
                ...manifest,
                schemaVersion: 1,
                console,
            }),
        ).toThrow();
    });

    it('reports malformed JSON without including file contents', () => {
        const root = vendureProject();
        const manifestPath = getProjectLinkManifestPath(root);
        fs.ensureDirSync(path.dirname(manifestPath));
        fs.writeFileSync(manifestPath, '{"pollingSecret":"do-not-print"');

        const result = readProjectLinkManifest(root);

        expect(result).toMatchObject({ kind: 'invalid', reason: 'The file is not valid JSON.' });
        expect(JSON.stringify(result)).not.toContain('do-not-print');
    });

    it('resolves the nearest ancestor Vendure project', () => {
        const root = vendureProject();
        const nested = path.join(root, 'src', 'plugins', 'example');
        fs.ensureDirSync(nested);

        expect(resolveConsoleProjectRoot(nested)).toBe(root);
    });

    it('resolves apps/vendure from the workspace root', () => {
        const workspace = temporaryDirectory();
        fs.ensureDirSync(path.join(workspace, '.git'));
        fs.writeJsonSync(path.join(workspace, 'package.json'), { private: true });
        const project = vendureProject(path.join(workspace, 'apps', 'vendure'));
        const nested = path.join(project, 'src');
        fs.ensureDirSync(nested);

        expect(resolveConsoleProjectRoot(workspace)).toBe(project);
        expect(resolveConsoleProjectRoot(nested)).toBe(project);
    });

    it('resolves one workspace project and rejects ambiguous workspaces', () => {
        const workspace = temporaryDirectory();
        fs.writeJsonSync(path.join(workspace, 'package.json'), { private: true });
        const first = vendureProject(path.join(workspace, 'apps', 'server'));

        expect(resolveConsoleProjectRoot(workspace)).toBe(first);

        vendureProject(path.join(workspace, 'packages', 'second-server'));
        expect(() => resolveConsoleProjectRoot(workspace)).toThrow('Multiple Vendure projects were found');
    });

    it('names the project directory when run from a folder that holds one project', () => {
        const workspace = temporaryDirectory();
        fs.writeJsonSync(path.join(workspace, 'package.json'), { private: true });
        vendureProject(path.join(workspace, 'server'));

        expect(() => resolveConsoleProjectRoot(workspace)).toThrow(
            'Found a Vendure project in `server`. Run the command there, or pass `server` as project.',
        );
    });

    it('resolves the one project of a declared workspace outside the conventional directories', () => {
        const workspace = temporaryDirectory();
        fs.writeJsonSync(path.join(workspace, 'package.json'), { private: true, workspaces: ['backend/*'] });
        const server = vendureProject(path.join(workspace, 'backend', 'server'));

        expect(resolveConsoleProjectRoot(workspace)).toBe(server);
    });

    it('lists several project directories from a folder that holds them', () => {
        const workspace = temporaryDirectory();
        fs.writeJsonSync(path.join(workspace, 'package.json'), { private: true });
        vendureProject(path.join(workspace, 'server'));
        vendureProject(path.join(workspace, 'shop'));

        expect(() => resolveConsoleProjectRoot(workspace)).toThrow(
            'Found Vendure projects in:\n   server\n   shop\nRun the command in one of them',
        );
    });

    it('names the project option when the directory has no candidate', () => {
        const workspace = temporaryDirectory();
        fs.writeJsonSync(path.join(workspace, 'package.json'), { private: true });
        fs.ensureDirSync(path.join(workspace, 'docs'));

        expect(() => resolveConsoleProjectRoot(workspace)).toThrow(
            /^Could not find a Vendure project\. Run this command from a project that depends on @vendure\/core, or pass its path as project\.$/,
        );
    });

    it('uses an explicit project and rejects an ancestor manifest for another root', () => {
        const workspace = temporaryDirectory();
        fs.writeJsonSync(path.join(workspace, 'package.json'), { private: true });
        const selected = vendureProject(path.join(workspace, 'apps', 'server'));
        const ancestorManifest = getProjectLinkManifestPath(workspace);
        fs.ensureDirSync(path.dirname(ancestorManifest));
        fs.writeJsonSync(ancestorManifest, manifest);

        expect(() => resolveConsoleProjectRoot(workspace, selected)).toThrow(
            'A Project Link Manifest exists outside the selected Vendure project',
        );
    });

    it('does not inspect manifests above the Git workspace boundary', () => {
        const outer = temporaryDirectory();
        const workspace = path.join(outer, 'workspace');
        fs.ensureDirSync(path.join(workspace, '.git'));
        const selected = vendureProject(path.join(workspace, 'apps', 'server'));
        const outerManifest = getProjectLinkManifestPath(outer);
        fs.ensureDirSync(path.dirname(outerManifest));
        fs.writeJsonSync(outerManifest, manifest);

        expect(resolveConsoleProjectRoot(workspace, selected)).toBe(selected);
    });

    it('atomically writes a manifest and preserves the old file if rename fails', async () => {
        const root = vendureProject();
        const manifestPath = await writeProjectLinkManifestAtomic(root, manifest);
        expect(fs.readJsonSync(manifestPath)).toEqual(manifest);

        const replacement: ProjectLinkManifest = {
            ...manifest,
            link: { id: OTHER_LINK_ID, protocolVersion: 1 },
        };
        await expect(
            writeProjectLinkManifestAtomic(root, replacement, {
                mkdir: fsPromises.mkdir,
                open: fsPromises.open,
                rename: () => Promise.reject(new Error('simulated rename failure')),
                unlink: fsPromises.unlink,
            }),
        ).rejects.toThrow('simulated rename failure');

        expect(fs.readJsonSync(manifestPath)).toEqual(manifest);
        expect(fs.readdirSync(path.dirname(manifestPath)).filter(name => name.endsWith('.tmp'))).toEqual([]);
    });
});

function temporaryDirectory(): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-console-manifest-'));
    temporaryDirectories.push(directory);
    return fs.realpathSync(directory);
}

function vendureProject(directory = temporaryDirectory()): string {
    fs.ensureDirSync(directory);
    fs.writeJsonSync(path.join(directory, 'package.json'), {
        dependencies: { '@vendure/core': '3.7.2' },
    });
    return fs.realpathSync(directory);
}

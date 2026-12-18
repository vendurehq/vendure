import fs from 'fs-extra';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AmbiguousVendureProjectError } from '../utilities/monorepo-utils.js';

import {
    projectDirArgs,
    projectSelectionFlag,
    readProjectSelection,
    resolveSchemaProjectDirectory,
    selectsPluginProject,
} from './project-dir-flag.js';

describe('projectDirArgs', () => {
    it('passes the dir of a command that loads the plugins of its project', () => {
        expect(projectDirArgs(['console', 'link'], { dir: 'apps/server' })).toEqual(['--dir', 'apps/server']);
        expect(projectDirArgs(['console', 'status'], { dir: 'apps/server' })).toEqual([
            '--dir',
            'apps/server',
        ]);
        expect(projectDirArgs(['dev'], { dir: 'apps/server' })).toEqual(['--dir', 'apps/server']);
    });

    it('passes nothing without a dir, or for a command that loads the plugins of the working directory', () => {
        expect(projectDirArgs(['console', 'link'], {})).toEqual([]);
        expect(projectDirArgs(['console', 'link'], { dir: ' ' })).toEqual([]);
        expect(projectDirArgs(['doctor'], { dir: 'apps/server' })).toEqual([]);
        expect(selectsPluginProject(['migrate', 'generate'])).toBe(false);
    });
});

describe('schema project selection', () => {
    let root: string;
    const core = { dependencies: { '@vendure/core': '4.0.0' } };

    beforeEach(() => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'vendure-schema-project-')));
        fs.outputJsonSync(path.join(root, 'package.json'), { workspaces: ['apps/*'] });
        fs.outputJsonSync(path.join(root, 'apps/server/package.json'), core);
        fs.outputFileSync(path.join(root, 'apps/server/src/vendure-config.ts'), '');
    });
    afterEach(() => fs.removeSync(root));

    function addSecondProject() {
        fs.outputJsonSync(path.join(root, 'apps/other/package.json'), core);
        fs.outputFileSync(path.join(root, 'apps/other/src/vendure-config.ts'), '');
    }

    describe('projectSelectionFlag()', () => {
        it('names the option of each command that selects a project', () => {
            expect(projectSelectionFlag(['dev'])).toBe('--dir');
            expect(projectSelectionFlag(['console', 'link'])).toBe('--dir');
            expect(projectSelectionFlag(['schema'])).toBe('--project');
            expect(projectSelectionFlag(['migrate', 'run'])).toBeUndefined();
        });
    });

    describe('resolveSchemaProjectDirectory()', () => {
        it('uses the --project directory', () => {
            addSecondProject();
            expect(resolveSchemaProjectDirectory(root, { project: 'apps/other' })).toBe(
                path.join(root, 'apps/other'),
            );
        });

        it('rejects a --project that is not a Vendure project, naming the option', () => {
            expect(() => resolveSchemaProjectDirectory(root, { project: 'apps' })).toThrow(
                /Invalid --project directory/,
            );
        });

        it('uses the project that --config belongs to', () => {
            addSecondProject();
            expect(resolveSchemaProjectDirectory(root, { config: 'apps/other/src/vendure-config.ts' })).toBe(
                path.join(root, 'apps/other'),
            );
            expect(
                resolveSchemaProjectDirectory(root, {
                    config: path.join(root, 'apps/server/src/vendure-config.ts'),
                }),
            ).toBe(path.join(root, 'apps/server'));
        });

        it('prefers --project over --config', () => {
            addSecondProject();
            expect(
                resolveSchemaProjectDirectory(root, {
                    project: 'apps/server',
                    config: 'apps/other/src/vendure-config.ts',
                }),
            ).toBe(path.join(root, 'apps/server'));
        });

        it('selects no project for a --config that is not a file, so it is found in the project', () => {
            addSecondProject();
            expect(() => resolveSchemaProjectDirectory(root, { config: 'vendure-config.ts' })).toThrow(
                AmbiguousVendureProjectError,
            );
            expect(
                resolveSchemaProjectDirectory(path.join(root, 'apps/server'), {
                    config: 'vendure-config.ts',
                }),
            ).toBeUndefined();
        });

        it('selects no project in a directory that is a project', () => {
            expect(resolveSchemaProjectDirectory(path.join(root, 'apps/server'), {})).toBeUndefined();
        });

        it('selects the one project of a workspace', () => {
            expect(resolveSchemaProjectDirectory(root, {})).toBe(path.join(root, 'apps/server'));
        });

        it('names --project when a workspace has several projects and none is selected', () => {
            addSecondProject();
            expect(() => resolveSchemaProjectDirectory(root, {})).toThrow(
                /Multiple Vendure projects found .*apps\/other, apps\/server\. Use --project <dir> to select one/,
            );
        });

        it('does not pick one of several projects of a monorepo that declares no workspaces', () => {
            addSecondProject();
            fs.outputJsonSync(path.join(root, 'package.json'), {});

            expect(() => resolveSchemaProjectDirectory(root, {})).toThrow(AmbiguousVendureProjectError);
        });

        it('selects no project where there is none to find', () => {
            const empty = path.join(root, 'empty');
            fs.ensureDirSync(empty);
            fs.removeSync(path.join(root, 'apps'));
            expect(resolveSchemaProjectDirectory(empty, {})).toBeUndefined();
        });
    });

    describe('readProjectSelection()', () => {
        it('reads --dir for the commands that select the project of their plugins', () => {
            expect(readProjectSelection(['dev', '--dir', 'apps/server'], root)).toEqual({
                projectFlag: '--dir',
                project: 'apps/server',
            });
            expect(readProjectSelection(['console', 'link', '--dir=apps/server'], root)).toEqual({
                projectFlag: '--dir',
                project: 'apps/server',
            });
            expect(readProjectSelection(['dev'], root)).toEqual({ projectFlag: '--dir', project: undefined });
        });

        it('reads --project for schema, where --dir is the output directory', () => {
            expect(
                readProjectSelection(
                    ['schema', '--api', 'admin', '--dir', 'out', '--project', 'apps/server'],
                    root,
                ),
            ).toEqual({ projectFlag: '--project', project: 'apps/server' });
        });

        it('takes the project of --config for schema', () => {
            addSecondProject();
            expect(
                readProjectSelection(
                    ['schema', '-a', 'admin', '--config', 'apps/other/src/vendure-config.ts'],
                    root,
                ),
            ).toEqual({ projectFlag: '--project', project: path.join(root, 'apps/other') });
        });

        it('flags several projects with none selected for schema', () => {
            addSecondProject();
            expect(readProjectSelection(['schema', '--api', 'admin'], root)).toEqual({
                projectFlag: '--project',
                ambiguous: true,
            });
        });

        it('selects nothing for other commands', () => {
            expect(readProjectSelection(['migrate', 'run', '--dir', 'x'], root)).toBeUndefined();
            expect(readProjectSelection(['--version'], root)).toBeUndefined();
        });
    });
});

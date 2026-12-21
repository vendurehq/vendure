import fs from 'fs-extra';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { projectArgs, readProjectSelection, selectsPluginProject } from './project-flag.js';

describe('projectArgs', () => {
    it('passes the project of a command that loads the plugins of its project', () => {
        expect(projectArgs(['console', 'link'], { project: 'apps/server' })).toEqual([
            '--project',
            'apps/server',
        ]);
        expect(projectArgs(['dev'], { project: 'apps/server' })).toEqual(['--project', 'apps/server']);
        expect(projectArgs(['schema'], { project: 'apps/server' })).toEqual(['--project', 'apps/server']);
    });

    it('passes nothing without a project, or for a command that loads the plugins of the working directory', () => {
        expect(projectArgs(['console', 'link'], {})).toEqual([]);
        expect(projectArgs(['console', 'link'], { project: ' ' })).toEqual([]);
        expect(projectArgs(['add', 'plugin'], { project: 'apps/server' })).toEqual([]);
        expect(selectsPluginProject(['migrate', 'generate'])).toBe(true);
        expect(selectsPluginProject(['add', 'plugin'])).toBe(false);
    });
});

describe('readProjectSelection()', () => {
    let root: string;
    const core = { dependencies: { '@vendure/core': '4.0.0' } };

    beforeEach(() => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'vendure-project-flag-')));
        fs.outputJsonSync(path.join(root, 'package.json'), { workspaces: ['apps/*'] });
        fs.outputJsonSync(path.join(root, 'apps/server/package.json'), core);
        fs.outputFileSync(path.join(root, 'apps/server/src/vendure-config.ts'), '');
        fs.outputJsonSync(path.join(root, 'apps/other/package.json'), core);
        fs.outputFileSync(path.join(root, 'apps/other/src/vendure-config.ts'), '');
    });
    afterEach(() => fs.removeSync(root));

    it('reads --project for the commands that select the project of their plugins', () => {
        expect(readProjectSelection(['dev', '--project', 'apps/server'], root)).toEqual({
            project: 'apps/server',
        });
        expect(readProjectSelection(['console', 'link', '--project=apps/server'], root)).toEqual({
            project: 'apps/server',
        });
        expect(readProjectSelection(['dev'], root)).toEqual({ project: undefined });
        expect(
            readProjectSelection(
                ['schema', '--api', 'admin', '--out', 'out', '--project', 'apps/server'],
                root,
            ),
        ).toEqual({ project: 'apps/server' });
    });

    it('takes the project of --config for schema', () => {
        expect(
            readProjectSelection(
                ['schema', '-a', 'admin', '--config', 'apps/other/src/vendure-config.ts'],
                root,
            ),
        ).toEqual({ project: path.join(root, 'apps/other') });
    });

    it('selects no project for schema when several are found and none is selected', () => {
        expect(readProjectSelection(['schema', '--api', 'admin'], root)).toEqual({ project: undefined });
    });

    it('selects nothing for other commands', () => {
        expect(readProjectSelection(['migrate', 'run', '--project', 'x'], root)).toEqual({ project: 'x' });
        expect(readProjectSelection(['doctor', '--project', 'x'], root)).toBeUndefined();
        expect(readProjectSelection(['--version'], root)).toBeUndefined();
    });
});

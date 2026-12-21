import fs from 'fs-extra';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectArgs, readProjectSelection } from './project-flag.js';

describe('projectArgs', () => {
    it('passes the project of an input', () => {
        expect(projectArgs({ project: 'apps/server' })).toEqual(['--project', 'apps/server']);
    });

    it('passes nothing without a project', () => {
        expect(projectArgs({})).toEqual([]);
        expect(projectArgs({ project: ' ' })).toEqual([]);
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

    it('takes the project of --config when --project is not given', () => {
        expect(
            readProjectSelection(
                ['schema', '-a', 'admin', '--config', 'apps/other/src/vendure-config.ts'],
                root,
            ),
        ).toEqual({ project: path.join(root, 'apps/other') });
    });

    it('selects no project when none is named', () => {
        expect(readProjectSelection(['schema', '--api', 'admin'], root)).toEqual({ project: undefined });
        expect(readProjectSelection(['--version'], root)).toEqual({ project: undefined });
    });

    it('reads --project of any command, including mcp', () => {
        expect(readProjectSelection(['mcp', '--project', 'x'], root)).toEqual({ project: 'x' });
        expect(readProjectSelection(['migrate', 'run', '--project', 'x'], root)).toEqual({ project: 'x' });
    });

    it('leaves a --project with no value to the full parse, and prints nothing', () => {
        const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            expect(readProjectSelection(['schema', '--project'], root)).toEqual({});
            expect(write).not.toHaveBeenCalled();
        } finally {
            write.mockRestore();
        }
    });
});

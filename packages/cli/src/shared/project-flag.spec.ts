import type { ManifestCommand } from '@vendure/common/lib/command/manifest';
import fs from 'fs-extra';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadCoreManifest } from '../command-host/manifest.js';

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
    let coreCommands: ManifestCommand[];
    const select = (args: string[], cwd: string) => readProjectSelection(args, coreCommands, cwd);
    const core = { dependencies: { '@vendure/core': '4.0.0' } };

    beforeAll(async () => {
        coreCommands = (await loadCoreManifest()).commands;
    });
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
        expect(select(['dev', '--project', 'apps/server'], root)).toEqual({
            project: 'apps/server',
        });
        expect(select(['console', 'link', '--project=apps/server'], root)).toEqual({
            project: 'apps/server',
        });
        expect(select(['dev'], root)).toEqual({ project: undefined });
        expect(
            select(['schema', '--api', 'admin', '--out', 'out', '--project', 'apps/server'], root),
        ).toEqual({ project: 'apps/server' });
    });

    it('takes the project of --config when --project is not given', () => {
        expect(
            select(['schema', '-a', 'admin', '--config', 'apps/other/src/vendure-config.ts'], root),
        ).toEqual({ project: path.join(root, 'apps/other') });
    });

    it('selects no project when none is named', () => {
        expect(select(['schema', '--api', 'admin'], root)).toEqual({ project: undefined });
        expect(select(['--version'], root)).toEqual({ project: undefined });
    });

    it('reads --project of any command of the CLI that has it, including mcp', () => {
        expect(select(['mcp', '--project', 'x'], root)).toEqual({ project: 'x' });
        expect(select(['migrate', 'run', '--project', 'x'], root)).toEqual({ project: 'x' });
    });

    it('leaves a --project with no value to the full parse, and prints nothing', () => {
        const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            expect(select(['schema', '--project'], root)).toEqual({});
            expect(write).not.toHaveBeenCalled();
        } finally {
            write.mockRestore();
        }
    });

    it('reads an option given before the name of a subcommand', () => {
        expect(select(['migrate', '--project', 'x', 'run'], root)).toEqual({ project: 'x' });
        expect(select(['migrate', '--project', 'run', 'run'], root)).toEqual({ project: 'run' });
    });

    it('reads --project for help, and before the name of a command', () => {
        expect(select(['help', '--project', 'x'], root)).toEqual({ project: 'x' });
        expect(select(['--project', 'x', '--help'], root)).toEqual({ project: 'x' });
        expect(select(['--help', '--project', 'x'], root)).toEqual({ project: 'x' });
        expect(select(['--project', 'x', 'cloud', 'context', '--project', 'my-shop'], root)).toEqual({
            project: 'x',
        });
    });

    // OSS-2119
    it.each([
        ['a command of a plugin', ['cloud', 'context']],
        ['a command that a plugin adds to a group of the CLI', ['console', 'deploy']],
        ['a command that a plugin adds to mcp', ['mcp', 'deploy']],
        ['a command of the CLI that has neither option, whose extension can add them', ['explain']],
    ])('leaves --project and --config to %s', (_, command) => {
        const config = 'apps/other/src/vendure-config.ts';
        expect(select([...command, '--project', 'my-shop'], root)).toEqual({});
        expect(select([...command, '--project=my-shop', '--json'], root)).toEqual({});
        expect(select([...command, '--config', config], root)).toEqual({});
    });

    it('reads no option of a command when the core manifest did not load', () => {
        expect(readProjectSelection(['schema', '--project', 'x'], [], root)).toEqual({});
    });

    it('does not take the value of another option for --project', () => {
        expect(select(['schema', '--out', '--project', 'x'], root)).toEqual({});
    });
});

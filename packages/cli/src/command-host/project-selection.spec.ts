import type { ManifestCommand } from '@vendure/common/lib/command/manifest';
import fs from 'fs-extra';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadCoreManifest } from './manifest.js';
import { readProjectSelection } from './project-selection.js';

describe('readProjectSelection()', () => {
    let root: string;
    let coreCommands: ManifestCommand[];
    const select = (args: string[], cwd: string) => readProjectSelection(args, coreCommands, cwd);
    const core = { dependencies: { '@vendure/core': '4.0.0' } };

    beforeAll(async () => {
        coreCommands = (await loadCoreManifest()).commands;
    });
    beforeEach(() => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'vendure-project-selection-')));
        fs.outputJsonSync(path.join(root, 'package.json'), { workspaces: ['apps/*'] });
        fs.outputJsonSync(path.join(root, 'apps/server/package.json'), core);
        fs.outputFileSync(path.join(root, 'apps/server/src/vendure-config.ts'), '');
        fs.outputJsonSync(path.join(root, 'apps/other/package.json'), core);
        fs.outputFileSync(path.join(root, 'apps/other/src/vendure-config.ts'), '');
    });
    afterEach(() => fs.removeSync(root));

    it('reads --dir for the commands that select the project of their plugins', () => {
        expect(select(['dev', '--dir', 'apps/server'], root)).toEqual({
            project: 'apps/server',
        });
        expect(select(['console', 'link', '--dir=apps/server'], root)).toEqual({
            project: 'apps/server',
        });
        expect(select(['dev'], root)).toEqual({ project: undefined });
        expect(select(['schema', '--api', 'admin', '--out', 'out', '--dir', 'apps/server'], root)).toEqual({
            project: 'apps/server',
        });
    });

    it('takes the project of --config when --dir is not given', () => {
        expect(
            select(['schema', '-a', 'admin', '--config', 'apps/other/src/vendure-config.ts'], root),
        ).toEqual({ project: path.join(root, 'apps/other') });
    });

    it('selects no project when none is named', () => {
        expect(select(['schema', '--api', 'admin'], root)).toEqual({ project: undefined });
        expect(select(['--version'], root)).toEqual({ project: undefined });
    });

    it('reads --dir of any command of the CLI that has it, including mcp', () => {
        expect(select(['mcp', '--dir', 'x'], root)).toEqual({ project: 'x' });
        expect(select(['migrate', 'run', '--dir', 'x'], root)).toEqual({ project: 'x' });
    });

    it('leaves a --dir with no value to the full parse, and prints nothing', () => {
        const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            expect(select(['schema', '--dir'], root)).toEqual({});
            expect(write).not.toHaveBeenCalled();
        } finally {
            write.mockRestore();
        }
    });

    it('reads an option given before the name of a subcommand', () => {
        expect(select(['migrate', '--dir', 'x', 'run'], root)).toEqual({ project: 'x' });
        expect(select(['migrate', '--dir', 'run', 'run'], root)).toEqual({ project: 'run' });
    });

    it('reads --dir for help, and before the name of a command', () => {
        expect(select(['help', '--dir', 'x'], root)).toEqual({ project: 'x' });
        expect(select(['--dir', 'x', '--help'], root)).toEqual({ project: 'x' });
        expect(select(['--help', '--dir', 'x'], root)).toEqual({ project: 'x' });
        expect(select(['--dir', 'x', 'cloud', 'context', '--dir', 'my-shop'], root)).toEqual({
            project: 'x',
        });
    });

    // OSS-2119
    it.each([
        ['a command of a plugin', ['cloud', 'context']],
        ['a command that a plugin adds to a group of the CLI', ['console', 'deploy']],
        ['a command that a plugin adds to mcp', ['mcp', 'deploy']],
        ['a command of the CLI that has neither option, whose extension can add them', ['explain']],
    ])('leaves --dir, --config and --project to %s', (_, command) => {
        const config = 'apps/other/src/vendure-config.ts';
        expect(select([...command, '--dir', 'my-shop'], root)).toEqual({});
        expect(select([...command, '--dir=my-shop', '--json'], root)).toEqual({});
        expect(select([...command, '--config', config], root)).toEqual({});
        expect(select([...command, '--project', 'my-shop'], root)).toEqual({});
    });

    it('reads no option of a command when the core manifest did not load', () => {
        expect(readProjectSelection(['schema', '--dir', 'x'], [], root)).toEqual({});
    });

    it('selects no project when Commander refuses the commands of the core manifest', () => {
        const [command] = coreCommands;
        const clash: ManifestCommand = {
            ...command,
            input: { type: 'object', properties: { json: { type: 'string' } } },
        };
        expect(readProjectSelection(['dev', '--dir', 'apps/server'], [clash], root)).toEqual({});
    });

    it('does not take the value of another option for --dir', () => {
        expect(select(['schema', '--out', '--dir', 'x'], root)).toEqual({});
    });

    it('reads --dir next to the hidden --console-project of console link', () => {
        const dir = path.join(root, 'apps/server');
        for (const args of [
            ['--console-project', 'storefront', '--dir', dir],
            ['--dir', dir, '--console-project', 'storefront'],
        ]) {
            expect(select(['console', 'link', ...args], root)).toEqual({ project: dir });
        }
    });

    it('never reads --project, which names a Cloud or Console project', () => {
        expect(select(['dev', '--project', 'apps/server'], root)).toEqual({});
        expect(select(['console', 'link', '--project', 'storefront', '--dir', 'x'], root)).toEqual({
            project: 'x',
        });
    });
});

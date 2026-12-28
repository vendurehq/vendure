import type { CommandAsk, CommandContext } from '@vendure/common/lib/command';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runCoreCommand } from '../../command-host/run-core-command.js';

import { addDefinition } from './add.command.js';
import { run } from './add.run.js';

vi.mock('../../command-host/run-core-command.js', () => ({
    runCoreCommand: vi.fn(() => Promise.resolve({ exitCode: 0, envelope: { status: 'ok' } })),
}));

const select = vi.fn<CommandAsk['select']>();

function context(withPerson = true): CommandContext {
    return {
        cwd: process.cwd(),
        signal: new AbortController().signal,
        mcp: false,
        ask: withPerson ? { select, confirm: vi.fn(), text: vi.fn() } : undefined,
    } as unknown as CommandContext;
}

function created(plugin: string) {
    return { exitCode: 0, envelope: { status: 'ok', output: { plugin } } } as any;
}

describe('vendure add', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        select.mockReset();
    });

    it('offers the add commands, the plugin first', async () => {
        select.mockResolvedValueOnce('add codegen');

        await run({}, context());

        expect(select.mock.calls[0][1].map(choice => choice.value)).toEqual([
            'add plugin',
            'add entity',
            'add service',
            'add api-extension',
            'add job-queue',
            'add dashboard',
            'add codegen',
        ]);
    });

    it('passes the config to a new plugin', async () => {
        select.mockResolvedValueOnce('add plugin').mockResolvedValueOnce('done');
        vi.mocked(runCoreCommand).mockResolvedValueOnce(created('ReviewsPlugin'));

        await expect(run({ config: './c.ts' }, context())).resolves.toEqual({ command: ['add', 'plugin'] });

        expect(runCoreCommand).toHaveBeenCalledWith(
            ['add', 'plugin'],
            { config: './c.ts' },
            expect.anything(),
        );
    });

    it('runs the chosen command through the host, which asks for the rest', async () => {
        select.mockResolvedValueOnce('add job-queue');

        await run({}, context());

        expect(runCoreCommand).toHaveBeenCalledWith(['add', 'job-queue'], {}, expect.anything());
    });

    it('adds features to a new plugin until the person is done', async () => {
        select
            .mockResolvedValueOnce('add plugin')
            .mockResolvedValueOnce('add entity')
            .mockResolvedValueOnce('add dashboard')
            .mockResolvedValueOnce('done');
        vi.mocked(runCoreCommand).mockResolvedValueOnce(created('ReviewsPlugin'));

        await run({}, context());

        expect(vi.mocked(runCoreCommand).mock.calls.map(call => call[0].join(' '))).toEqual([
            'add plugin',
            'add entity',
            'add dashboard',
        ]);
        expect(runCoreCommand).toHaveBeenLastCalledWith(
            ['add', 'dashboard'],
            { plugin: 'ReviewsPlugin' },
            expect.anything(),
        );
    });

    it('stops adding features when the person cancels', async () => {
        select.mockResolvedValueOnce('add plugin').mockResolvedValueOnce(undefined);
        vi.mocked(runCoreCommand).mockResolvedValueOnce(created('ReviewsPlugin'));

        await run({}, context());

        expect(runCoreCommand).toHaveBeenCalledTimes(1);
    });

    it('chooses nothing when the person cancels the menu', async () => {
        select.mockResolvedValueOnce(undefined);

        await expect(run({}, context())).resolves.toEqual({ command: null });

        expect(runCoreCommand).not.toHaveBeenCalled();
    });

    // The host has already said that the command was cancelled.
    it('ends as it should when the person cancels a prompt of the chosen command', async () => {
        select.mockResolvedValueOnce('add entity');
        vi.mocked(runCoreCommand).mockResolvedValueOnce({
            exitCode: 130,
            envelope: { status: 'error', error: { code: 'cli.cancelled' } },
        } as any);

        await expect(run({}, context())).resolves.toEqual({ command: ['add', 'entity'] });
    });

    it('fails, and offers no features, when the plugin could not be created', async () => {
        select.mockResolvedValueOnce('add plugin');
        vi.mocked(runCoreCommand).mockResolvedValueOnce({
            exitCode: 1,
            envelope: { status: 'error' },
        } as any);

        await expect(run({}, context())).resolves.toMatchObject({ vendureResult: 'failed' });

        expect(select).toHaveBeenCalledTimes(1);
    });

    it('names the add commands when no person can choose', async () => {
        const result = await run({}, context(false));

        expect(result).toMatchObject({ vendureResult: 'error', code: 'add.no-command' });
        expect(runCoreCommand).not.toHaveBeenCalled();
    });

    it('is not an MCP tool, because only a person can use the menu', () => {
        expect(addDefinition.expose).toEqual({ mcp: false });
    });
});

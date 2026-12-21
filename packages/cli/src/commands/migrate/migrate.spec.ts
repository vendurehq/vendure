import type { CommandAsk, CommandContext } from '@vendure/common/lib/command';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runCoreCommand } from '../../command-host/run-core-command.js';

import { migrateDefinition } from './migrate.command.js';
import { run } from './migrate.run.js';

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

describe('vendure migrate', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        select.mockReset();
    });

    it('runs the chosen command through the host, with the config file', async () => {
        select.mockResolvedValueOnce('migrate run');

        await expect(run({ config: './c.ts' }, context())).resolves.toEqual({ command: ['migrate', 'run'] });

        expect(runCoreCommand).toHaveBeenCalledWith(
            ['migrate', 'run'],
            { config: './c.ts' },
            expect.anything(),
        );
    });

    it('checks the upgrade of a v3 database with migrate upgrade status', async () => {
        select.mockResolvedValueOnce('migrate upgrade status');

        await run({}, context());

        expect(runCoreCommand).toHaveBeenCalledWith(['migrate', 'upgrade', 'status'], {}, expect.anything());
    });

    it('fails when the chosen command fails', async () => {
        select.mockResolvedValueOnce('migrate generate');
        vi.mocked(runCoreCommand).mockResolvedValueOnce({
            exitCode: 1,
            envelope: { status: 'error' },
        } as any);

        await expect(run({}, context())).resolves.toMatchObject({ vendureResult: 'failed' });
    });

    it('chooses nothing when the person cancels the menu', async () => {
        select.mockResolvedValueOnce(undefined);

        await expect(run({}, context())).resolves.toEqual({ command: null });
        expect(runCoreCommand).not.toHaveBeenCalled();
    });

    it('names the migration commands when no person can choose', async () => {
        const result = await run({}, context(false));

        expect(result).toMatchObject({ vendureResult: 'error', code: 'migrate.no-command' });
    });

    it('is not an MCP tool, because only a person can use the menu', () => {
        expect(migrateDefinition.expose).toEqual({ mcp: false });
    });
});

import { log, select, text } from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { schemaCommandDef } from './command.js';
import { generateSchema } from './generate-schema/generate-schema.js';
import { schemaCommand } from './schema.js';

vi.mock('@clack/prompts', () => ({
    cancel: vi.fn(),
    intro: vi.fn(),
    isCancel: vi.fn(() => false),
    log: {
        error: vi.fn(),
    },
    outro: vi.fn(),
    select: vi.fn(),
    text: vi.fn(),
}));

vi.mock('../../utilities/utils.js', () => ({
    abortIfNonInteractive: vi.fn(() => false),
    withInteractiveTimeout: vi.fn((fn: () => Promise<any>) => fn()),
}));

vi.mock('./generate-schema/generate-schema.js', () => ({
    generateSchema: vi.fn(),
}));

describe('schemaCommand()', () => {
    let consoleLogSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.clearAllMocks();
        delete process.env.VENDURE_RUNNING_IN_CLI;
        consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.mocked(generateSchema).mockResolvedValue(undefined);
    });

    afterEach(() => {
        delete process.env.VENDURE_RUNNING_IN_CLI;
        consoleLogSpy.mockRestore();
    });

    it('cleans up the CLI env var after a non-interactive schema generation', async () => {
        await schemaCommand({ api: 'admin' });

        expect(generateSchema).toHaveBeenCalledWith({ api: 'admin' });
        expect(process.env.VENDURE_RUNNING_IN_CLI).toBeUndefined();
    });

    it('declares --project, which --dir cannot be because it names the output directory', () => {
        const longs = schemaCommandDef.options?.map(option => option.long);

        expect(longs).toContain('--project <dir>');
        expect(longs).toContain('--dir <dir>');
    });

    it('passes the project and the config to the generator', async () => {
        await expect(
            schemaCommandDef.action({
                api: 'shop',
                dir: 'out',
                project: 'apps/server',
                config: 'apps/server/src/vendure-config.ts',
            }),
        ).resolves.toBe(0);

        expect(generateSchema).toHaveBeenCalledWith({
            api: 'shop',
            dir: 'out',
            outputDir: 'out',
            project: 'apps/server',
            config: 'apps/server/src/vendure-config.ts',
        });
    });

    it('passes the project to the generator in interactive mode', async () => {
        vi.mocked(select).mockResolvedValueOnce('admin').mockResolvedValueOnce('sdl');
        vi.mocked(text).mockResolvedValueOnce('/tmp').mockResolvedValueOnce('schema.graphql');

        await schemaCommand({ project: 'apps/server' } as any);

        expect(generateSchema).toHaveBeenCalledWith(
            expect.objectContaining({ api: 'admin', project: 'apps/server' }),
        );
    });

    it('cleans up the CLI env var when schema generation throws', async () => {
        vi.mocked(generateSchema).mockRejectedValueOnce(new Error('schema failed'));

        await expect(schemaCommandDef.action({ api: 'admin' })).resolves.toBe(1);

        expect(log.error).toHaveBeenCalledWith('schema failed');
        expect(process.env.VENDURE_RUNNING_IN_CLI).toBeUndefined();
    });

    it('sets a non-zero exit code when interactive schema generation throws', async () => {
        vi.mocked(select).mockResolvedValueOnce('admin').mockResolvedValueOnce('sdl');
        vi.mocked(text).mockResolvedValueOnce('/tmp').mockResolvedValueOnce('schema.graphql');
        vi.mocked(generateSchema).mockRejectedValueOnce(new Error('interactive schema failed'));

        await expect(schemaCommandDef.action(undefined)).resolves.toBe(1);

        expect(log.error).toHaveBeenCalledWith('interactive schema failed');
        expect(process.env.VENDURE_RUNNING_IN_CLI).toBeUndefined();
    });
});

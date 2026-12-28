import { afterEach, describe, expect, it, vi } from 'vitest';

const seen: Array<string | undefined> = [];

vi.mock('../../../shared/project-core.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../shared/project-core.js')>()),
    requireProjectCore: () => ({
        setConfig: () => {
            seen.push(process.env.VENDURE_RUNNING_IN_CLI);
            return Promise.reject(new Error('stop'));
        },
    }),
    requireFromProjectCore: () => ({}),
}));

import { writeSchema } from './generate-schema.js';

describe('writeSchema()', () => {
    afterEach(() => {
        seen.length = 0;
    });

    it('runs core in CLI mode, and restores the environment afterwards', async () => {
        const before = process.env.VENDURE_RUNNING_IN_CLI;
        await expect(
            writeSchema({} as never, { api: 'admin', format: 'sdl', outputDir: '/tmp' }),
        ).rejects.toThrow('stop');
        expect(seen).toEqual(['true']);
        expect(process.env.VENDURE_RUNNING_IN_CLI).toBe(before);
    });
});

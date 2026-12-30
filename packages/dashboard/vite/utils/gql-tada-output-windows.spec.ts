import { getURLConfig, loadRef } from '@gql.tada/internal';
import { win32 } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { writeGqlTadaIntrospectionFile } from './gql-tada-output.js';

// Gives the code under test the path functions of Windows, so that this spec also runs on Linux.
vi.mock('node:path', async importOriginal => {
    const original = await importOriginal<typeof import('node:path')>();
    return { ...original, ...original.win32, default: original.win32 };
});
vi.mock('@gql.tada/internal', async importOriginal => ({
    ...(await importOriginal<typeof import('@gql.tada/internal')>()),
    loadRef: vi.fn(),
}));

describe('writeGqlTadaIntrospectionFile() with Windows paths', () => {
    // gql.tada fetches a schema that parses as a URL, and `new URL()` accepts `D:\...` with the
    // scheme `d:`. The Vite dev server then stopped with "[Network] fetch failed".
    it.each([
        'D:\\a\\_temp\\test-app\\schema.graphql',
        'C:\\Users\\Jane Doe\\test app\\schema.graphql',
        '\\\\server\\share\\test-app\\schema.graphql',
    ])('gives gql.tada a file and not a URL for %s', async schemaPath => {
        // The test needs only the arguments, so the load stops here and no file is written.
        const load = vi.fn().mockRejectedValue(new Error('stop after load'));
        vi.mocked(loadRef).mockReturnValue({ load } as any);

        await expect(
            writeGqlTadaIntrospectionFile({ schemaPath, outputPath: 'graphql-env.d.ts' }),
        ).rejects.toThrow('stop after load');

        const { schema } = vi.mocked(loadRef).mock.lastCall![0] as { schema: string };
        const { rootPath } = load.mock.lastCall![0];
        expect(getURLConfig(schema)).toBeNull();
        expect(win32.resolve(rootPath, schema)).toBe(schemaPath);
    });
});

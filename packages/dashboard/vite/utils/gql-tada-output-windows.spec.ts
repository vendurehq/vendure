import { getURLConfig, loadRef } from '@gql.tada/internal';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { posix, win32 } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
    let tempDir: string;

    beforeEach(async () => {
        tempDir = await mkdtemp(posix.join(tmpdir(), 'vendure-gql-tada-windows-'));
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    // gql.tada fetches a schema that parses as a URL, and `new URL()` accepts `D:\...` with the
    // scheme `d:`. The Vite dev server then stopped with "[Network] fetch failed".
    it.each([
        'D:\\a\\_temp\\test-app\\schema.graphql',
        'C:\\Users\\Jane Doe\\test app\\schema.graphql',
        '\\\\server\\share\\test-app\\schema.graphql',
    ])('gives gql.tada a file and not a URL for %s', { timeout: 30_000 }, async schemaPath => {
        const realSchemaPath = posix.join(tempDir, 'schema.graphql');
        await writeFile(realSchemaPath, 'type Query { ok: Boolean }');
        const actual = await vi.importActual<typeof import('@gql.tada/internal')>('@gql.tada/internal');
        const load = vi.fn(() => actual.loadRef({ schema: 'schema.graphql' }).load({ rootPath: tempDir }));
        vi.mocked(loadRef).mockReturnValue({ load } as any);
        const outputPath = posix.join(tempDir, 'graphql-env.d.ts');

        await writeGqlTadaIntrospectionFile({ schemaPath, outputPath });

        const { schema } = vi.mocked(loadRef).mock.lastCall![0] as { schema: string };
        const { rootPath } = (load.mock.lastCall as any)[0];
        expect(getURLConfig(schema)).toBeNull();
        expect(win32.resolve(rootPath, schema)).toBe(schemaPath);
        expect(await readFile(outputPath, 'utf-8')).toContain("query: 'Query';");
    });
});

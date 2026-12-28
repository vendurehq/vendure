import { JSON_SCHEMA_TARGET } from '@vendure/common/lib/command';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../command-host/__tests__/command-harness.js';

import { schemaDefinition } from './schema.command.js';

async function inputFields(): Promise<Record<string, any>> {
    const { input } = await schemaDefinition.schemas();
    return input['~standard'].jsonSchema.input({ target: JSON_SCHEMA_TARGET }).properties as Record<
        string,
        any
    >;
}

describe('vendure schema', () => {
    it('declares --project for the project and --out for the output directory', async () => {
        const fields = await inputFields();

        expect(fields.project.description).toContain('directory of the Vendure project');
        expect(fields.out.description).toContain('directory to write the schema file to');
        expect(fields.dir).toBeUndefined();
    });

    // `--format json` is the host's alias of `--json`, so the schema's own format has another name.
    it('names the schema format --schema-format, so that --format json means --json', async () => {
        const fields = await inputFields();

        expect(fields.format).toBeUndefined();
        expect(fields.schemaFormat.enum).toEqual(['sdl', 'json']);
    });

    it('needs the API, and names its choices', async () => {
        const result = await runCommandInHarness(schemaDefinition, {});

        expect(result.envelope.status).toBe('incomplete');
        expect(result.envelope.needs).toEqual([expect.objectContaining({ kind: 'input', field: 'api' })]);
    });

    it('says that it needs a project when none is found', async () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'vendure-schema-no-project-'));
        vi.spyOn(process, 'cwd').mockReturnValue(dir);
        try {
            const result = await runCommandInHarness(
                schemaDefinition,
                { api: 'admin' },
                { projectRoot: undefined },
            );

            expect(result.envelope.error).toMatchObject({ code: 'project.required' });
        } finally {
            vi.restoreAllMocks();
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

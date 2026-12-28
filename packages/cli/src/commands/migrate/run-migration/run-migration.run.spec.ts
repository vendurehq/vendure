import type { CommandContext } from '@vendure/common/lib/command';
import type { MigrationDiagnostic } from '@vendure/core';
import { describe, expect, it, vi } from 'vitest';

import { requireProjectCore } from '../../../shared/project-core.js';
import { openMigrationProject } from '../migration-project.js';

import { run } from './run-migration.run.js';

vi.mock('../migration-project.js', () => ({
    openMigrationProject: vi.fn(() =>
        Promise.resolve({ config: {}, resolvedBy: '@acme/cloud', projectDir: '/project' }),
    ),
}));
vi.mock('../../../shared/project-core.js', () => ({
    requireProjectCore: vi.fn(),
    withCoreRunningInCli: (fn: () => Promise<unknown>) => fn(),
}));

const ctx = {
    cwd: '/project',
    signal: new AbortController().signal,
    progress: () => undefined,
} as unknown as CommandContext;

function coreReporting(diagnostics: MigrationDiagnostic[]) {
    vi.mocked(requireProjectCore).mockReturnValue({
        runMigrations: (_config: unknown, options?: { onDiagnostic?: (d: MigrationDiagnostic) => void }) => {
            diagnostics.forEach(d => options?.onDiagnostic?.(d));
            return Promise.resolve([]);
        },
    } as any);
}

describe('migrate run', () => {
    // #5001 — no migration file loaded must not read as "up to date"
    it('fails when the migration patterns match no file, and keeps the other diagnostics', async () => {
        coreReporting([
            {
                code: 'no-migrations-matched',
                lines: ['No migration files matched', ' - dist/migrations/*.js'],
            },
            {
                code: 'schema-out-of-sync',
                lines: ['Your database schema does not match', ' - DROP TABLE `x`'],
            },
        ]);

        const result: any = await run({}, ctx);

        expect(openMigrationProject).toHaveBeenCalled();
        expect(result.code).toBe('migrate.no-migrations-matched');
        expect(result.details.detail).toContain('dist/migrations/*.js');
        expect(result.details.detail).toContain('DROP TABLE `x`');
    });

    it('reports schema drift without failing', async () => {
        coreReporting([{ code: 'schema-out-of-sync', lines: ['Your database schema does not match'] }]);

        expect(await run({}, ctx)).toEqual({
            migrationsRan: [],
            diagnostics: [{ code: 'schema-out-of-sync', lines: ['Your database schema does not match'] }],
        });
    });
});

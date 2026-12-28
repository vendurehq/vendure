import { CommandContext, fail, isErrorResult } from '@vendure/common/lib/command';
import type { MigrationDiagnostic } from '@vendure/core';

import { describeError } from '../../../shared/describe-error.js';
import { requireProjectCore, withCoreRunningInCli } from '../../../shared/project-core.js';
import { openMigrationProject } from '../migration-project.js';

import { noMigrationsMatched, runFailed } from './run-migration.errors.js';

/**
 * Runs the pending migrations, and reports what the database still lacks afterwards. It fails when
 * the `migrations` patterns match no file but the database has applied migrations.
 */
export async function run(input: { config?: string }, ctx: CommandContext) {
    const project = await openMigrationProject(input.config, ctx);
    if (isErrorResult(project)) {
        return project;
    }
    const { config } = project;
    ctx.progress('Running migrations');
    const diagnostics: MigrationDiagnostic[] = [];
    let migrationsRan: string[];
    try {
        migrationsRan = await withCoreRunningInCli(() =>
            requireProjectCore(ctx.cwd).runMigrations(config, {
                onDiagnostic: diagnostic => diagnostics.push(diagnostic),
            }),
        );
    } catch (e) {
        return fail(runFailed, { message: describeError(e) });
    }
    // Pending migrations would be invisible, so "nothing ran" must not read as "up to date". The
    // message keeps the other diagnostics, such as schema drift, found in the same run.
    const unmatched = diagnostics.find(d => d.code === 'no-migrations-matched');
    if (unmatched) {
        const others = diagnostics.filter(d => d !== unmatched);
        return fail(noMigrationsMatched, {
            detail: [unmatched, ...others].map(d => d.lines.join('\n')).join('\n\n'),
        });
    }
    return {
        migrationsRan,
        diagnostics: diagnostics.map(({ code, lines }) => ({ code, lines })),
    };
}

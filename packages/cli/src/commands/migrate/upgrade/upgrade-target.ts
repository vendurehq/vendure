import { CommandContext, ErrorResult, fail, isErrorResult } from '@vendure/common/lib/command';
import type { DataSourceOptions } from 'typeorm';

import { requireFromProject, requireFromProjectCore } from '../../../shared/project-core.js';
import { openMigrationProject } from '../migration-project.js';

import { InvalidDecisionsFileError, LoadedUpgradeDecisions, readUpgradeDecisions } from './decisions-file.js';
import { PreflightInput } from './preflight.js';
import {
    connectionOptionsFromUrl,
    DatabaseIdentity,
    databaseIdentity,
    openUpgradeConnection,
    UpgradeConnection,
} from './upgrade-database.js';
import type { UpgradeInput } from './upgrade-input.js';
import { databaseUnreadable, dbUrlInvalid, decisionsInvalid } from './upgrade.errors.js';

/** The database of an upgrade command, open and read-only, with what the preflight needs. */
export interface UpgradeTarget {
    connection: UpgradeConnection;
    database: DatabaseIdentity;
    decisions: LoadedUpgradeDecisions;
    /** The config checks of the preflight. Absent with `--db-url`, which skips the config. */
    config?: PreflightInput['config'];
    coreVersion: string | undefined;
}

/**
 * Opens the database of an upgrade command read-only: the one of `--db-url`, or the one of the
 * project's Vendure config. It uses the project's TypeORM and database driver, which the project's
 * `@vendure/core` brings, so it works on a v3 project whose packages are still 3.x. It also reads
 * the decisions file. The caller closes the connection.
 */
export async function openUpgradeTarget(
    input: UpgradeInput,
    ctx: Pick<CommandContext, 'cwd' | 'signal'>,
): Promise<UpgradeTarget | ErrorResult> {
    let decisions: LoadedUpgradeDecisions;
    try {
        decisions = readUpgradeDecisions(ctx.cwd, input.decisions);
    } catch (e) {
        if (e instanceof InvalidDecisionsFileError) {
            return fail(decisionsInvalid, { file: e.file, problems: e.problems });
        }
        throw e;
    }
    let options: DataSourceOptions;
    let synchronize: boolean | undefined;
    if (input.dbUrl) {
        try {
            options = connectionOptionsFromUrl(input.dbUrl);
        } catch (e) {
            return fail(dbUrlInvalid, { message: e instanceof Error ? e.message : String(e) });
        }
    } else {
        const project = await openMigrationProject(input.config, ctx);
        if (isErrorResult(project)) {
            return project;
        }
        options = project.config.dbConnectionOptions;
        synchronize = options.synchronize === true;
    }
    let connection: UpgradeConnection;
    try {
        const typeorm = requireFromProjectCore<typeof import('typeorm')>('typeorm', ctx.cwd);
        connection = await openUpgradeConnection(typeorm, options, !input.dbUrl);
    } catch (e) {
        return fail(databaseUnreadable, { message: e instanceof Error ? e.message : String(e) });
    }
    return {
        connection,
        database: databaseIdentity(options),
        decisions,
        ...(synchronize === undefined
            ? {}
            : {
                  config: {
                      synchronize,
                      hasMigrationPatterns: hasMigrationPatterns(options.migrations),
                      migrations: connection.migrations,
                  },
              }),
        coreVersion: projectCoreVersion(ctx.cwd),
    };
}

function hasMigrationPatterns(migrations: DataSourceOptions['migrations']): boolean {
    const entries = Array.isArray(migrations) ? migrations : Object.values(migrations ?? {});
    return entries.length > 0;
}

/** The version of the project's `@vendure/core`, or `undefined` when it cannot be read. */
export function projectCoreVersion(cwd: string): string | undefined {
    try {
        return requireFromProject<{ version?: string }>('@vendure/core/package.json', cwd).version;
    } catch {
        return undefined;
    }
}

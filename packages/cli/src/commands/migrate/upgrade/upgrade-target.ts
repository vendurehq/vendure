import { CommandContext, ErrorResult, fail, isErrorResult } from '@vendure/common/lib/command';
import {
    findUpgradeDeclarations,
    InvalidUpgradeDecisionsError,
    UpgradeStep,
    UpgradeStepDeclarationError,
} from '@vendure/common/lib/upgrade-steps';
import type { VendureConfig } from '@vendure/core';
import type { DataSourceOptions } from 'typeorm';

import { describeError } from '../../../shared/describe-error.js';
import { requireFromProject } from '../../../shared/project-core.js';
import { INSIDE_VENDURE_PROJECT, projectRootDir, resolveProjectRoot } from '../../../shared/project-root.js';
import { defaultMigrationDir, openMigrationProject } from '../migration-project.js';

import { LoadedUpgradeDecisions, loadUpgradeDecisions } from './decisions-file.js';
import { PreflightInput } from './preflight.js';
import {
    connectionOptionsFromUrl,
    DatabaseIdentity,
    databaseIdentity,
    openUpgradeConnection,
    UpgradeConnection,
} from './upgrade-database.js';
import type { UpgradeInput } from './upgrade-input.js';
import { databaseUnreadable, dbUrlInvalid, decisionsInvalid, upgradeStepsInvalid } from './upgrade.errors.js';

/** What the upgrade commands keep of the project they loaded. */
export interface UpgradeProject {
    config: VendureConfig;
    /** Where a new migration goes without `--out`, see {@link defaultMigrationDir}. */
    migrationDir: string;
}

/** The database of an upgrade command, open and read-only, with what the preflight needs. */
export interface UpgradeTarget {
    connection: UpgradeConnection;
    database: DatabaseIdentity;
    decisions: LoadedUpgradeDecisions;
    /** The config checks of the preflight. Absent with `--db-url`, which skips the config. */
    config?: PreflightInput['config'];
    /**
     * The project's Vendure config, with the connection of the target, for the phases that call
     * the project's v4 core. Absent when the config was not loaded.
     */
    project?: UpgradeProject & { connectionOptions: DataSourceOptions };
    coreVersion: string | undefined;
    /**
     * The upgrade steps that the dependencies of the project declare in `vendure.upgrade` of their
     * package.json, in the order they run within a phase.
     */
    upgradeSteps: UpgradeStep[];
}

/** Whether the project's plugins declare upgrade steps that run before the schema of the upgrade. */
export function hasBeforeSchemaSteps(target: Pick<UpgradeTarget, 'upgradeSteps'>): boolean {
    return target.upgradeSteps.some(step => step.phase === 'before-schema');
}

/** The options of {@link openUpgradeTarget}. */
export interface OpenUpgradeTargetOptions {
    /** Load the config with `--db-url` too, and keep its `entityPrefix`, migrations and schema. */
    configWithDbUrl?: boolean;
    /**
     * Checks the connection that is about to open, and returns an error to stop before any
     * connection opens. It gets the connection of the config, the one of the target, and the
     * loaded config.
     */
    beforeConnect?: (resolved: {
        configured: DataSourceOptions | undefined;
        options: DataSourceOptions;
        project: UpgradeProject | undefined;
    }) => ErrorResult | undefined;
}

/**
 * Opens the database of an upgrade command read-only: the one of `--db-url`, or the one of the
 * project's Vendure config. It uses the project's TypeORM and database driver, which the project's
 * `@vendure/core` brings, so it works on a v3 project whose packages are still 3.x. It also reads
 * the decisions file. The caller closes the connection.
 *
 * With `--db-url`, the config is not loaded, unless `configWithDbUrl` is set: the database of the
 * URL is then read with the `entityPrefix` of the config, and its Postgres `schema` when the URL
 * names none, and the checks of the config run too.
 */
export async function openUpgradeTarget(
    input: UpgradeInput,
    ctx: Pick<CommandContext, 'cwd' | 'signal'>,
    { configWithDbUrl = false, beforeConnect }: OpenUpgradeTargetOptions = {},
): Promise<UpgradeTarget | ErrorResult> {
    let decisions: LoadedUpgradeDecisions;
    try {
        decisions = loadUpgradeDecisions(ctx.cwd, input.decisions);
    } catch (e) {
        if (e instanceof InvalidUpgradeDecisionsError) {
            return fail(decisionsInvalid, { file: e.source, problems: e.problems });
        }
        throw e;
    }
    let upgradeSteps: UpgradeStep[];
    try {
        const declared = findUpgradeDeclarations(
            projectRootDir(resolveProjectRoot(ctx.cwd, INSIDE_VENDURE_PROJECT)) ?? ctx.cwd,
        );
        upgradeSteps = declared.steps;
        decisions = { ...decisions, packageEntities: declared.entities };
    } catch (e) {
        if (e instanceof UpgradeStepDeclarationError) {
            return fail(upgradeStepsInvalid, {
                packageName: e.packageName,
                problems: e.problems,
                file: e.file,
            });
        }
        throw e;
    }
    const resolved = await resolveConnectionOptions(input, ctx, configWithDbUrl);
    if (isErrorResult(resolved)) {
        return resolved;
    }
    const { configured, fromUrl, project } = resolved;
    const options = targetConnectionOptions(configured, fromUrl);
    const refused = beforeConnect?.({ configured, options, project });
    if (refused) {
        return refused;
    }
    let connection: UpgradeConnection;
    try {
        connection = await openUpgradeConnection(options, ctx.cwd, configured !== undefined);
    } catch (e) {
        return fail(databaseUnreadable, { message: describeError(e) });
    }
    return {
        connection,
        database: databaseIdentity(options),
        decisions,
        ...(configured === undefined
            ? {}
            : {
                  config: {
                      synchronize: configured.synchronize === true,
                      hasMigrationPatterns: hasMigrationPatterns(configured.migrations),
                      migrations: connection.migrations,
                  },
              }),
        ...(project ? { project: { ...project, connectionOptions: options } } : {}),
        coreVersion: projectCoreVersion(ctx.cwd),
        upgradeSteps,
    };
}

/** The projects that the running commands loaded, by the context of the command and `--config`. */
const loadedProjects = new WeakMap<object, Map<string | undefined, UpgradeProject>>();

/**
 * Loads the project of an upgrade command once: a phase opens its database again after the
 * migrations ran. Finding the config can type-check the whole source of the project, which takes
 * gigabytes on a large one, so the parsed source is not kept while the migrations run either.
 */
async function loadUpgradeProject(
    configFile: string | undefined,
    ctx: Pick<CommandContext, 'cwd' | 'signal'>,
): Promise<UpgradeProject | ErrorResult> {
    const loaded = loadedProjects.get(ctx) ?? new Map<string | undefined, UpgradeProject>();
    loadedProjects.set(ctx, loaded);
    const known = loaded.get(configFile);
    if (known) {
        return known;
    }
    const opened = await openMigrationProject(configFile, ctx);
    if (isErrorResult(opened)) {
        return opened;
    }
    const project = { config: opened.config, migrationDir: defaultMigrationDir(opened) };
    loaded.set(configFile, project);
    return project;
}

/** The connection options of `--db-url`, and those of the config when it is loaded. */
async function resolveConnectionOptions(
    input: UpgradeInput,
    ctx: Pick<CommandContext, 'cwd' | 'signal'>,
    configWithDbUrl: boolean,
): Promise<
    { configured?: DataSourceOptions; fromUrl?: DataSourceOptions; project?: UpgradeProject } | ErrorResult
> {
    let fromUrl: DataSourceOptions | undefined;
    if (input.dbUrl) {
        try {
            fromUrl = connectionOptionsFromUrl(input.dbUrl);
        } catch (e) {
            return fail(dbUrlInvalid, { message: e instanceof Error ? e.message : String(e) });
        }
    }
    if (fromUrl && !configWithDbUrl) {
        return { fromUrl };
    }
    const project = await loadUpgradeProject(input.config, ctx);
    if (isErrorResult(project)) {
        return project;
    }
    return { configured: project.config.dbConnectionOptions, fromUrl, project };
}

/**
 * The connection of an upgrade command: the one of `--db-url` with the `entityPrefix`, the
 * `migrations` and the `migrationsTableName` of the config, and its Postgres `schema` when the URL
 * names none, or else the one of the config.
 */
export function targetConnectionOptions(
    configured: DataSourceOptions | undefined,
    fromUrl: DataSourceOptions | undefined,
): DataSourceOptions {
    if (!fromUrl) {
        if (!configured) {
            throw new Error('Either the connection of the config or of --db-url is needed');
        }
        return configured;
    }
    if (!configured) {
        return fromUrl;
    }
    const schema = (configured as { schema?: string }).schema;
    return {
        ...fromUrl,
        ...(configured.entityPrefix ? { entityPrefix: configured.entityPrefix } : {}),
        ...(configured.migrations ? { migrations: configured.migrations } : {}),
        ...(configured.migrationsTableName ? { migrationsTableName: configured.migrationsTableName } : {}),
        ...(fromUrl.type === 'postgres' && !(fromUrl as { schema?: string }).schema && schema
            ? { schema }
            : {}),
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

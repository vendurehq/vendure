import { ErrorResult, fail } from '@vendure/common/lib/command';
import type { VendureConfig } from '@vendure/core';

import { requireProjectCore } from '../../../shared/project-core.js';

import type { UpgradeTarget } from './upgrade-target.js';
import { needsV4Packages } from './upgrade.errors.js';

/** The functions of the project's v4 `@vendure/core` that the phases after the upgrade call. */
export type V4ProjectCore = Pick<
    typeof import('@vendure/core'),
    | 'verifyV4UpgradeOfDatabase'
    | 'generateV4UpgradeFinishMigration'
    | 'runMigrations'
    | 'generateMigration'
    | 'generateV4UpgradeSchemaMigration'
>;

/** The functions of {@link V4ProjectCore}, and the one that only `rehearse` calls. */
export type V4RehearseCore = V4ProjectCore &
    Pick<typeof import('@vendure/core'), 'previewOrderPricingBackfillOfDatabase'>;

const V4_CORE_FUNCTIONS: Array<keyof V4ProjectCore> = [
    'verifyV4UpgradeOfDatabase',
    'generateV4UpgradeFinishMigration',
    'runMigrations',
    'generateMigration',
    'generateV4UpgradeSchemaMigration',
];

const V4_REHEARSE_CORE_FUNCTIONS: Array<keyof V4RehearseCore> = [
    ...V4_CORE_FUNCTIONS,
    'previewOrderPricingBackfillOfDatabase',
];

/**
 * The project's `@vendure/core`, when it is v4: one with `verifyV4UpgradeOfDatabase()`. A project
 * still on its v3 packages gets the coded error that says to upgrade them first.
 */
export function loadV4ProjectCore(
    phase: string,
    target: Pick<UpgradeTarget, 'coreVersion'>,
    cwd: string,
): V4ProjectCore | ErrorResult {
    return loadCoreWith<V4ProjectCore>(phase, target, cwd, V4_CORE_FUNCTIONS);
}

/** {@link loadV4ProjectCore}, for `rehearse`, which also calls the estimate of the order pricing backfill. */
export function loadV4RehearseCore(
    phase: string,
    target: Pick<UpgradeTarget, 'coreVersion'>,
    cwd: string,
): V4RehearseCore | ErrorResult {
    return loadCoreWith<V4RehearseCore>(phase, target, cwd, V4_REHEARSE_CORE_FUNCTIONS);
}

function loadCoreWith<T extends V4ProjectCore>(
    phase: string,
    target: Pick<UpgradeTarget, 'coreVersion'>,
    cwd: string,
    functions: Array<keyof T>,
): T | ErrorResult {
    let core: Partial<T>;
    try {
        core = requireProjectCore(cwd) as unknown as Partial<T>;
    } catch {
        return fail(needsV4Packages, { phase, version: target.coreVersion });
    }
    if (functions.some(name => typeof core[name] !== 'function')) {
        return fail(needsV4Packages, { phase, version: target.coreVersion });
    }
    return core as T;
}

/** The connection options that name where a database is, which a `--db-url` replaces. */
const LOCATION_OPTIONS = [
    'url',
    'host',
    'port',
    'username',
    'password',
    'database',
    'socketPath',
    'replication',
];

/**
 * The project's Vendure config with the connection of the target: with `--db-url`, the URL's
 * database, with the entities, subscribers and other options of the config.
 */
export function configOfTarget(project: NonNullable<UpgradeTarget['project']>): VendureConfig {
    const { config } = project.config;
    const configured = config.dbConnectionOptions;
    if (project.connectionOptions === configured) {
        return config;
    }
    const kept = Object.fromEntries(
        Object.entries(configured).filter(([key]) => !LOCATION_OPTIONS.includes(key)),
    );
    return {
        ...config,
        dbConnectionOptions: { ...kept, ...project.connectionOptions },
    };
}

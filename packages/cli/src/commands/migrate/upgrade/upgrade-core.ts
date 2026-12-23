import { ErrorResult, fail } from '@vendure/common/lib/command';
import type { VendureConfig } from '@vendure/core';

import { requireProjectCore, requireProjectCoreUpgrade } from '../../../shared/project-core.js';

import type { UpgradeTarget } from './upgrade-target.js';
import { needsV4Packages } from './upgrade.errors.js';

type ProjectCore = typeof import('@vendure/core');
type ProjectCoreUpgrade = typeof import('@vendure/core/upgrade');

/**
 * The functions of the project's v4 `@vendure/core` and `@vendure/core/upgrade` that the phases
 * after the upgrade call.
 */
export type V4ProjectCore = Pick<ProjectCore, 'runMigrations' | 'generateMigration'> &
    Pick<
        ProjectCoreUpgrade,
        'verifyV4UpgradeOfDatabase' | 'generateV4UpgradeFinishMigration' | 'generateV4UpgradeSchemaMigration'
    >;

/** The functions of {@link V4ProjectCore}, and the one that only `rehearse` calls. */
export type V4RehearseCore = V4ProjectCore &
    Pick<ProjectCoreUpgrade, 'previewOrderPricingBackfillOfDatabase'>;

const CORE_FUNCTIONS: Array<keyof ProjectCore & keyof V4ProjectCore> = ['runMigrations', 'generateMigration'];

const V4_UPGRADE_FUNCTIONS: Array<keyof ProjectCoreUpgrade & keyof V4ProjectCore> = [
    'verifyV4UpgradeOfDatabase',
    'generateV4UpgradeFinishMigration',
    'generateV4UpgradeSchemaMigration',
];

const V4_REHEARSE_UPGRADE_FUNCTIONS: Array<keyof ProjectCoreUpgrade & keyof V4RehearseCore> = [
    ...V4_UPGRADE_FUNCTIONS,
    'previewOrderPricingBackfillOfDatabase',
];

/**
 * The project's `@vendure/core`, when it is v4: one with the entry point `@vendure/core/upgrade`.
 * A project still on its v3 packages gets the coded error that says to upgrade them first.
 */
export function loadV4ProjectCore(
    phase: string,
    target: Pick<UpgradeTarget, 'coreVersion'>,
    cwd: string,
): V4ProjectCore | ErrorResult {
    return loadCoreWith<V4ProjectCore>(phase, target, cwd, V4_UPGRADE_FUNCTIONS);
}

/** {@link loadV4ProjectCore}, for `rehearse`, which also calls the estimate of the order pricing backfill. */
export function loadV4RehearseCore(
    phase: string,
    target: Pick<UpgradeTarget, 'coreVersion'>,
    cwd: string,
): V4RehearseCore | ErrorResult {
    return loadCoreWith<V4RehearseCore>(phase, target, cwd, V4_REHEARSE_UPGRADE_FUNCTIONS);
}

function loadCoreWith<T extends V4ProjectCore>(
    phase: string,
    target: Pick<UpgradeTarget, 'coreVersion'>,
    cwd: string,
    upgradeFunctions: Array<keyof ProjectCoreUpgrade>,
): T | ErrorResult {
    let core: Record<string, unknown>;
    let upgrade: Record<string, unknown>;
    try {
        core = requireProjectCore(cwd);
        // A v3 core has no such entry point
        upgrade = requireProjectCoreUpgrade(cwd);
    } catch {
        return fail(needsV4Packages, { phase, version: target.coreVersion });
    }
    const loaded = Object.fromEntries([
        ...CORE_FUNCTIONS.map(name => [name, core[name]]),
        ...upgradeFunctions.map(name => [name, upgrade[name]]),
    ]);
    if (Object.values(loaded).some(fn => typeof fn !== 'function')) {
        return fail(needsV4Packages, { phase, version: target.coreVersion });
    }
    return loaded as T;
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
export function configOfTarget(
    project: Pick<NonNullable<UpgradeTarget['project']>, 'config' | 'connectionOptions'>,
): VendureConfig {
    const { config } = project;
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

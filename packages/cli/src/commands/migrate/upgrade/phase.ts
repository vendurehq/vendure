import type { CommandFix } from '@vendure/common/lib/command';

import type { SchemaReader } from './upgrade-database.js';
import { BEFORE_SCHEMA_PART } from './upgrade-files.js';

/**
 * The parts of the v3 to v4 upgrade that the database shows as done or not, in the order they
 * run. The phase is read from the database each time, never from a record of earlier runs, so it
 * is right after a restore, a manual step or a run on another machine.
 */
export const UPGRADE_STEPS = [
    'plugin-steps-before-schema',
    'timestamptz',
    'channels-schema',
    'channels-data',
    'order-pricing-schema',
    'order-pricing-backfill',
    'order-pricing-constraints',
    'legacy-tables',
] as const;

export type UpgradeStep = (typeof UPGRADE_STEPS)[number];

export type UpgradeStepState = 'done' | 'pending' | 'not-applicable';

/**
 * - `empty`: no Vendure tables, so there is nothing to upgrade.
 * - `v3`: a v3 database. No part of the upgrade has run.
 * - `prepared`: a v3 database on which only the `0-prepare` migration, of the `before-schema`
 *   upgrade steps of the plugins, has run. The other upgrade migrations are generated next.
 * - `in-progress`: some parts have run, others have not.
 * - `finish-pending`: everything has run but the removal of the v3 tables, which a rolling
 *   deployment defers to `vendure migrate upgrade finish`.
 * - `migrated`: a v4 database. Nothing to do.
 */
export type UpgradePhase = 'empty' | 'v3' | 'prepared' | 'in-progress' | 'finish-pending' | 'migrated';

/**
 * Whether the schema of the upgrade has not been changed yet, so the upgrade migrations of the
 * schema and the data are generated next: on a v3 database, and on one on which only the
 * `0-prepare` migration has run.
 */
export function isBeforeSchema(phase: UpgradePhase): boolean {
    return phase === 'v3' || phase === 'prepared';
}

/** The class of the `0-prepare` migration as the database records it: `V4Upgrade0Prepare<timestamp>`. */
const BEFORE_SCHEMA_CLASS = new RegExp(
    `^V4Upgrade${BEFORE_SCHEMA_PART.split('-')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join('')}\\d+$`,
);

/** The options of {@link detectUpgradeState}. */
export interface DetectUpgradeStateOptions {
    /**
     * Whether the project's plugins declare `before-schema` upgrade steps. Without them, the step
     * `plugin-steps-before-schema` is `not-applicable` unless the database has run them.
     */
    beforeSchemaSteps?: boolean;
}

export interface UpgradeState {
    phase: UpgradePhase;
    steps: Array<{ step: UpgradeStep; state: UpgradeStepState }>;
    /** What to run next, or `null` when there is nothing to do. */
    next: CommandFix | null;
}

/** The Seller detection's record, which `migrateChannelsFromV3()` writes and the legacy removal drops. */
export const SELLER_CHANNEL_TABLE = 'v4_seller_channel';

/**
 * Reads the phase of the upgrade from the database: which tables and columns exist, and whether
 * the order pricing backfill left an Order without its total.
 */
export async function detectUpgradeState(
    db: SchemaReader,
    { beforeSchemaSteps = false }: DetectUpgradeStateOptions = {},
): Promise<UpgradeState> {
    const hasChannel = await db.hasTable('channel');
    const hasStore = await db.hasTable('store');
    if (!hasChannel && !hasStore) {
        return { phase: 'empty', steps: [], next: null };
    }
    const states = {} as Record<UpgradeStep, UpgradeStepState>;
    // The steps change what the plugins decide, which only the record of their migration shows
    const preparedByPlugins = (await db.executedMigrations()).some(name => BEFORE_SCHEMA_CLASS.test(name));
    states['plugin-steps-before-schema'] = preparedByPlugins
        ? 'done'
        : beforeSchemaSteps && !hasStore
          ? 'pending'
          : 'not-applicable';
    if (db.type === 'postgres') {
        const createdAt = await db.column('product', 'createdAt');
        // TypeORM reports the type as Postgres names it, which is the long form of `timestamp`
        states.timestamptz =
            createdAt && ['timestamp', 'timestamp without time zone'].includes(createdAt.type)
                ? 'pending'
                : 'done';
    } else {
        states.timestamptz = 'not-applicable';
    }
    states['channels-schema'] = hasStore ? 'done' : 'pending';
    states['channels-data'] = !hasStore
        ? 'pending'
        : !hasChannel || (await db.hasTable(SELLER_CHANNEL_TABLE))
          ? 'done'
          : 'pending';
    // v3 has no pricingStatus column, and its Order total is computed, not stored
    const pricingStatus = await db.column('order', 'pricingStatus');
    const total = pricingStatus ? await db.column('order', 'total') : undefined;
    if (!pricingStatus || !total) {
        states['order-pricing-schema'] = 'pending';
        states['order-pricing-backfill'] = 'pending';
        states['order-pricing-constraints'] = 'pending';
    } else {
        states['order-pricing-schema'] = 'done';
        // The constraints make total NOT NULL once the backfill has filled it
        const backfilled = !total.nullable || !(await db.hasNull('order', 'total'));
        states['order-pricing-backfill'] = backfilled ? 'done' : 'pending';
        states['order-pricing-constraints'] = total.nullable ? 'pending' : 'done';
    }
    states['legacy-tables'] = hasChannel ? 'pending' : 'done';

    const steps = UPGRADE_STEPS.map(step => ({ step, state: states[step] }));
    const applicable = steps.filter(s => s.state !== 'not-applicable');
    const pending = applicable.filter(s => s.state === 'pending');
    let phase: UpgradePhase;
    if (pending.length === 0) {
        phase = 'migrated';
    } else if (pending.length === applicable.length) {
        phase = 'v3';
    } else if (states['plugin-steps-before-schema'] === 'done' && pending.length === applicable.length - 1) {
        phase = 'prepared';
    } else if (pending.length === 1 && pending[0].step === 'legacy-tables') {
        phase = 'finish-pending';
    } else {
        phase = 'in-progress';
    }
    return { phase, steps, next: nextStep(phase) };
}

function nextStep(phase: UpgradePhase): CommandFix | null {
    switch (phase) {
        case 'v3':
            return {
                description:
                    'Preview the upgrade, which only reads the database. Then generate the upgrade migrations',
                path: ['migrate', 'upgrade', 'preview'],
                input: {},
            };
        case 'prepared':
            return {
                description:
                    'The upgrade steps of the plugins that come before the schema have run. Generate the ' +
                    'other upgrade migrations, or run them, which generates them first',
                path: ['migrate', 'upgrade', 'generate'],
                input: {},
            };
        case 'in-progress':
            return {
                description: 'Run the upgrade migrations that have not run yet',
                path: ['migrate', 'upgrade', 'run'],
                input: {},
            };
        case 'finish-pending':
            return {
                description: 'Once every v3 server has stopped, remove the v3 tables',
                path: ['migrate', 'upgrade', 'finish'],
                input: {},
            };
        default:
            return null;
    }
}

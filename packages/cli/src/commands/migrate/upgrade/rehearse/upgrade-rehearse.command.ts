import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../../migrate.errors.js';
import { finishFailed, finishMigrationNotLoaded, finishNotReady } from '../finish/upgrade-finish.errors.js';
import {
    generateFailed,
    rollingMismatch,
    upgradeDatabaseEmpty,
    upgradeFilesMissing,
} from '../generate/upgrade-generate.errors.js';
import { previewFailed, previewNotV3 } from '../preview/upgrade-preview.errors.js';
import { runFailed, runIdColumnRecreated, runMigrationsNotLoaded } from '../run/upgrade-run.errors.js';
import { REGENERATE_CONSENT } from '../run/upgrade-run.plan.js';
import {
    databaseUnreadable,
    dbUrlInvalid,
    decisionsInvalid,
    needsV4Packages,
    upgradeStepsInvalid,
} from '../upgrade.errors.js';
import { verifyFailed, verifyNotUpgraded } from '../verify/upgrade-verify.errors.js';

import { rehearseSameDatabase } from './upgrade-rehearse.errors.js';
import { REHEARSE_CONSENT } from './upgrade-rehearse.plan.js';

export const upgradeRehearseDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'rehearse'],
    description:
        'Rehearse the upgrade on a copy of the database, which --db-url names and which must not be the ' +
        'database of the Vendure config: write and run the upgrade migrations there as run does, run finish ' +
        'when the upgrade keeps the v3 tables, then check the copy as verify does, with its counts compared ' +
        'with the preview of the copy before the upgrade. It reports how long the order pricing backfill ' +
        'takes, estimated after the schema migration and measured, in total and for 1,000 orders. It needs ' +
        'the v4 packages in the project. The database of the config is never opened. The upgrade migrations ' +
        'stay in the folder, so the upgrade of the real database runs the same files.',
    keywords: ['database', 'upgrade', 'v3', 'v4', 'migration', 'copy', 'timing', 'backfill'],
    behavior: 'destructive',
    requires: { project: true, projectInput: true },
    consents: {
        [REHEARSE_CONSENT]:
            'The database of --db-url is a copy, not the database of the Vendure config. The rehearsal ' +
            'upgrades it to v4, and it cannot be reverted: restoring the copy from the backup is the way back.',
        [REGENERATE_CONSENT]:
            'Replace the schema migration of the upgrade, which stopped part way in an earlier run on the copy, ' +
            'with the statements that have not run, generated from the copy. The old file is kept as <file>.orig.',
    },
    schemas: () => import('./upgrade-rehearse.schema.js'),
    errors: [
        configUnreadable,
        configResolverFailed,
        dbUrlInvalid,
        decisionsInvalid,
        upgradeStepsInvalid,
        databaseUnreadable,
        needsV4Packages,
        rehearseSameDatabase,
        previewNotV3,
        previewFailed,
        upgradeDatabaseEmpty,
        upgradeFilesMissing,
        rollingMismatch,
        generateFailed,
        runFailed,
        runMigrationsNotLoaded,
        runIdColumnRecreated,
        finishNotReady,
        finishMigrationNotLoaded,
        finishFailed,
        verifyNotUpgraded,
        verifyFailed,
    ],
    examples: [
        'vendure migrate upgrade rehearse --db-url postgres://user:password@localhost:5432/shop_copy',
        'vendure migrate upgrade rehearse --db-url sqlite:shop-copy.sqlite --rolling',
        'vendure migrate upgrade rehearse --db-url postgres://user:password@localhost:5432/shop_copy --json',
    ],
    plan: () => import('./upgrade-rehearse.plan.js'),
    run: () => import('./upgrade-rehearse.run.js'),
    render: () => import('./upgrade-rehearse.render.js'),
});

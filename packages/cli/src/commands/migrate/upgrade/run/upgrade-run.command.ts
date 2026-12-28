import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../../migrate.errors.js';
import {
    generateFailed,
    upgradeDatabaseEmpty,
    rollingMismatch,
    upgradeFilesMissing,
} from '../generate/upgrade-generate.errors.js';
import { BACKUP_CONSENT } from '../preflight.js';
import { previewFailed, previewNotV3 } from '../preview/upgrade-preview.errors.js';
import {
    databaseUnreadable,
    dbUrlInvalid,
    decisionsInvalid,
    needsV4Packages,
    upgradeStepsInvalid,
} from '../upgrade.errors.js';

import { runFailed, runIdColumnRecreated, runMigrationsNotLoaded } from './upgrade-run.errors.js';
import { REGENERATE_CONSENT, RUN_CONSENT } from './upgrade-run.plan.js';

export const upgradeRunDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'run'],
    description:
        'Take a v3 database to v4: write the upgrade migrations, as generate does, unless the folder has ' +
        'some that have not run, then run the migrations that have not run, after consent that the database ' +
        'has a backup. Running it again after a failure continues the upgrade. Then check the database ' +
        'with verify, and after a rolling deployment remove the v3 tables with finish. It needs the v4 ' +
        'packages in the project.',
    keywords: ['database', 'upgrade', 'v3', 'v4', 'migration', 'resume'],
    behavior: 'destructive',
    requires: { project: true, projectInput: true },
    consents: {
        [BACKUP_CONSENT]:
            'The database has a backup. The upgrade changes the schema and the data of the database, and it ' +
            'cannot be reverted: restoring the backup is the way back.',
        [RUN_CONSENT]:
            'Run the upgrade migrations listed, or written into the folder named, on this database.',
        [REGENERATE_CONSENT]:
            'Replace the schema migration of the upgrade, which stopped part way in an earlier run, with the ' +
            'statements that have not run, generated from the database. The old file is kept as <file>.orig.',
    },
    schemas: () => import('./upgrade-run.schema.js'),
    errors: [
        configUnreadable,
        configResolverFailed,
        dbUrlInvalid,
        decisionsInvalid,
        upgradeStepsInvalid,
        databaseUnreadable,
        needsV4Packages,
        previewNotV3,
        previewFailed,
        upgradeDatabaseEmpty,
        upgradeFilesMissing,
        rollingMismatch,
        generateFailed,
        runFailed,
        runMigrationsNotLoaded,
        runIdColumnRecreated,
    ],
    examples: ['vendure migrate upgrade run', 'vendure migrate upgrade run --rolling'],
    plan: () => import('./upgrade-run.plan.js'),
    run: () => import('./upgrade-run.run.js'),
    render: () => import('./upgrade-run.render.js'),
});

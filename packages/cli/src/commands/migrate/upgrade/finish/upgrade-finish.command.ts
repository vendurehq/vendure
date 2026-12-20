import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../../migrate.errors.js';
import { BACKUP_CONSENT } from '../preflight.js';
import {
    databaseUnreadable,
    dbUrlInvalid,
    decisionsInvalid,
    needsV4Packages,
    upgradeStepsInvalid,
} from '../upgrade.errors.js';
import { verifyFailed, verifyNotUpgraded } from '../verify/upgrade-verify.errors.js';

import { finishFailed, finishMigrationNotLoaded, finishNotReady } from './upgrade-finish.errors.js';

export const upgradeFinishDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'finish'],
    description:
        'After a rolling deployment, once every v3 server has stopped: check the database as verify does, ' +
        'then write and run the migration that removes the v3 tables, and report what v3 servers changed ' +
        'that it did not apply. It refuses while verify finds a blocker. On a database without the v3 tables ' +
        'it does nothing. It needs the v4 packages in the project.',
    keywords: ['database', 'upgrade', 'v3', 'v4', 'migration', 'rolling', 'legacy tables'],
    behavior: 'destructive',
    requires: { project: true },
    consents: {
        [BACKUP_CONSENT]:
            'The database has a backup. The removal drops the v3 tables, and it cannot be reverted.',
    },
    schemas: () => import('./upgrade-finish.schema.js'),
    errors: [
        configUnreadable,
        configResolverFailed,
        dbUrlInvalid,
        decisionsInvalid,
        upgradeStepsInvalid,
        databaseUnreadable,
        needsV4Packages,
        verifyNotUpgraded,
        verifyFailed,
        finishNotReady,
        finishMigrationNotLoaded,
        finishFailed,
    ],
    examples: [
        'vendure migrate upgrade finish',
        'vendure migrate upgrade finish --output-dir src/migrations',
    ],
    plan: () => import('./upgrade-finish.plan.js'),
    run: () => import('./upgrade-finish.run.js'),
    render: () => import('./upgrade-finish.render.js'),
});

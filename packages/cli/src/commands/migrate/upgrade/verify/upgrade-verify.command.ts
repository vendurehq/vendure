import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../../migrate.errors.js';
import { compareInvalid } from '../preview/upgrade-preview.errors.js';
import {
    databaseUnreadable,
    dbUrlInvalid,
    decisionsInvalid,
    needsV4Packages,
    upgradeStepsInvalid,
} from '../upgrade.errors.js';

import { verifyFailed, verifyNotUpgraded } from './upgrade-verify.errors.js';

export const upgradeVerifyDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'verify'],
    description:
        'Check a database after the upgrade migrations ran: the migrations that have not run, whether the ' +
        'schema matches the entities, the data checks with which v4 refuses to start, the counts that a saved ' +
        'preview predicted, the SKU conflicts and what is left to do. It only reads. It needs the v4 packages ' +
        'in the project. A blocker fails the run.',
    keywords: ['database', 'upgrade', 'v3', 'v4', 'migration', 'check'],
    behavior: 'readonly',
    requires: { project: true, projectInput: true },
    schemas: () => import('./upgrade-verify.schema.js'),
    errors: [
        configUnreadable,
        configResolverFailed,
        dbUrlInvalid,
        decisionsInvalid,
        upgradeStepsInvalid,
        databaseUnreadable,
        compareInvalid,
        needsV4Packages,
        verifyNotUpgraded,
        verifyFailed,
    ],
    examples: [
        'vendure migrate upgrade verify',
        'vendure migrate upgrade verify --compare preview.json',
        'vendure migrate upgrade verify --json',
    ],
    run: () => import('./upgrade-verify.run.js'),
    render: () => import('./upgrade-verify.render.js'),
});

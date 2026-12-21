import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../../migrate.errors.js';
import { previewFailed, previewNotV3 } from '../preview/upgrade-preview.errors.js';
import {
    databaseUnreadable,
    dbUrlInvalid,
    decisionsInvalid,
    needsV4Packages,
    upgradeStepsInvalid,
} from '../upgrade.errors.js';

import {
    generateFailed,
    rollingMismatch,
    upgradeDatabaseEmpty,
    upgradeFilesMissing,
} from './upgrade-generate.errors.js';

export const upgradeGenerateDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'generate'],
    description:
        'Generate the migrations that upgrade a v3 database to v4, split where the upgrade can resume, with ' +
        'the options of the decisions file. It runs the checks of preview first, and writes nothing on a ' +
        'blocker or on a decision that the decisions file does not answer. It writes migration files only, ' +
        'and none when the folder has upgrade migrations that have not run. It needs the v4 packages in the project.',
    keywords: ['database', 'upgrade', 'v3', 'v4', 'migration'],
    behavior: 'mutating',
    requires: { project: true, projectInput: true },
    schemas: () => import('./upgrade-generate.schema.js'),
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
    ],
    examples: [
        'vendure migrate upgrade generate',
        'vendure migrate upgrade generate --rolling',
        'vendure migrate upgrade generate --out src/migrations',
    ],
    run: () => import('./upgrade-generate.run.js'),
    render: () => import('./upgrade-generate.render.js'),
});

import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../../migrate.errors.js';
import {
    databaseUnreadable,
    dbUrlInvalid,
    decisionsInvalid,
    upgradeStepsInvalid,
} from '../upgrade.errors.js';

export const upgradeStatusDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'status'],
    description:
        'Show how far the upgrade of a v3 database to v4 has got, read from the database, and what to run next. ' +
        'It runs the preflight checks too. It only reads, and works on a project that still has its v3 packages.',
    keywords: ['database', 'upgrade', 'v3', 'v4', 'migration', 'preflight', 'phase'],
    behavior: 'readonly',
    requires: { project: true, projectInput: true },
    schemas: () => import('./upgrade-status.schema.js'),
    errors: [
        configUnreadable,
        configResolverFailed,
        dbUrlInvalid,
        decisionsInvalid,
        upgradeStepsInvalid,
        databaseUnreadable,
    ],
    examples: [
        'vendure migrate upgrade status',
        'vendure migrate upgrade status --json',
        'vendure migrate upgrade status --db-url postgres://readonly@db.example.com/shop',
    ],
    run: () => import('./upgrade-status.run.js'),
    render: () => import('./upgrade-status.render.js'),
});

import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../../migrate.errors.js';
import {
    databaseUnreadable,
    dbUrlInvalid,
    decisionsInvalid,
    upgradeStepsInvalid,
} from '../upgrade.errors.js';

import { compareInvalid, outputUnwritable, previewFailed, previewNotV3 } from './upgrade-preview.errors.js';

export const upgradePreviewDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'preview'],
    description:
        'Preview the upgrade of a v3 database to v4, without changing it: the preflight checks, what the v3 ' +
        'Channels become (Stores, Markets, SalesChannels and Sellers) with a report of the items to review, the ' +
        'role assignments, the slug conflicts, the timestamp columns, the order pricing and the stock settings. ' +
        'It works on a project that still has its v3 packages. A decision that the decisions file does not ' +
        'answer makes the run incomplete, with a need for a person.',
    keywords: ['database', 'channels', 'stores', 'roles', 'upgrade', 'v3', 'v4', 'preview', 'dry run'],
    behavior: 'readonly',
    requires: { project: true, projectInput: true },
    schemas: () => import('./upgrade-preview.schema.js'),
    errors: [
        configUnreadable,
        configResolverFailed,
        dbUrlInvalid,
        decisionsInvalid,
        upgradeStepsInvalid,
        databaseUnreadable,
        previewNotV3,
        previewFailed,
        compareInvalid,
        outputUnwritable,
    ],
    examples: [
        'vendure migrate upgrade preview',
        'vendure migrate upgrade preview --only role-assignments',
        'vendure migrate upgrade preview --output preview.json',
        'vendure migrate upgrade preview --compare preview.json',
        'vendure migrate upgrade preview --default-channel-assignments store',
        'vendure migrate upgrade preview --seller bobs-parts --seller carols-crafts --seller-and-store alices-wares --store wholesale',
        'vendure migrate upgrade preview --db-url postgres://readonly@db.example.com/shop --json',
    ],
    run: () => import('./upgrade-preview.run.js'),
    render: () => import('./upgrade-preview.render.js'),
});

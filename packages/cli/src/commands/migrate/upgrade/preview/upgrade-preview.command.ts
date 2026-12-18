import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../../migrate.errors.js';
import { dbUrlInvalid, decisionsInvalid } from '../upgrade.errors.js';

import { previewFailed } from './upgrade-preview.errors.js';

export const upgradePreviewDefinition = defineCommand({
    path: ['migrate', 'upgrade', 'preview'],
    description:
        'Preview the data migration of a v3 database to v4, without changing anything: what the v3 Channels become ' +
        '(Stores, Markets, SalesChannels and Sellers), with a report of the detected patterns and the items to review. ' +
        'The CustomerPools are those without the poolForChannel option of migrateChannelsFromV3().',
    keywords: ['database', 'channels', 'stores', 'upgrade', 'v3', 'v4', 'preview', 'dry run'],
    behavior: 'readonly',
    requires: { project: true },
    schemas: () => import('./upgrade-preview.schema.js'),
    errors: [configUnreadable, configResolverFailed, dbUrlInvalid, decisionsInvalid, previewFailed],
    examples: [
        'vendure migrate upgrade preview',
        'vendure migrate upgrade preview --default-channel-assignments store',
        'vendure migrate upgrade preview --seller bobs-parts --seller carols-crafts --seller-and-store alices-wares --store wholesale',
        'vendure migrate upgrade preview --json',
    ],
    run: () => import('./upgrade-preview.run.js'),
    render: () => import('./upgrade-preview.render.js'),
});

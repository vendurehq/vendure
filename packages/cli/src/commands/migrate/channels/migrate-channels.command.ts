import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../migrate.errors.js';

import { previewFailed } from './migrate-channels.errors.js';

export const migrateChannelsDefinition = defineCommand({
    path: ['migrate', 'channels'],
    description:
        'Preview the data migration of v3 Channels to Stores, Markets and SalesChannels, without changing anything. ' +
        'The CustomerPools are those without the poolForChannel option of migrateChannelsFromV3().',
    keywords: ['database', 'channels', 'stores', 'upgrade', 'v3', 'preview', 'dry run'],
    behavior: 'readonly',
    requires: { project: true },
    schemas: () => import('./migrate-channels.schema.js'),
    errors: [configUnreadable, configResolverFailed, previewFailed],
    examples: [
        'vendure migrate channels',
        'vendure migrate channels --default-channel-assignments store',
        'vendure migrate channels --seller bobs-parts --seller carols-crafts --seller-and-store alices-wares --store wholesale',
        'vendure migrate channels --json',
    ],
    run: () => import('./migrate-channels.run.js'),
    render: () => import('./migrate-channels.render.js'),
});

import { defineCommand } from '@vendure/common/lib/command';

import { configResolverFailed } from '../../../shared/config-resolver.errors.js';
import { configUnreadable } from '../../migrate/migrate.errors.js';

import { mergeFailed } from './store-merge.errors.js';

export const storeMergeDefinition = defineCommand({
    path: ['store', 'merge'],
    description:
        'Merge Stores into the Markets or SalesChannels of one Store. Shows what the merge does, without ' +
        'changing anything, unless --apply is given. With --apply it asks for consent to the preview, then ' +
        'merges in one transaction.',
    keywords: ['stores', 'channels', 'markets', 'sales channels', 'merge', 'consolidate', 'migration'],
    behavior: 'destructive',
    requires: { project: true },
    consents: {
        mergeStores:
            'Merge the source Stores into the target Store, as previewed, and remove them. This is not undone by reverting a migration: back up the database first.',
    },
    schemas: () => import('./store-merge.schema.js'),
    errors: [configUnreadable, configResolverFailed, mergeFailed],
    examples: [
        'vendure store merge --into de --store at --store ch --as markets',
        'vendure store merge --into web --store app --as sales-channels',
        'vendure store merge --into de --store at --store ch --as markets --apply',
        'vendure store merge --into de --store at --as markets --json',
    ],
    plan: () => import('./store-merge.plan.js'),
    run: () => import('./store-merge.run.js'),
    render: () => import('./store-merge.render.js'),
});

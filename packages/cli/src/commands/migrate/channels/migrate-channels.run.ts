import { CommandContext, fail, isErrorResult } from '@vendure/common/lib/command';

import { requireProjectCore, withCoreRunningInCli } from '../../../shared/project-core.js';
import { openMigrationProject } from '../migration-project.js';

import { previewFailed } from './migrate-channels.errors.js';

/**
 * Previews the data migration of the v3 Channels with the project's own core. It only reads: the
 * migration itself runs from the generated migration, with `vendure migrate run`.
 */
export async function run(
    input: {
        config?: string;
        defaultChannelAssignments?: 'global' | 'store';
        seller?: string[];
        sellerAndStore?: string[];
        store?: string[];
    },
    ctx: CommandContext,
) {
    const project = await openMigrationProject(input.config, ctx);
    if (isErrorResult(project)) {
        return project;
    }
    ctx.progress('Reading the v3 Channels');
    try {
        return await withCoreRunningInCli(() =>
            requireProjectCore().previewChannelsMigrationOfDatabase(project.config, {
                defaultChannelAssignments: input.defaultChannelAssignments,
                sellerChannels: sellerChannelOverrides(input),
            }),
        );
    } catch (e) {
        return fail(previewFailed, { message: e instanceof Error ? e.message : String(e) });
    }
}

type SellerChannelKind = 'store' | 'seller' | 'seller-and-store';

/**
 * The `sellerChannels` option of `migrateChannelsFromV3()` from the flags, one Channel code per
 * flag. A code given two kinds is an error. An unknown code is an error of the preview.
 */
export function sellerChannelOverrides(input: {
    seller?: string[];
    sellerAndStore?: string[];
    store?: string[];
}): Record<string, SellerChannelKind> | undefined {
    const overrides: Record<string, SellerChannelKind> = {};
    const lists: Array<[string[] | undefined, SellerChannelKind]> = [
        [input.seller, 'seller'],
        [input.sellerAndStore, 'seller-and-store'],
        [input.store, 'store'],
    ];
    for (const [codes, kind] of lists) {
        for (const code of (codes ?? []).map(c => c.trim()).filter(Boolean)) {
            if (overrides[code] && overrides[code] !== kind) {
                throw new Error(`The Channel "${code}" is given two kinds: ${overrides[code]} and ${kind}`);
            }
            overrides[code] = kind;
        }
    }
    return Object.keys(overrides).length ? overrides : undefined;
}

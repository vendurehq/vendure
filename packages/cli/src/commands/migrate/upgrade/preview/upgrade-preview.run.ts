import { CommandContext, fail, isErrorResult } from '@vendure/common/lib/command';
import type { SellerChannelKind } from '@vendure/core';
import type { DataSourceOptions } from 'typeorm';

import { requireProjectCore, withCoreRunningInCli } from '../../../../shared/project-core.js';
import { openMigrationProject } from '../../migration-project.js';
import {
    InvalidDecisionsFileError,
    LoadedUpgradeDecisions,
    readUpgradeDecisions,
} from '../decisions-file.js';
import { connectionOptionsFromUrl, readOnlyFileOptions } from '../upgrade-database.js';
import type { UpgradeInput } from '../upgrade-input.js';
import { dbUrlInvalid, decisionsInvalid } from '../upgrade.errors.js';

import { previewFailed } from './upgrade-preview.errors.js';

/**
 * Previews the data migration of the v3 Channels with the project's own core, with its report of
 * the detected patterns and the items to review. It only reads: the migration itself runs from
 * the generated migration, with `vendure migrate run`. The decisions file gives the options the
 * migration will get, and the flags override them. The plugin entity mapping of the decisions
 * file, or of `vendure-v4-entities.json`, tells the report which entities are `PoolScoped`.
 */
export async function run(
    input: UpgradeInput & {
        defaultChannelAssignments?: 'global' | 'store';
        seller?: string[];
        sellerAndStore?: string[];
        store?: string[];
    },
    ctx: CommandContext,
) {
    let loaded: LoadedUpgradeDecisions;
    try {
        loaded = readUpgradeDecisions(ctx.cwd, input.decisions);
    } catch (e) {
        if (e instanceof InvalidDecisionsFileError) {
            return fail(decisionsInvalid, { file: e.file, problems: e.problems });
        }
        throw e;
    }
    let dbConnectionOptions: ReturnType<typeof connectionOptionsFromUrl> | undefined;
    if (input.dbUrl) {
        try {
            dbConnectionOptions = connectionOptionsFromUrl(input.dbUrl);
        } catch (e) {
            return fail(dbUrlInvalid, { message: e instanceof Error ? e.message : String(e) });
        }
    }
    const project = await openMigrationProject(input.config, ctx);
    if (isErrorResult(project)) {
        return project;
    }
    const { decisions } = loaded;
    ctx.progress('Reading the v3 Channels');
    try {
        const configured = project.config.dbConnectionOptions as DataSourceOptions & { schema?: string };
        const config = {
            ...project.config,
            dbConnectionOptions: previewConnectionOptions(configured, dbConnectionOptions),
        };
        return await withCoreRunningInCli(() =>
            requireProjectCore().previewChannelsMigrationOfDatabase(config, {
                defaultChannelAssignments:
                    input.defaultChannelAssignments ?? decisions.defaultChannelAssignments,
                sellerChannels: sellerChannelOverrides(input) ?? decisions.sellerChannels,
                ...(decisions.entities ? { entities: decisions.entities } : {}),
            }),
        );
    } catch (e) {
        return fail(previewFailed, { message: e instanceof Error ? e.message : String(e) });
    }
}

/**
 * The connection of the preview: the one of `--db-url` with the `entityPrefix` of the config, and its
 * Postgres `schema` when the URL names none, or else the one of the config. An SQLite file is opened
 * read-only, and a missing file is an error instead of a new, empty database.
 */
export function previewConnectionOptions(
    configured: DataSourceOptions & { schema?: string },
    fromUrl: (DataSourceOptions & { schema?: string }) | undefined,
): DataSourceOptions {
    const options = fromUrl
        ? ({
              ...fromUrl,
              ...(configured.entityPrefix ? { entityPrefix: configured.entityPrefix } : {}),
              ...(fromUrl.type === 'postgres' && !fromUrl.schema && configured.schema
                  ? { schema: configured.schema }
                  : {}),
          } as DataSourceOptions)
        : configured;
    return { ...options, ...readOnlyFileOptions(options) };
}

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

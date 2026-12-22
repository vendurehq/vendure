import { INestApplicationContext } from '@nestjs/common';

import { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';
import { idsAreEqual } from '../../common/utils';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { SeedSentinelService } from '../../service/helpers/seed-sentinel/seed-sentinel.service';
import { VENDURE_VERSION } from '../../version';
import { BaseDataResult, setDefaultZones } from '../base-data/seed-base-data';

import { countSeedRows, findNotEmptyReason } from './empty-database';
import { getBaseDataServices, marketInput, marketSettings } from './market-region';
import { createSuperAdminContext } from './preset-context';
import { seedPresetPlan, seedSharedData } from './preset-plan';
import { validatePresetOptions } from './preset-registry';
import { Preset, PresetResult } from './preset-types';
import { presetDatabaseNotEmptyError } from './seed-errors';

/**
 * @description
 * Applies a base-data preset to the only Store, in one transaction. The preset's data and the
 * `vendure.seed.regions` sentinel commit together, or nothing is written.
 *
 * The preset sets up the default Market of the Store, which may sell to every country. The other
 * Markets of the Store, if there are any, get the zone of the preset. For a Store with a preset for
 * each Market, use {@link seedMarketRegion}.
 *
 * It refuses with a {@link SeedError}:
 *
 * - `core.preset-unknown` or `core.preset-invalid-option` when the name or the options are wrong;
 * - `core.preset-database-not-empty` when the database is not empty: it has countries, zones,
 *   tax categories or rates, shipping methods, products, orders, customers, more than one Store, or
 *   a sentinel of the regions. Payment methods do not count, as a payment plugin can create its
 *   method when it starts.
 *
 * Errors are never swallowed: any failure rolls the transaction back and is thrown.
 *
 * @example
 * ```ts
 * import { applyPreset, bootstrapWorker } from '\@vendure/core';
 *
 * const { app } = await bootstrapWorker(config);
 * const result = await applyPreset(app, 'single-country', { country: 'NZ', currency: 'NZD' });
 * await app.close();
 * ```
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export async function applyPreset(
    app: INestApplicationContext,
    presetName: string,
    options: Record<string, string> = {},
): Promise<PresetResult> {
    const preset = validatePresetOptions(presetName, options);
    const connection = app.get(TransactionalConnection);
    const sentinels = app.get(SeedSentinelService);
    const ctx = await createSuperAdminContext(app);

    return connection.withTransaction(ctx, async txCtx => {
        const sentinel = await sentinels.get(txCtx, 'regions');
        const counts = await countSeedRows(connection, txCtx);
        if (sentinel || findNotEmptyReason(counts, 'regions', false)) {
            throw presetDatabaseNotEmptyError({
                ...counts,
                ...(sentinel?.state === 'restored'
                    ? { restoredFrom: sentinel.name }
                    : { appliedPreset: sentinel?.regions.map(region => region.preset).join(', ') }),
            });
        }
        const result = await seedOnlyStore(txCtx, app, preset, options);
        const now = new Date().toISOString();
        // A preset has no work after the commit, so the part is complete at once.
        await sentinels.set(txCtx, 'regions', {
            state: 'complete',
            source: { type: 'core', version: VENDURE_VERSION },
            regions: [{ preset: preset.name, options }],
            committedAt: now,
            completedAt: now,
        });
        return result;
    });
}

async function seedOnlyStore(
    ctx: RequestContext,
    app: INestApplicationContext,
    preset: Preset,
    options: Record<string, string>,
): Promise<PresetResult> {
    const { store } = ctx;
    if (!store) {
        throw new InternalServerError('A preset is applied to the only Store, but there is none');
    }
    const services = getBaseDataServices(app);
    const markets = await services.storeService.getStoreMarkets(ctx, store.id);
    const defaultMarket = markets.find(m => idsAreEqual(m.id, store.defaultMarketId)) ?? markets[0];
    if (!defaultMarket) {
        throw new InternalServerError(`The Store "${store.code}" has no Market`);
    }
    const plan = preset.plan(options);
    const shared = await seedSharedData(ctx, services);
    const seeded = await seedPresetPlan(ctx, services, preset.name, plan, store.id);
    await setDefaultZones(ctx, services, store.id, seeded.zoneId);
    await services.marketService.update(ctx, {
        id: defaultMarket.id,
        ...marketInput(plan, seeded.zoneId),
        availableLanguageCodes: [defaultMarket.defaultLanguageCode],
    });
    return {
        preset: preset.name,
        options,
        created: addCounts(shared.created, seeded.created),
        notices: [...shared.notices, ...seeded.notices],
        market: marketSettings(plan),
    };
}

function addCounts(a: BaseDataResult, b: BaseDataResult): BaseDataResult {
    const sum = { ...a };
    for (const key of Object.keys(b) as Array<keyof BaseDataResult>) {
        sum[key] += b[key];
    }
    return sum;
}

import { INestApplicationContext } from '@nestjs/common';
import { CreateRecordRegion } from '@vendure/common/lib/create-record';
import { ID } from '@vendure/common/lib/shared-types';
import { In } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';
import { idsAreEqual } from '../../common/utils';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Market, Store } from '../../entity';
import { SeedSentinelService } from '../../service/helpers/seed-sentinel/seed-sentinel.service';
import { MarketService } from '../../service/services/market.service';
import { FIRST_STORE_CODE } from '../../service/services/store.service';
import { VENDURE_VERSION } from '../../version';
import { addCounts, BaseDataResult, emptyBaseDataResult } from '../base-data/seed-base-data';

import { assertPartCanBeSeeded } from './empty-database';
import { MarketRegionResult, seedMarketRegion, seedSharedBaseData } from './market-region';
import { createSuperAdminContext } from './preset-context';
import { seedRegionsInvalidError } from './seed-errors';

/**
 * @description
 * What {@link seedRegions} did.
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export interface SeedRegionsResult {
    /** What was created for all regions together, with a count per entity. */
    created: BaseDataResult;
    /** What the caller should tell the user, without repeats. */
    notices: string[];
    /** The result of each region, in the order they were given. */
    regions: MarketRegionResult[];
}

/**
 * @description
 * Seeds the `regions` part of a database: the base data that all Markets share, then each region with
 * {@link seedMarketRegion}. The data and the `vendure.seed.regions` sentinel commit together, or
 * nothing is written.
 *
 * A region with a `marketCode` sets up the Market with that code, in whichever Store has it. When there
 * is none, the Market is created in the first Store. A region without a `marketCode` sets up the
 * default Market of the first Store. While that Market still has the code that a new install gives
 * it, it gets the code of its region, such as `eu` or `uk`, unless another region names that code.
 *
 * It refuses with a {@link SeedError}:
 *
 * - `core.preset-unknown` or `core.preset-invalid-option` when a region is wrong;
 * - `core.seed-regions-invalid` when there is no region, when two regions name the same Market, when
 *   several Stores have a Market with the code, or when the default Market of a Store would have no
 *   tax zone. No product can be created in such a Market;
 * - `core.seed-already-seeded` when the regions were seeded before;
 * - `core.seed-part-unfinished` when the work after the commit of the structure is not done;
 * - `core.seed-shop-not-empty` when the database already holds data, see {@link seedPack}.
 *
 * @example
 * ```ts
 * await seedRegions(app, [
 *     { preset: 'eu', options: { country: 'DE' }, countries: ['DE', 'FR'] },
 *     { marketCode: 'uk', preset: 'uk', options: {} },
 * ]);
 * ```
 *
 * @docsCategory import-export
 * @docsPage Presets
 * @since 4.0.0
 */
export async function seedRegions(
    app: INestApplicationContext,
    regions: CreateRecordRegion[],
): Promise<SeedRegionsResult> {
    if (!regions.length) {
        throw seedRegionsInvalidError('there is no region');
    }
    const connection = app.get(TransactionalConnection);
    const sentinels = app.get(SeedSentinelService);
    return connection.withTransaction(await createSuperAdminContext(app), async txCtx => {
        const seeded = await sentinels.getAll(txCtx);
        await assertPartCanBeSeeded(connection, txCtx, 'regions', seeded);

        const storeIds = await findStoreIds(connection, txCtx, regions);
        const contexts = new Map<string, RequestContext>();
        const parts: Array<{ created: BaseDataResult; notices: string[] }> = [];
        const results: MarketRegionResult[] = [];
        for (const [i, region] of regions.entries()) {
            const storeId = storeIds[i];
            let ctx = contexts.get(String(storeId));
            if (!ctx) {
                ctx = await createSuperAdminContext(app, { ctx: txCtx, store: storeId });
                contexts.set(String(storeId), ctx);
                const shared = await seedSharedBaseData(ctx, app);
                // The structure seeded the shared base data before, and reported the notices.
                parts.push(seeded.structure ? { ...shared, notices: [] } : shared);
            }
            const result = await seedMarketRegion(ctx, app, region);
            if (results.some(({ marketId }) => idsAreEqual(marketId, result.marketId))) {
                throw seedRegionsInvalidError(`two regions set up the Market "${result.marketCode}"`);
            }
            results.push(result);
        }
        await assertDefaultMarketsHaveTaxZone(connection, txCtx);
        await renameNewDefaultMarket(app, contexts, storeIds, regions, results);

        const now = new Date().toISOString();
        // A preset has no work after the commit, so the part is complete at once.
        await sentinels.set(txCtx, 'regions', {
            state: 'complete',
            source: { type: 'core', version: VENDURE_VERSION },
            regions,
            committedAt: now,
            completedAt: now,
        });
        const all = [...parts, ...results];
        return {
            created: all.reduce((sum, { created }) => addCounts(sum, created), emptyBaseDataResult()),
            notices: [...new Set(all.flatMap(({ notices }) => notices))],
            regions: results,
        };
    });
}

/**
 * Gives the default Market that a new install made the code of its region, which is the code that the
 * other regions of a project have. A customer of a storefront can see the code. The Market keeps its
 * code when another region, or another Market of its Store, has the new one.
 */
async function renameNewDefaultMarket(
    app: INestApplicationContext,
    contexts: Map<string, RequestContext>,
    storeIds: ID[],
    regions: CreateRecordRegion[],
    results: MarketRegionResult[],
): Promise<void> {
    const index = regions.findIndex(
        ({ marketCode }, i) => marketCode === undefined && results[i].marketCode === FIRST_STORE_CODE,
    );
    if (index === -1) {
        return;
    }
    const { preset, options } = regions[index];
    const code = preset === 'single-country' && options.country ? options.country.toLowerCase() : preset;
    const storeId = storeIds[index];
    const ctx = contexts.get(String(storeId));
    if (!ctx || regions.some(({ marketCode }) => marketCode === code)) {
        return;
    }
    const isTaken = await app
        .get(TransactionalConnection)
        .getRepository(ctx, Market)
        .exists({ where: { storeId, code } });
    if (isTaken) {
        return;
    }
    const marketService = app.get(MarketService);
    await marketService.update(ctx, { id: results[index].marketId, code });
    results[index] = { ...results[index], marketCode: code };
}

/** The Store of each region: the one with a Market of its code, and otherwise the first Store. */
async function findStoreIds(
    connection: TransactionalConnection,
    ctx: RequestContext,
    regions: CreateRecordRegion[],
): Promise<ID[]> {
    const [firstStore] = await connection
        .getRepository(ctx, Store)
        .find({ order: { createdAt: 'ASC', id: 'ASC' }, take: 1 });
    if (!firstStore) {
        throw new InternalServerError('Regions are seeded into a Store, but there is none');
    }
    const codes = regions.flatMap(({ marketCode }) => marketCode ?? []);
    const markets = await connection.getRepository(ctx, Market).find({ where: { code: In(codes) } });
    return regions.map(({ marketCode }) => {
        const [market, other] = markets.filter(({ code }) => code === marketCode);
        if (other) {
            throw seedRegionsInvalidError(`several Stores have a Market "${String(marketCode)}"`);
        }
        return market?.storeId ?? firstStore.id;
    });
}

async function assertDefaultMarketsHaveTaxZone(
    connection: TransactionalConnection,
    ctx: RequestContext,
): Promise<void> {
    const stores = await connection.getRepository(ctx, Store).find();
    const markets = await connection.getRepository(ctx, Market).find({
        where: { id: In(stores.flatMap(({ defaultMarketId }) => defaultMarketId ?? [])) },
        relations: { defaultTaxZone: true },
        order: { id: 'ASC' },
    });
    const codes = markets.filter(({ defaultTaxZone }) => !defaultTaxZone).map(({ code }) => `"${code}"`);
    if (codes.length) {
        throw seedRegionsInvalidError(
            `no region sets up the default Market ${codes.join(' or ')}, so no product could be created in it`,
        );
    }
}

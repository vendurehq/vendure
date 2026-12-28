import { ID } from '@vendure/common/lib/shared-types';
import { Market, SalesChannel, Store, TransactionalConnection } from '@vendure/core';
import { In } from 'typeorm';

import { ScenarioContext, ScenarioStoreSummary } from '../types';

export async function summarizeStores(
    scenario: ScenarioContext,
    storeIds?: ID[],
): Promise<ScenarioStoreSummary[]> {
    const connection = scenario.app.get(TransactionalConnection);
    const stores = await connection.getRepository(scenario.globalCtx, Store).find({
        where: storeIds?.length ? { id: In(storeIds) } : {},
        relations: { pool: true },
        order: { id: 'ASC' },
    });

    const summaries: ScenarioStoreSummary[] = [];
    for (const store of stores) {
        const markets = await connection.getRepository(scenario.globalCtx, Market).find({
            where: { storeId: store.id },
            order: { id: 'ASC' },
        });
        const salesChannels = await connection.getRepository(scenario.globalCtx, SalesChannel).find({
            where: { storeId: store.id },
            relations: { allowedMarkets: true },
            order: { id: 'ASC' },
        });
        summaries.push({
            id: store.id,
            code: store.code,
            poolCode: store.pool.code,
            globalCatalog: store.globalCatalog,
            markets: markets.map(m => ({
                code: m.code,
                currencyCode: m.currencyCode,
                pricesIncludeTax: m.pricesIncludeTax,
            })),
            salesChannels: salesChannels.map(sc => ({
                code: sc.code,
                token: sc.token,
                allowedMarkets: sc.allowedMarkets.map(m => m.code),
            })),
        });
    }
    return summaries;
}

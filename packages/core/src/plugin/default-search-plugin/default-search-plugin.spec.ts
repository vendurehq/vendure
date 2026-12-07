import { describe, expect, it, vi } from 'vitest';

import { TaxRate } from '../../entity/tax-rate/tax-rate.entity';

import { DefaultSearchPlugin } from './default-search-plugin';

// The module graph of PluginCommonModule needs a loaded config, which this test does without
vi.mock('../plugin-common.module', () => ({ PluginCommonModule: class {} }));

describe('DefaultSearchPlugin reindex on a TaxRate change', () => {
    async function reindexedChannels(ownerStoreId: number | null) {
        const channels = [1, 2, 3].map(id => ({ id, code: `c${id}` }));
        // Each Store's Market has the rate's Zone as its default tax Zone
        const markets = channels.map(c => ({
            id: c.id,
            storeId: c.id,
            defaultTaxZoneId: 5,
            taxCountryCode: null,
        }));
        const connection: any = {
            getRepository: (_ctx: unknown, entityType: { name: string }) => ({
                find: (options?: { where?: { storeId?: number } }) =>
                    Promise.resolve(
                        entityType.name === 'Market'
                            ? markets.filter(
                                  m => options?.where?.storeId == null || m.storeId === options.where.storeId,
                              )
                            : channels,
                    ),
            }),
        };
        const reindex = vi.fn();
        const requestContextService: any = { forChannel: (_ctx: unknown, c: unknown) => Promise.resolve(c) };
        const plugin = new DefaultSearchPlugin(
            {} as any,
            connection,
            { reindex } as any,
            {} as any,
            {} as any,
            requestContextService,
            {} as any,
        );
        const entity = new TaxRate({ zoneId: 5, ownerStoreId });
        await (plugin as any).reindexChannelsAffectedBy({ ctx: {}, entity });
        return reindex.mock.calls.map(([channel]) => channel.id);
    }

    it('reindexes every targeted Channel for a global rate', async () => {
        expect(await reindexedChannels(null)).toEqual([1, 2, 3]);
    });

    it('reindexes only the owner Channel for a Store-owned rate', async () => {
        expect(await reindexedChannels(2)).toEqual([2]);
    });
});

import { describe, expect, it, vi } from 'vitest';

import { DefaultSearchPlugin } from './default-search-plugin';
import { emptySearchIndexScope } from './indexer/search-index-scope';

// The module graph of PluginCommonModule needs a loaded config, which this test does without
vi.mock('../plugin-common.module', () => ({ PluginCommonModule: class {} }));

describe('DefaultSearchPlugin reindexStoresIn()', () => {
    it("reindexes the Channel of each Store which the scope's Markets and Stores name", async () => {
        const channels = [1, 2, 3, 4].map(id => ({ id, code: `c${id}` }));
        const connection: any = {
            getRepository: () => ({
                // The Channels with the ids of Stores 1 and 3
                find: () => Promise.resolve(channels.filter(c => [1, 3].includes(c.id))),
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
        );
        const scope = {
            ...emptySearchIndexScope(),
            stores: [3],
            markets: [
                { marketId: 11, storeId: 1, variants: 'all' as const },
                { marketId: 12, storeId: 1, variants: 'all' as const },
            ],
        };
        await (plugin as any).reindexStoresIn({}, scope, 'a test');
        expect(reindex.mock.calls.map(([channel]) => channel.id)).toEqual([1, 3]);
    });

    it('queries nothing for an empty scope', async () => {
        const find = vi.fn();
        const plugin = new DefaultSearchPlugin(
            {} as any,
            { getRepository: () => ({ find }) } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        await (plugin as any).reindexStoresIn({}, emptySearchIndexScope(), 'a test');
        expect(find).not.toHaveBeenCalled();
    });
});

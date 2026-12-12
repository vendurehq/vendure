import { Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DefaultSearchPlugin } from './default-search-plugin';
import { emptySearchIndexScope, SearchIndexScope } from './indexer/search-index-scope';

// The module graph of PluginCommonModule needs a loaded config, which this test does without
vi.mock('../plugin-common.module', () => ({ PluginCommonModule: class {} }));

describe('DefaultSearchPlugin indexScopeOf()', () => {
    let plugin: DefaultSearchPlugin | undefined;

    afterEach(() => {
        // Stops the timer of the window
        (plugin as any)?.scopes$.complete();
    });

    function setup() {
        const updateScope = vi.fn();
        plugin = new DefaultSearchPlugin(
            {} as any,
            {} as any,
            { updateScope } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        // The mapper reads the database, which this test does without
        vi.spyOn(plugin as any, 'scopeMapper').mockReturnValue({});
        (plugin as any).writeScopes();
        const events = new Subject<{ ctx: any; scope?: SearchIndexScope; fail?: boolean }>();
        (plugin as any).indexScopeOf(
            events,
            (_mapper: unknown, event: { scope?: SearchIndexScope; fail?: boolean }) => {
                if (event.fail) {
                    throw new Error('mapping failed');
                }
                return Promise.resolve(event.scope);
            },
            'a test change',
        );
        return { events, updateScope };
    }

    it('adds one job for the scopes of the events of a short window, in the context of the first', async () => {
        const { events, updateScope } = setup();
        const ctx = { id: 'first' };
        events.next({ ctx, scope: { ...emptySearchIndexScope(), stores: [3] } });
        events.next({ ctx: { id: 'second' }, scope: { ...emptySearchIndexScope(), stores: [4] } });
        await vi.waitFor(() => expect(updateScope).toHaveBeenCalledTimes(1));
        expect(updateScope.mock.calls[0][0]).toBe(ctx);
        expect(updateScope.mock.calls[0][1].stores).toEqual([3, 4]);
    });

    it('adds no job for an empty scope', async () => {
        const { events, updateScope } = setup();
        events.next({ ctx: {}, scope: emptySearchIndexScope() });
        await new Promise(resolve => setTimeout(resolve, 120));
        expect(updateScope).not.toHaveBeenCalled();
    });

    it('a mapping which fails is logged, and later events are still indexed', async () => {
        const { events, updateScope } = setup();
        events.next({ ctx: {}, fail: true });
        const scope = { ...emptySearchIndexScope(), stores: [4] };
        events.next({ ctx: {}, scope });
        await vi.waitFor(() => expect(updateScope).toHaveBeenCalledTimes(1));
        expect(updateScope.mock.calls[0][1].stores).toEqual(scope.stores);
    });
});

describe('DefaultSearchPlugin onApplicationBootstrap()', () => {
    it('checks whether the index is empty once the search strategy is ready', async () => {
        const order: string[] = [];
        const plugin = new DefaultSearchPlugin(
            { ofType: () => new Subject() } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        vi.spyOn(plugin as any, 'initSearchStrategy').mockImplementation(() => {
            order.push('initSearchStrategy');
            return Promise.resolve();
        });
        vi.spyOn(plugin as any, 'warnIfIndexIsEmpty').mockImplementation(() => {
            order.push('warnIfIndexIsEmpty');
            return Promise.resolve();
        });
        try {
            await plugin.onApplicationBootstrap();
        } finally {
            // Stops the timer of the window
            (plugin as any).scopes$.complete();
        }
        expect(order).toEqual(['initSearchStrategy', 'warnIfIndexIsEmpty']);
    });
});

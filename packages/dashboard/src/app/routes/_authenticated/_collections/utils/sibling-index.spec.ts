import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getIndexAmongAllSiblings } from './sibling-index.js';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query: mocks.query },
    WITHOUT_SCOPE_HEADERS: { all: 'stores' },
}));

type Row = { id: string; parentId: string; position: number; hidden?: boolean };
const row = (id: string, position: number, more: Partial<Row> = {}) => ({
    id,
    position,
    parentId: 'P',
    ...more,
});

describe('getIndexAmongAllSiblings', () => {
    /** All collections of the server, in no order. */
    let server: Row[];
    /** With one Store, the server uses it for a request without a scope too, and lists only its collections. */
    let hasOneStore: boolean;

    beforeEach(() => {
        hasOneStore = false;
        mocks.query.mockReset();
        mocks.query.mockImplementation(async (_document, variables, headers) => {
            const isListed = (r: Row) => !r.hidden || (headers.all && !hasOneStore);
            if (!variables.options) {
                const find = (id: string) => {
                    const found = server.find(r => r.id === id && isListed(r));
                    // `children` has the collections of all Stores, also with one Store
                    const children = server.filter(r => r.parentId === found?.parentId);
                    return found && { ...found, parent: { id: found.parentId, children } };
                };
                return { item: find(variables.itemId), neighbor: find(variables.neighborId) };
            }
            const { options } = variables;
            const { id, parentId, position } = options.filter;
            const items = server
                .filter(isListed)
                .filter(r => !id || id.in.includes(r.id))
                .filter(r => !parentId || r.parentId === parentId.eq)
                .filter(
                    r =>
                        !position ||
                        r.position < position.lt ||
                        r.position <= position.lte ||
                        r.position > position.gt,
                )
                .sort((a, b) => a.position - b.position);
            return { collections: { items: items.slice(0, options.take), totalItems: items.length } };
        });
    });

    /** Does what the server does with the index, and returns the rows that the Store lists. */
    function move(itemId: string, index: number) {
        const siblings = server.filter(r => r.parentId === 'P').sort((a, b) => a.position - b.position);
        const others = siblings.filter(r => r.id !== itemId);
        const item = server.find(r => r.id === itemId) as Row;
        const place = Math.min(index, others.length);
        return [...others.slice(0, place), item, ...others.slice(place)]
            .filter(r => !r.hidden)
            .map(r => r.id)
            .join('');
    }

    const getIndex = (
        place: { itemId: string; sourceParentId?: string; previousId?: string; nextId?: string },
        readsAllStores: boolean,
    ) =>
        getIndexAmongAllSiblings({
            sourceParentId: 'P',
            parentId: 'P',
            readsAllStores,
            requestHeaders: {},
            ...place,
        });

    describe.each([true, false])('when the page is out of date (reads all Stores: %s)', readsAllStores => {
        beforeEach(() => {
            server = [row('a', 0), row('b', 1), row('c', 2), row('q', 0, { parentId: 'Q' })];
        });
        const place = { itemId: 'a', previousId: 'b', nextId: 'c' };

        it('knows the index as long as nothing moved', async () => {
            expect(await getIndex(place, readsAllStores)).toBe(1);
        });

        it('does not use the position of a sibling that has another parent now', async () => {
            server[1] = row('b', 1, { parentId: 'Q' });
            expect(await getIndex(place, readsAllStores)).toBeUndefined();
        });

        it('does not take a collection from another parent than the page shows', async () => {
            server[0] = row('a', 1, { parentId: 'Q' });
            expect(await getIndex(place, readsAllStores)).toBeUndefined();
        });

        it('does not place a collection next to one that is gone', async () => {
            server.splice(1, 1);
            expect(await getIndex(place, readsAllStores)).toBeUndefined();
        });
    });

    describe('with access to all Stores', () => {
        beforeEach(() => {
            server = [
                row('x', 1, { hidden: true }),
                row('a', 2),
                row('b', 5),
                row('y', 6, { hidden: true }),
                row('c', 9),
                row('n', 1, { parentId: 'Q' }),
            ];
        });

        it.each([
            ['down', false],
            ['down, with one Store', true],
        ])('counts siblings that no list shows: %s', async (_, oneStore) => {
            hasOneStore = oneStore;
            const index = await getIndex({ itemId: 'a', previousId: 'b', nextId: 'c' }, true);
            expect(index).toBe(2);
            expect(move('a', index as number)).toBe('bac');
        });

        it('knows the index when the collections never moved, so that the positions start at 1', async () => {
            hasOneStore = true;
            server = [row('a', 1), row('b', 2), row('c', 3)];
            expect(await getIndex({ itemId: 'a', previousId: 'b', nextId: 'c' }, true)).toBe(1);
        });

        it('does not guess between two siblings with the same position', async () => {
            server = [row('a', 0), row('b', 1), row('c', 1)];
            expect(await getIndex({ itemId: 'a', previousId: 'b', nextId: 'c' }, true)).toBeUndefined();
        });

        it.each([
            ['down', { itemId: 'a', previousId: 'b', nextId: 'c' }, 'bac'],
            ['up', { itemId: 'c', previousId: 'a', nextId: 'b' }, 'acb'],
            ['to the end', { itemId: 'a', previousId: 'c' }, 'bca'],
            [
                'from another parent',
                { itemId: 'n', sourceParentId: 'Q', previousId: 'a', nextId: 'b' },
                'anbc',
            ],
            ['to the start of a later page', { itemId: 'n', sourceParentId: 'Q', nextId: 'c' }, 'abnc'],
        ])('counts the hidden siblings for a move %s', async (_, place, expected) => {
            expect(move(place.itemId, (await getIndex(place, true)) as number)).toBe(expected);
            expect(mocks.query).toHaveBeenCalledTimes(1);
        });
    });

    describe('without access to all Stores', () => {
        it('knows the index when the positions show that no sibling is hidden', async () => {
            server = [row('a', 0), row('b', 1), row('c', 2)];
            expect(await getIndex({ itemId: 'a', previousId: 'b', nextId: 'c' }, false)).toBe(1);
            expect(await getIndex({ itemId: 'c', previousId: 'a', nextId: 'b' }, false)).toBe(1);
        });

        it('knows the last place, also with hidden siblings', async () => {
            server = [row('x', 0, { hidden: true }), row('a', 1), row('b', 2), row('y', 3, { hidden: true })];
            const index = await getIndex({ itemId: 'a', previousId: 'b' }, false);
            expect(move('a', index as number)).toBe('ba');
        });

        it.each([
            ['hidden', [row('x', 0, { hidden: true }), row('a', 1), row('b', 2), row('c', 3)]],
            // The same positions as with a hidden sibling: the server starts to count at 1
            ['never moved', [row('a', 1), row('b', 2), row('c', 3)]],
            ['deleted', [row('a', 0), row('b', 2), row('c', 3)]],
            ['tied', [row('a', 0), row('x', 1, { hidden: true }), row('d', 0), row('b', 2), row('c', 3)]],
        ])('does not guess the index when siblings can be hidden: %s', async (_, rows) => {
            server = rows;
            expect(await getIndex({ itemId: 'a', previousId: 'b', nextId: 'c' }, false)).toBeUndefined();
        });

        it('does not guess when the sibling is not there any more', async () => {
            server = [row('a', 0)];
            expect(await getIndex({ itemId: 'a', previousId: 'b' }, false)).toBeUndefined();
        });
    });
});

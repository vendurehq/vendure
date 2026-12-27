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

    beforeEach(() => {
        mocks.query.mockReset();
        mocks.query.mockImplementation(async (_document, { options }, headers) => {
            const { id, parentId, position } = options.filter;
            const items = server
                .filter(r => headers.all || !r.hidden)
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
        place: { itemId: string; previousId?: string; nextId?: string },
        readsAllStores: boolean,
    ) => getIndexAmongAllSiblings({ parentId: 'P', readsAllStores, requestHeaders: {}, ...place });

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
            ['down', { itemId: 'a', previousId: 'b', nextId: 'c' }, 'bac'],
            ['up', { itemId: 'c', previousId: 'a', nextId: 'b' }, 'acb'],
            ['to the end', { itemId: 'a', previousId: 'c' }, 'bca'],
            ['from another parent', { itemId: 'n', previousId: 'a', nextId: 'b' }, 'anbc'],
            ['to the start of a later page', { itemId: 'n', nextId: 'c' }, 'abnc'],
        ])('counts the hidden siblings for a move %s', async (_, place, expected) => {
            expect(move(place.itemId, (await getIndex(place, true)) as number)).toBe(expected);
            // It counts them, and does not load them
            expect(mocks.query.mock.calls[1][1].options.take).toBe(1);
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

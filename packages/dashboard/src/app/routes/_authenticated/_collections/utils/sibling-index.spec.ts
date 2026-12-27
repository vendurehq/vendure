import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getServerIndex } from './sibling-index.js';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query: mocks.query },
    WITHOUT_SCOPE_HEADERS: { all: 'stores' },
}));

type Owner = 'A' | 'B' | 'GLOBAL' | null;
type Row = { id: string; owner: Owner; position: number; parentId: string };
type User = { storeId?: string; editsAllStores: boolean; readsAllStores: boolean };

const STORE_ADMIN: User = { storeId: 'A', editsAllStores: false, readsAllStores: false };
const GLOBAL_READER: User = { ...STORE_ADMIN, readsAllStores: true };
const GLOBAL_EDITOR: User = { ...STORE_ADMIN, editsAllStores: true };
const GLOBAL_ADMIN: User = { storeId: 'A', editsAllStores: true, readsAllStores: true };
const SELLER: User = { ...STORE_ADMIN, storeId: undefined };

/** All collections of the server, in no order. Store A does not list those of Store B. */
let server: Row[];
let parentOwner: Owner;

const toOwner = (owner: Owner) =>
    owner && (owner === 'GLOBAL' ? { kind: owner, storeId: null } : { kind: 'STORE', storeId: owner });
const byPosition = (a: Row, b: Row) => a.position - b.position;

/** `a:A0 h:B0` has a collection of Store A and one of Store B, both with the position 0. */
function parse(rows: string, parentId = 'P'): Row[] {
    return rows.split(' ').map(text => {
        const [, id, owner, position] = /^(\w+):(A|B|G|-)(\d+)$/.exec(text) as RegExpExecArray;
        const owners: Record<string, Owner> = { A: 'A', B: 'B', G: 'GLOBAL', '-': null };
        return { id, owner: owners[owner], position: Number(position), parentId };
    });
}

/** What Store A lists, in the order of the server. */
const visible = () => server.filter(r => r.parentId === 'P' && r.owner !== 'B').sort(byPosition);

/** Does what the server does: numbers all siblings again, but saves only what the user may edit. */
function save(user: User, itemId: string, index: number) {
    const others = server.filter(r => r.parentId === 'P' && r.id !== itemId).sort(byPosition);
    const item = server.find(r => r.id === itemId) as Row;
    others.splice(index, 0, item);
    others.forEach((r, position) => {
        if (r === item || user.editsAllStores || r.owner === user.storeId) {
            r.position = position;
        }
    });
    item.parentId = 'P';
}

/** Drops an item between two siblings of the page. Returns the visible order after it, or the refusal. */
async function drop(
    user: User,
    itemId: string,
    index: number,
    more: Partial<Parameters<typeof getServerIndex>[0]> = {},
) {
    const others = visible().filter(r => r.id !== itemId);
    const result = await getServerIndex({
        index,
        listsAllSiblings: false,
        isTied: false,
        itemId,
        sourceParentId: 'P',
        parentId: 'P',
        previousId: others[index - 1]?.id,
        nextId: others[index]?.id,
        requestHeaders: { store: 'A' },
        ...user,
        ...more,
    });
    if (typeof result !== 'number') {
        return result;
    }
    save(user, itemId, result);
    return visible()
        .map(r => r.id)
        .join('');
}

beforeEach(() => {
    parentOwner = 'GLOBAL';
    mocks.query.mockReset();
    mocks.query.mockImplementation(async (_document, { itemId, neighborId }, headers) => {
        const isRead = (r: Row) => headers.all || r.owner !== 'B';
        const find = (id: string) => {
            const found = server.find(r => r.id === id && isRead(r));
            const children = server
                .filter(r => r.parentId === found?.parentId && isRead(r))
                .sort(byPosition)
                .map(r => ({ ...r, owner: toOwner(r.owner) }));
            return found && { ...found, parent: { owner: toOwner(parentOwner), children } };
        };
        return { item: find(itemId), neighbor: find(neighborId) };
    });
});

describe('getServerIndex', () => {
    describe('for an administrator of one Store, under a parent that Stores share', () => {
        // The server saves each of these at another place, because it does not save every sibling
        it.each([
            ['a hidden sibling with the same position', 'a:A0 h:B0 b:A1 c:A2', 'a', 1],
            ['the same position, and a drop upwards', 'a:A0 h:B0 b:A1 c:A2', 'c', 1],
            ['no larger position, but a next sibling', 'a:A0 g:G2 b:A2', 'a', 1],
            ['the first place, before a sibling that is not saved', 'g:G0 a:A1 b:A2', 'b', 0],
            ['the last place, after a sibling that is not saved', 'a:A1 b:A2 g:G3', 'a', 2],
        ])('refuses %s', async (_, rows, itemId, index) => {
            server = parse(rows);
            expect(await drop(STORE_ADMIN, itemId, index)).toBe('unknown');
        });

        it.each([
            ['first', 'c', 0, 'cab'],
            ['last', 'a', 2, 'bca'],
        ])('allows the %s place when only hidden siblings are not saved', async (_, itemId, index, order) => {
            for (const rows of ['a:A0 h:B0 b:A1 c:A2', 'h:B1 a:A2 b:A3 c:A4', 'a:A1 b:A2 c:A3 h:B9']) {
                server = parse(rows);
                expect(await drop(STORE_ADMIN, itemId, index)).toBe(order);
            }
        });

        it('refuses the middle, because a sibling can be hidden there', async () => {
            server = parse('a:A0 b:A1 c:A2');
            expect(await drop(STORE_ADMIN, 'a', 1)).toBe('unknown');
        });

        it('refuses a sibling or a parent without owner information', async () => {
            server = parse('a:A0 b:-1');
            expect(await drop(STORE_ADMIN, 'a', 1)).toBe('unknown');
            parentOwner = null;
            server = parse('a:A0 b:A1 c:A2');
            expect(await drop(STORE_ADMIN, 'a', 1)).toBe('unknown');
        });

        it.each([
            ['after it', 'a:A0 b:A1 c:A2'],
            ['with the same position', 'a:A0 b:A1 c:A1'],
        ])('does not take the end of the loaded rows for the last place: a sibling %s', async (_, rows) => {
            server = parse(rows);
            // The page ends after b. Its rows are right, so a reload gives the same ones
            expect(await drop(STORE_ADMIN, 'a', 1, { nextId: undefined })).toBe('unknown');
        });

        it('takes the page for out of date when the sibling before the last place is gone', async () => {
            server = parse('a:A0 c:A2');
            expect(await drop(STORE_ADMIN, 'a', 1, { previousId: 'b' })).toBe('stale');
        });

        it('has the same limits with global read, which does not let the user save other siblings', async () => {
            server = parse('a:A1 b:A2 g:G3');
            expect(await drop(GLOBAL_READER, 'a', 2)).toBe('unknown');
            server = parse('a:A0 h:B0 b:A1 c:A2');
            expect(await drop(GLOBAL_READER, 'a', 1)).toBe('unknown');
            expect(await drop(GLOBAL_READER, 'a', 2)).toBe('bca');
        });
    });

    describe('under a parent of the own Store', () => {
        it.each([
            ['down', 'a', 1, 'bac'],
            ['up', 'c', 1, 'acb'],
            ['to the start', 'c', 0, 'cab'],
            ['to the end', 'a', 2, 'bca'],
        ])('allows every place, also when nothing moved before: %s', async (_, itemId, index, order) => {
            parentOwner = 'A';
            for (const user of [STORE_ADMIN, GLOBAL_READER, GLOBAL_EDITOR]) {
                for (const rows of ['a:A1 b:A2 c:A3', 'a:A0 b:A1 c:A2', 'a:A1 b:A4 c:A7']) {
                    server = parse(rows);
                    mocks.query.mockClear();
                    expect(await drop(user, itemId, index)).toBe(order);
                    // With global edit, the first place needs no sibling
                    const requests = user.editsAllStores && index === 0 ? 0 : 1;
                    expect(mocks.query).toHaveBeenCalledTimes(requests);
                }
            }
        });

        it('allows a collection from another parent', async () => {
            parentOwner = 'A';
            server = [...parse('a:A1 b:A2'), ...parse('n:A1', 'Q')];
            expect(await drop(STORE_ADMIN, 'n', 1, { sourceParentId: 'Q' })).toBe('anb');
        });

        it('is not the parent of another Store', async () => {
            parentOwner = 'B';
            server = parse('a:A0 b:A1 c:A2');
            expect(await drop(STORE_ADMIN, 'a', 1)).toBe('unknown');
        });
    });

    describe('with global edit', () => {
        it('counts all siblings when the user also reads all Stores', async () => {
            server = [...parse('x:B1 a:A2 g:G5 y:B6 c:A9'), ...parse('n:A1', 'Q')];
            expect(await drop(GLOBAL_ADMIN, 'a', 1)).toBe('gac');
            expect(await drop(GLOBAL_ADMIN, 'n', 1, { sourceParentId: 'Q' })).toBe('gnac');
            expect(await drop(GLOBAL_ADMIN, 'g', 3)).toBe('nacg');
            expect(mocks.query).toHaveBeenCalledTimes(3);
            expect(mocks.query.mock.calls.every(([, , headers]) => headers.all)).toBe(true);
        });

        it('does not use a filtered list as if it had all siblings', async () => {
            server = parse('h:B0 a:A1 g:G2 c:A3');
            expect(await drop(GLOBAL_EDITOR, 'a', 1)).toBe('unknown');
            // All siblings are saved, so the first and the last place are right next to any owner
            expect(await drop(GLOBAL_EDITOR, 'a', 2)).toBe('gca');
            expect(await drop(GLOBAL_EDITOR, 'a', 0)).toBe('agc');
            expect(mocks.query.mock.calls.every(([, , headers]) => headers.store === 'A')).toBe(true);
        });

        it('does not trust a page that says it lists all siblings without global read', async () => {
            const page = { listsAllSiblings: true };
            server = parse('h:B0 a:A1 g:G2 c:A3');
            expect(await drop(GLOBAL_EDITOR, 'a', 1, page)).toBe('unknown');
            expect(await drop(GLOBAL_EDITOR, 'a', 2, page)).toBe('gca');
            expect(mocks.query).toHaveBeenCalledTimes(2);
            expect(await drop(GLOBAL_EDITOR, 'a', 0, page)).toBe('agc');
            expect(mocks.query).toHaveBeenCalledTimes(2);
        });

        it('makes no request for the first place, or when the page lists all siblings', async () => {
            server = parse('a:A0 b:A1 g:G2');
            expect(await drop(GLOBAL_ADMIN, 'g', 0)).toBe('gab');
            expect(await drop(GLOBAL_ADMIN, 'g', 1, { listsAllSiblings: true })).toBe('agb');
            expect(mocks.query).not.toHaveBeenCalled();
        });

        it('does not guess between siblings with the same position', async () => {
            server = parse('a:A0 b:A1 c:A1');
            expect(await drop(GLOBAL_ADMIN, 'a', 1)).toBe('unknown');
            expect(await drop(GLOBAL_ADMIN, 'a', 1, { listsAllSiblings: true, isTied: true })).toBe(
                'unknown',
            );
            // c is the first row of its page, and b is on the page before
            const start = { previousId: undefined };
            expect(await drop(GLOBAL_ADMIN, 'a', 1, start)).toBe('unknown');
            expect(await drop(GLOBAL_ADMIN, 'a', 1, { ...start, listsAllSiblings: true })).toBe('unknown');
            // b is the last row of its page, and c is on the next page
            expect(await drop(GLOBAL_ADMIN, 'a', 1, { nextId: undefined })).toBe('unknown');
        });

        it('finds the place at the start of a later page', async () => {
            server = [...parse('a:A1 h:B2 b:A3'), ...parse('n:A1', 'Q')];
            const place = { sourceParentId: 'Q', previousId: undefined };
            expect(await drop(GLOBAL_ADMIN, 'n', 1, place)).toBe('anb');
        });
    });

    it.each([
        ['a Seller, who may edit no collections', SELLER],
        ['global read without a Store', { ...GLOBAL_READER, storeId: undefined }],
    ])('refuses without a request: %s', async (_, user) => {
        server = parse('a:A0 b:A1 c:A2');
        for (const index of [0, 1, 2]) {
            expect(await drop(user, 'a', index)).toBe('unknown');
            expect(await drop(user, 'a', index, { listsAllSiblings: true })).toBe('unknown');
        }
        expect(mocks.query).not.toHaveBeenCalled();
    });

    describe.each([
        ['all Stores', GLOBAL_ADMIN],
        ['the own Store', STORE_ADMIN],
    ])('when the page is out of date, for an administrator of %s', (_, user) => {
        const place = { previousId: 'b', nextId: 'c' };

        beforeEach(() => {
            parentOwner = 'A';
            server = [...parse('a:A0 b:A1 c:A2'), ...parse('q:A0', 'Q')];
        });

        it.each([
            ['the sibling has another parent now', () => (server[1].parentId = 'Q')],
            ['the collection has another parent now', () => (server[0].parentId = 'Q')],
            ['the sibling is gone', () => server.splice(1, 1)],
        ])('moves nothing when %s', async (__, change) => {
            change();
            expect(await drop(user, 'a', 1, place)).toBe('stale');
        });
    });
});

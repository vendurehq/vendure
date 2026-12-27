import { describe, expect, it } from 'vitest';

import { getDropPosition, type LoadMoreRow, withParent } from './collection-drop.js';

const crumb = (id: string) => ({ id, name: id, slug: id });
const row = (id: string, parentId: string, ancestors: string[] = [], childCount = 0) => ({
    id,
    parentId,
    breadcrumbs: ['root', ...ancestors, id].map(crumb),
    children: Array.from({ length: childCount }, (_, i) => ({ id: `${id}${i}` })),
});
const loadMore = (parentId: string, loaded: number, total: number): LoadMoreRow => ({
    _isLoadMore: true,
    _parentId: parentId,
    _loadedItems: loaded,
    _totalItems: total,
    id: `load-more-${parentId}`,
    breadcrumbs: [],
});

// Two parents with five children each, of which three are loaded
const rows = [
    row('A', 'root', [], 5),
    ...['A0', 'A1', 'A2'].map(id => row(id, 'A', ['A'])),
    loadMore('A', 3, 5),
    row('B', 'root', [], 5),
    ...['B0', 'B1', 'B2'].map(id => row(id, 'B', ['B'])),
    loadMore('B', 3, 5),
    row('C', 'root'),
];

function drop(id: string, overId: string, topLevelOffset = 0) {
    const item = rows.find(r => r.id === id) as ReturnType<typeof row>;
    return getDropPosition({
        item,
        target: rows.find(r => r.id === overId) as ReturnType<typeof row>,
        rows,
        expanded: { A: true, B: true },
        sourceParentId: item.parentId,
        topLevelOffset,
    });
}

describe('getDropPosition', () => {
    it.each([
        ['down in its parent', 'A0', 'A1', { parentId: 'A', index: 1, previousId: 'A1', nextId: 'A2' }],
        ['to the last loaded place in its parent', 'A0', 'A2', { parentId: 'A', index: 2, previousId: 'A2' }],
        [
            'after the last loaded child of another parent',
            'A0',
            'B2',
            { parentId: 'B', index: 3, previousId: 'B2' },
        ],
        [
            'between the children of another parent',
            'B0',
            'A1',
            { parentId: 'A', index: 1, previousId: 'A0', nextId: 'A1' },
        ],
        ['on an expanded parent', 'A0', 'B', { parentId: 'B', index: 0, nextId: 'B0' }],
    ])('puts a child that is dropped %s where the user sees it', (_, id, over, expected) => {
        expect(drop(id, over)).toEqual({ ...expected, isTied: false });
    });

    it('counts the top-level collections on the pages before', () => {
        expect(drop('C', 'A', 20)).toMatchObject({ parentId: 'root', index: 20, nextId: 'A' });
        expect(drop('A0', 'C', 20)).toMatchObject({ parentId: 'root', index: 23, previousId: 'C' });
        expect(drop('A0', 'A1', 20)).toMatchObject({ parentId: 'A', index: 1 });
    });
});

describe('withParent', () => {
    it('gives the row the breadcrumbs of its new place', () => {
        const child = rows[1] as ReturnType<typeof row>;
        expect(withParent(child, 'B', rows)).toMatchObject({
            parentId: 'B',
            breadcrumbs: [{ id: 'root' }, { id: 'B' }, { id: 'A0' }],
        });
        expect(withParent(child, 'root', rows).breadcrumbs.map(b => b.id)).toEqual(['root', 'A0']);
    });
});

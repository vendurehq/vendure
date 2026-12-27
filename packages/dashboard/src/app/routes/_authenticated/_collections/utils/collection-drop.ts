import {
    calculateDragTargetPosition,
    calculateSiblingIndex,
    getItemSiblings,
    type HierarchicalItem,
    type TargetPosition,
} from '@/vdb/components/data-table/data-table-utils.js';
import type { ExpandedState } from '@tanstack/react-table';

export type LoadMoreRow = {
    _isLoadMore: true;
    _parentId: string;
    _totalItems: number;
    _loadedItems: number;
    id: string;
    breadcrumbs: { id: string; name: string; slug: string }[];
};

export function isLoadMoreRow(row: object): row is LoadMoreRow {
    return '_isLoadMore' in row && row._isLoadMore === true;
}

/**
 * The parent and the index that a dropped row gets on the server. The index counts all siblings, but
 * the tree does not have all of them: a "Load more" row stands for the children after the loaded
 * ones, and `topLevelOffset` is the number of top-level collections on the pages before this one.
 * `target` is the row that the user dropped on. It is never a "Load more" row, which takes no drops.
 */
export function getDropPosition<T extends HierarchicalItem>({
    item,
    target,
    rows,
    expanded,
    sourceParentId,
    topLevelOffset,
}: {
    item: T;
    target: T;
    rows: Array<T | LoadMoreRow>;
    expanded: ExpandedState;
    sourceParentId: string;
    topLevelOffset: number;
}): { parentId: string; index: number } {
    const items = rows.filter((row): row is T => !isLoadMoreRow(row));
    const indices = { oldIndex: items.indexOf(item), newIndex: items.indexOf(target) };
    const position: TargetPosition = calculateDragTargetPosition({
        item,
        ...indices,
        items,
        sourceParentId,
        expanded,
    });
    const parentId = position.targetParentId;
    let index =
        parentId === sourceParentId
            ? calculateSiblingIndex({ item, ...indices, items, parentId })
            : position.adjustedIndex;

    if (rows.some(row => isLoadMoreRow(row) && row._parentId === parentId)) {
        // After the last loaded child is before the children that are not loaded
        const loaded = getItemSiblings(items, parentId).filter(({ id }) => id !== item.id);
        index = Math.min(index, loaded.length);
    }
    const isTopLevel = !items.some(({ id }) => id === parentId);
    return { parentId, index: isTopLevel ? index + topLevelOffset : index };
}

/** The moved row, with the parent and the breadcrumbs that it has after the move. */
export function withParent<
    T extends HierarchicalItem & { breadcrumbs: Array<{ id: string; name: string; slug: string }> },
>(item: T, parentId: string, rows: Array<T | LoadMoreRow>): T {
    const parent = rows.find((row): row is T => row.id === parentId && !isLoadMoreRow(row));
    return {
        ...item,
        parentId,
        breadcrumbs: [
            // A parent that is not in the tree is the root, which is the first breadcrumb of every row
            ...(parent?.breadcrumbs ?? item.breadcrumbs.slice(0, 1)),
            ...item.breadcrumbs.slice(-1),
        ],
    };
}

import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';

import { collectionPositionsDocument } from '../collections.graphql.js';

/** The server puts a collection with a larger index than its siblings last. This is the largest GraphQL Int. */
const LAST_INDEX = 2 ** 31 - 1;

/** The largest page that is read to find that no sibling is hidden. */
const MAX_PAGE_SIZE = 100;

/**
 * The index of a dropped collection among all its siblings. The server counts all of them, but a
 * Store or Seller lists only its own. The `position` of a sibling is not its index: it starts at 1,
 * and has gaps after a collection is deleted or moved away.
 *
 * With `readsAllStores`, the siblings are counted without the scope. Otherwise the index is known
 * only when the positions before it have no gap, or when the place is the last one. `undefined`
 * means that the index is not known, and that a move could put the collection in a wrong place.
 */
export async function getIndexAmongAllSiblings({
    itemId,
    parentId,
    previousId,
    nextId,
    readsAllStores,
    requestHeaders,
}: {
    itemId: string;
    parentId: string;
    /** The visible siblings around the place. At least one of them must be there. */
    previousId?: string;
    nextId?: string;
    readsAllStores: boolean;
    requestHeaders?: Record<string, string>;
}): Promise<number | undefined> {
    const list = async (filter: object, take: number) => {
        const { collections } = await api.query(
            collectionPositionsDocument,
            { options: { filter, take } },
            readsAllStores ? WITHOUT_SCOPE_HEADERS : requestHeaders,
        );
        return collections;
    };
    // Read again, because an earlier move can have changed the positions on the page
    const { items } = await list({ id: { in: [itemId, previousId ?? nextId] } }, 2);
    const item = items.find(({ id }) => id === itemId);
    const neighbor = items.find(({ id }) => id !== itemId);
    if (!item || !neighbor) {
        return undefined;
    }
    const isSibling = item.parentId === parentId;
    const isBefore = (position: number) =>
        previousId ? position <= neighbor.position : position < neighbor.position;
    const before = await list(
        {
            parentId: { eq: parentId },
            position: { [previousId ? 'lte' : 'lt']: neighbor.position },
        },
        readsAllStores ? 1 : MAX_PAGE_SIZE,
    );
    const index = before.totalItems - (isSibling && isBefore(item.position) ? 1 : 0);
    if (readsAllStores) {
        return index;
    }
    const hasNoGap =
        before.items.length === neighbor.position + (previousId ? 1 : 0) &&
        before.items.every(({ position }, i) => position === i);
    if (hasNoGap) {
        return index;
    }
    if (previousId) {
        const after = await list({ parentId: { eq: parentId }, position: { gt: neighbor.position } }, 1);
        if (after.totalItems === (isSibling && !isBefore(item.position) ? 1 : 0)) {
            return LAST_INDEX;
        }
    }
    return undefined;
}

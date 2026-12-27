import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';

import { collectionPositionsDocument, collectionSiblingsDocument } from '../collections.graphql.js';

/** The server puts a collection with a larger index than its siblings last. This is the largest GraphQL Int. */
const LAST_INDEX = 2 ** 31 - 1;

/** The largest page that is read to find that no sibling is hidden. */
const MAX_PAGE_SIZE = 100;

interface DropPlace {
    itemId: string;
    /** The parents of the collection on the page, before and after the drop. */
    sourceParentId: string;
    parentId: string;
    /** The visible siblings around the place. At least one of them must be there. */
    previousId?: string;
    nextId?: string;
}

/**
 * The index of a dropped collection among all its siblings. The server counts all of them, but a
 * Store or Seller lists only its own. The `position` of a sibling is not its index: new collections
 * start at 1, and a deleted collection leaves a gap. A move numbers the siblings again from 0.
 *
 * With `readsAllStores`, the index comes from all siblings. Otherwise it is known only when the
 * positions before it are 0, 1, 2 and so on, or when the place is the last one. `undefined` means
 * that the index is not known, or that a collection has another parent than the page shows. A move
 * could then put the collection in a wrong place.
 */
export function getIndexAmongAllSiblings({
    readsAllStores,
    requestHeaders,
    ...place
}: DropPlace & {
    readsAllStores: boolean;
    requestHeaders?: Record<string, string>;
}): Promise<number | undefined> {
    return readsAllStores ? getIndexFromAllSiblings(place) : getIndexFromPositions(place, requestHeaders);
}

/** The index to send for a drop at `index` of the visible siblings, or `undefined` when it is not known. */
export async function getServerIndex({
    index,
    listsAllSiblings,
    ...place
}: Parameters<typeof getIndexAmongAllSiblings>[0] & {
    index: number;
    listsAllSiblings: boolean;
}): Promise<number | undefined> {
    // No hidden sibling can be before the first place
    return index === 0 || listsAllSiblings ? index : getIndexAmongAllSiblings(place);
}

async function getIndexFromAllSiblings({
    itemId,
    sourceParentId,
    parentId,
    previousId,
    nextId,
}: DropPlace): Promise<number | undefined> {
    const neighborId = previousId ?? nextId;
    if (!neighborId) {
        return undefined;
    }
    // Not the list: with one Store, the server uses that Store for a request without a scope too, and
    // the list and its total leave out what is not in it. `children` has all of them.
    const { item, neighbor } = await api.query(
        collectionSiblingsDocument,
        { itemId, neighborId },
        WITHOUT_SCOPE_HEADERS,
    );
    if (item?.parentId !== sourceParentId || neighbor?.parentId !== parentId) {
        return undefined;
    }
    const siblings = (neighbor.parent?.children ?? []).filter(({ id }) => id !== itemId);
    const getPosition = (id?: string) => siblings.find(sibling => sibling.id === id)?.position;
    const position = getPosition(neighborId);
    const nextPosition = getPosition(nextId);
    if (position === undefined) {
        return undefined;
    }
    if (!previousId) {
        return siblings.filter(sibling => sibling.position < position).length;
    }
    // With the same position, the server can have them in any order
    if (nextPosition !== undefined && nextPosition <= position) {
        return undefined;
    }
    return siblings.filter(sibling => sibling.position <= position).length;
}

async function getIndexFromPositions(
    { itemId, sourceParentId, parentId, previousId, nextId }: DropPlace,
    requestHeaders?: Record<string, string>,
): Promise<number | undefined> {
    const list = async (filter: object, take: number) => {
        const { collections } = await api.query(
            collectionPositionsDocument,
            { options: { filter, take } },
            requestHeaders,
        );
        return collections;
    };
    // Read again, because an earlier move can have changed the positions on the page
    const { items } = await list({ id: { in: [itemId, previousId ?? nextId] } }, 2);
    const item = items.find(({ id }) => id === itemId);
    const neighbor = items.find(({ id }) => id !== itemId);
    if (item?.parentId !== sourceParentId || neighbor?.parentId !== parentId) {
        return undefined;
    }
    const isSibling = sourceParentId === parentId;
    const isBefore = previousId ? item.position <= neighbor.position : item.position < neighbor.position;
    const before = await list(
        {
            parentId: { eq: parentId },
            position: { [previousId ? 'lte' : 'lt']: neighbor.position },
        },
        MAX_PAGE_SIZE,
    );
    const hasNoGap =
        before.items.length === neighbor.position + (previousId ? 1 : 0) &&
        before.items.every(({ position }, i) => position === i);
    if (hasNoGap) {
        return before.items.length - (isSibling && isBefore ? 1 : 0);
    }
    if (previousId) {
        const after = await list({ parentId: { eq: parentId }, position: { gt: neighbor.position } }, 1);
        if (after.totalItems === (isSibling && !isBefore ? 1 : 0)) {
            return LAST_INDEX;
        }
    }
    return undefined;
}

import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';

import { collectionSiblingsDocument } from '../collections.graphql.js';

/** The server puts a collection with a larger index than its siblings last. This is the largest GraphQL Int. */
const LAST_INDEX = 2 ** 31 - 1;

/** What the server lets the user do with the siblings of a collection. */
export interface MoveAccess {
    /** The Store whose collections the user may edit. A Seller has none. */
    storeId?: string;
    /** A global role to edit collections, and one to read them. A user can have one without the other. */
    editsAllStores: boolean;
    readsAllStores: boolean;
}

interface Drop extends MoveAccess {
    /** The place among the siblings that the page can list. */
    index: number;
    listsAllSiblings: boolean;
    /** The siblings around the place have the same position, so the server can have them in another order. */
    isTied: boolean;
    itemId: string;
    /** The parents of the collection on the page, before and after the drop. */
    sourceParentId: string;
    parentId: string;
    /** The visible siblings around the place. */
    previousId?: string;
    nextId?: string;
    requestHeaders?: Record<string, string>;
}

type Sibling = { id: string; position: number };

/**
 * The index to send for a drop, or why there is none. `stale` means that the page can be out of date,
 * and `unknown` that the collection could get another place than the user dropped it at.
 *
 * The server counts all siblings, but a Store lists only its own and the global ones. It numbers all
 * of them again from 0, but saves only those that the user may edit. The others keep their position,
 * so they can then be at another place, or share a position. Thus:
 * - All siblings must be ones that the user may edit. The user does not see a wrong order of hidden ones.
 * - Then the first and the last place are right. Between two siblings, the index must count the hidden
 *   ones too. It does so when the user reads and edits all Stores, or when the parent belongs to the
 *   Store: all children of such a parent do too, and a Store always lists its own collections.
 */
export async function getServerIndex(drop: Drop): Promise<number | 'stale' | 'unknown'> {
    const { index, itemId, sourceParentId, parentId, previousId, nextId, storeId, editsAllStores } = drop;
    const hasAllSiblings = editsAllStores && drop.readsAllStores;
    // At the start of a later page, the sibling before the place is not loaded
    const isOrderKnown = hasAllSiblings && drop.listsAllSiblings && !drop.isTied && !(nextId && !previousId);
    if (editsAllStores && (index === 0 || isOrderKnown)) {
        return index;
    }
    const neighborId = previousId ?? nextId ?? (sourceParentId === parentId ? itemId : undefined);
    if (!neighborId || (!editsAllStores && !storeId)) {
        return 'unknown';
    }
    // Not the list: with one Store, the server uses that Store for a request without a scope too, and
    // the list and its total leave out what is not in it. `children` has all of them.
    const { item, neighbor } = await api.query(
        collectionSiblingsDocument,
        { itemId, neighborId },
        hasAllSiblings ? WITHOUT_SCOPE_HEADERS : drop.requestHeaders,
    );
    if (item?.parentId !== sourceParentId || neighbor?.parentId !== parentId || !neighbor.parent) {
        return 'stale';
    }
    const siblings = (neighbor.parent.children ?? []).filter(({ id }) => id !== itemId);
    if (!editsAllStores && !siblings.every(sibling => isOwnedBy(storeId, sibling))) {
        return 'unknown';
    }
    if (index === 0) {
        return 0;
    }
    if (hasAllSiblings || isOwnedBy(storeId, neighbor.parent)) {
        return getIndexAmong(siblings, previousId, nextId);
    }
    return nextId ? 'unknown' : getLastIndex(siblings, previousId);
}

/** Without owner information, a collection is not known to be one of the Store. */
function isOwnedBy(
    storeId: string | undefined,
    { owner }: { owner?: { kind: string; storeId?: string | null } | null },
) {
    return !!storeId && owner?.kind === 'STORE' && owner.storeId === storeId;
}

/** The index for the last place, unless another visible sibling is after it: the page can end before that one. */
function getLastIndex(siblings: Sibling[], previousId?: string) {
    const previous = siblings.find(({ id }) => id === previousId);
    if (!previous) {
        return 'stale';
    }
    const isLast = siblings.every(s => s === previous || s.position < previous.position);
    return isLast ? LAST_INDEX : 'unknown';
}

/** The `position` of a sibling is not its index: new ones start at 1, and a deleted one leaves a gap. */
function getIndexAmong(siblings: Sibling[], previousId?: string, nextId?: string) {
    const next = siblings.find(({ id }) => id === nextId);
    const neighbor = previousId ? siblings.find(({ id }) => id === previousId) : next;
    if (!neighbor) {
        return 'stale';
    }
    // At the start or the end of the loaded rows, a sibling with the same position can be on another page
    const isTied =
        previousId && next
            ? next.position <= neighbor.position
            : siblings.some(s => s !== neighbor && s.position === neighbor.position);
    if (isTied) {
        return 'unknown';
    }
    return siblings.filter(
        ({ position }) => position < neighbor.position || (previousId && position === neighbor.position),
    ).length;
}

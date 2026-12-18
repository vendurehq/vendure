import { Type } from '@vendure/common/lib/shared-types';

import { ActiveOrderStrategy } from '../order/active-order-strategy';

import { getStrategyChain } from './strategy-chain';

/**
 * The priorities of the entries that `addStrategyToList()` added. The data is kept on the entries
 * and not on the array, because `mergeConfig()` copies arrays.
 */
const listPriorities = new WeakMap<object, number>();

/**
 * Records that `removeStrategyFromList()` removed an entry class. It is a valid entry that does
 * nothing, so code that reads the list before core sorts it does not fail. Core takes the records
 * out of the list when it sorts it.
 */
export class RemovedStrategyListEntry implements ActiveOrderStrategy {
    readonly name: string;

    constructor(readonly removed: Type<unknown>) {
        this.name = `removed:${removed.name}`;
    }

    determineActiveOrder() {
        return Promise.resolve(undefined);
    }
}

export function toArray<S>(list: S | S[]): S[] {
    return Array.isArray(list) ? list : [list];
}

/**
 * Returns the priority of a list entry. An entry that `addStrategyToList()` did not add has
 * the priority 0.
 */
export function getListEntryPriority(entry: object): number {
    return listPriorities.get(entry) ?? 0;
}

/**
 * Returns the class that identifies a list entry. For a composed entry, this is the class of its
 * base strategy.
 */
export function getListEntryClass(entry: object): Type<unknown> {
    return (getStrategyChain(entry)?.base ?? entry).constructor as Type<unknown>;
}

export function setListEntryPriority(entry: object, priority: number) {
    listPriorities.set(entry, priority);
}

/**
 * Returns `true` if `addStrategyToList()` added the entry.
 */
export function hasListEntryPriority(entry: object): boolean {
    return listPriorities.has(entry);
}

/**
 * The classes that `removeStrategyFromList()` removed from a list that core has sorted. The sorted
 * list has no removal records, so that the code which reads the option finds only real entries.
 * The removals are kept here, so a second run of the `configuration` functions gives the same list.
 */
const removalsOfSortedLists = new WeakMap<object, Array<Type<unknown>>>();

/**
 * Returns the classes that `removeStrategyFromList()` removed from the list: those of its removal
 * records, and those of the list that it was sorted from.
 */
export function getRemovedListEntryClasses(list: object[]): Array<Type<unknown>> {
    const recorded = list
        .filter((e): e is RemovedStrategyListEntry => e instanceof RemovedStrategyListEntry)
        .map(e => e.removed);
    const sorted = removalsOfSortedLists.get(list) ?? [];
    return [...sorted, ...recorded.filter(c => !sorted.includes(c))];
}

/**
 * Gives the list `to`, which is made from the list `from`, the removals of `from`. Returns `to`.
 */
export function withRemovalsOf<S>(from: object[], to: S[]): S[] {
    const removed = removalsOfSortedLists.get(from);
    if (removed) {
        removalsOfSortedLists.set(to, removed);
    }
    return to;
}

/**
 * Returns the list with the removed entries and the removal records filtered out, sorted by
 * priority. The removals stay with the returned list, see `getRemovedListEntryClasses()`.
 */
export function sortStrategyList<S extends object>(list: S[]): S[] {
    const removed = getRemovedListEntryClasses(list);
    const entries = list
        .filter(e => !(e instanceof RemovedStrategyListEntry) && !removed.includes(getListEntryClass(e)))
        .sort((a, b) => getListEntryPriority(a) - getListEntryPriority(b));
    if (removed.length) {
        removalsOfSortedLists.set(entries, removed);
    }
    return entries;
}

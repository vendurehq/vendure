import { PriceList } from '../../../entity/price-list/price-list.entity';

/**
 * Splits the lists into those whose validity started and those whose validity ended in the window
 * after `since`, up to and including `now`. A list applies from `validFrom` and no longer applies
 * at `validUntil`, so both boundaries belong to the window which reaches them.
 *
 * @internal
 */
export function getValidityChanges<T extends Pick<PriceList, 'validFrom' | 'validUntil'>>(
    lists: T[],
    since: Date,
    now: Date,
): { started: T[]; ended: T[] } {
    const isInWindow = (date: Date | null) => date != null && date > since && date <= now;
    return {
        started: lists.filter(list => isInWindow(list.validFrom)),
        ended: lists.filter(list => isInWindow(list.validUntil)),
    };
}

import { useState } from 'react';

/**
 * Changes each time the prices of the variant load again after their first load on the page. The
 * price editor loads them again once it saved them, so the availability is checked again even
 * when the save of the variant itself fails. The first load changes nothing on the server, so it
 * does not count, and checks that are running then go on.
 */
export function usePricesRevision(entries: { dataUpdatedAt: number; isFetchedAfterMount: boolean }) {
    const [storedFirstLoad, setStoredFirstLoad] = useState<number>();
    const firstLoad = storedFirstLoad ?? (entries.isFetchedAfterMount ? entries.dataUpdatedAt : undefined);
    if (storedFirstLoad === undefined && firstLoad !== undefined) {
        setStoredFirstLoad(firstLoad);
    }
    return firstLoad === undefined || entries.dataUpdatedAt === firstLoad ? 0 : entries.dataUpdatedAt;
}

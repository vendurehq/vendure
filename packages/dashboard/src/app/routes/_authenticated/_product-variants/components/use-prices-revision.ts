import { useState } from 'react';

/**
 * Changes each time the prices of the variant load again after their first load on the page. The
 * price editor loads them again after each save, also after one that saved only some prices, or
 * whose variant save then failed. The page's own save count misses those, so this is the one
 * signal for saved prices, and the save count is the one for the variant. The first load changes
 * nothing on the server, so it does not count, and checks that are running then go on.
 */
export function usePricesRevision(entries: { dataUpdatedAt: number; isFetchedAfterMount: boolean }) {
    const [storedFirstLoad, setStoredFirstLoad] = useState<number>();
    const firstLoad = storedFirstLoad ?? (entries.isFetchedAfterMount ? entries.dataUpdatedAt : undefined);
    if (storedFirstLoad === undefined && firstLoad !== undefined) {
        setStoredFirstLoad(firstLoad);
    }
    return firstLoad === undefined || entries.dataUpdatedAt === firstLoad ? 0 : entries.dataUpdatedAt;
}

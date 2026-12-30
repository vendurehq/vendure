export interface ListingStockLevel {
    stockLocationId: string;
    stockOnHand: number;
    stockAllocated: number;
}

export interface ListingStockRow {
    key: string;
    /** Undefined for a Seller whose locations the user cannot read: the server then uses its only one. */
    stockLocationId?: string;
    name?: string;
    stockOnHand: number;
    stockAllocated: number;
}

/** A row for each location of the Seller, or for each with stock when `locations` has not all of them. */
export function getStockRows(
    levels: ListingStockLevel[],
    locations: Array<{ id: string; name: string }>,
    allOfSeller = true,
): ListingStockRow[] {
    const named = levels.map(level => ({
        key: level.stockLocationId,
        name: locations.find(location => location.id === level.stockLocationId)?.name,
        stockLocationId: level.stockLocationId,
        stockOnHand: level.stockOnHand,
        stockAllocated: level.stockAllocated,
    }));
    const empty = (allOfSeller ? locations : [])
        .filter(location => !levels.some(level => level.stockLocationId === location.id))
        .map(({ id, name }) => ({
            key: id,
            name,
            stockLocationId: id,
            stockOnHand: 0,
            stockAllocated: 0,
        }));
    const rows = [...named, ...empty];
    return rows.length ? rows : [{ key: 'only', stockOnHand: 0, stockAllocated: 0 }];
}

/** The inputs of `setListingStock` for the rows with another, valid number. */
export function getChangedStock(rows: ListingStockRow[], values: Record<string, string>) {
    return rows.flatMap(row => {
        const value = values[row.key];
        const stockOnHand = Number(value);
        if (!value?.trim() || !Number.isInteger(stockOnHand) || stockOnHand < 0) {
            return [];
        }
        return stockOnHand === row.stockOnHand ? [] : [{ stockLocationId: row.stockLocationId, stockOnHand }];
    });
}

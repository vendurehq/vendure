/**
 * The stock settings of a new Store: the column defaults of `Store.trackInventory` and
 * `Store.outOfStockThreshold`, and the settings of a context without a Store.
 */
export const STORE_STOCK_DEFAULTS = {
    trackInventory: true,
    outOfStockThreshold: 0,
} as const;

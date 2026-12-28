import {
    getSaleableStock,
    resolveEffectiveStockSettings,
    type EffectiveStockSettingsInput,
} from './stock-settings.js';

/** The stock settings of a Store, which a variant takes when it has none of its own. */
export interface StockStore {
    id: string;
    code: string;
    trackInventory: boolean;
    outOfStockThreshold: number;
}

export type VariantStockSettings = Pick<
    EffectiveStockSettingsInput,
    'trackInventory' | 'useStoreOutOfStockThreshold' | 'outOfStockThreshold'
>;

export interface StockLevelValues {
    stockOnHand?: number | null;
    stockAllocated: number;
    trackInventory: VariantStockSettings['trackInventory'];
}

/** The Stores that get the same value, and that value. */
export interface StoreValue<T> {
    value: T;
    stores: StockStore[];
}

/** Groups the Stores by a value. The value of the most Stores comes first. */
export function groupStoresByValue<T>(stores: StockStore[], getValue: (store: StockStore) => T) {
    const groups = new Map<T, StoreValue<T>>();
    for (const store of stores) {
        const value = getValue(store);
        const group = groups.get(value) ?? { value, stores: [] };
        group.stores.push(store);
        groups.set(value, group);
    }
    return [...groups.values()].sort((a, b) => b.stores.length - a.stores.length);
}

/** The value all Stores share, or undefined when they differ or there is none. */
export function getSharedValue<T>(stores: StockStore[], getValue: (store: StockStore) => T) {
    const groups = groupStoresByValue(stores, getValue);
    return groups.length === 1 ? groups[0].value : undefined;
}

/** Whether a Store tracks the inventory of the variant, before a stock level overrides it. */
export function tracksVariant(settings: Pick<VariantStockSettings, 'trackInventory'>, store: StockStore) {
    return settings.trackInventory === 'INHERIT' ? store.trackInventory : settings.trackInventory === 'TRUE';
}

/** The lowest and the highest number of the Stores, or undefined when no Store has one. */
export function getSaleableRange(saleable: Array<StoreValue<number | null | undefined>>) {
    const numbers = saleable.flatMap(({ value }) => (value == null ? [] : [value]));
    return numbers.length ? { lowest: Math.min(...numbers), highest: Math.max(...numbers) } : undefined;
}

/**
 * What each Store can still sell from a stock level: `null` for a Store that does not track it. The
 * Stores differ when the variant takes the threshold or the tracking of its Store.
 */
export function getSaleableByStore(
    level: StockLevelValues,
    settings: VariantStockSettings,
    stores: StockStore[],
): Array<StoreValue<number | null | undefined>> {
    return groupStoresByValue(stores, store => {
        const { effectiveThreshold, effectiveTrackInventory } = resolveEffectiveStockSettings({
            ...settings,
            storeTrackInventory: store.trackInventory,
            storeOutOfStockThreshold: store.outOfStockThreshold,
        });
        return getSaleableStock({
            stockOnHand: level.stockOnHand,
            stockAllocated: level.stockAllocated,
            threshold: effectiveThreshold,
            tracked:
                level.trackInventory === 'INHERIT'
                    ? effectiveTrackInventory
                    : level.trackInventory === 'TRUE',
        });
    });
}

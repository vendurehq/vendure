export type TrackInventorySetting = 'INHERIT' | 'TRUE' | 'FALSE';

export interface EffectiveStockSettingsInput {
    /** The variant's `trackInventory` value ("INHERIT" defers to the active Channel). */
    trackInventory: TrackInventorySetting;
    /** Whether the variant uses the active Channel's out-of-stock threshold instead of its own. */
    useGlobalOutOfStockThreshold: boolean;
    /** The variant's own stored threshold, preserved even while the Channel switch is on. */
    outOfStockThreshold: number | null | undefined;
    /** The active Channel's `trackInventory`; undefined until the query loads. */
    channelTrackInventory: boolean | null | undefined;
    /** The active Channel's `outOfStockThreshold`; undefined until the query loads. */
    channelOutOfStockThreshold: number | null | undefined;
}

export interface EffectiveStockSettings {
    /** The value an INHERIT variant takes from the active Channel, or undefined until loaded. */
    inheritedTrackInventory: boolean | undefined;
    /**
     * Whether inventory is tracked for this variant by default, resolving INHERIT against the
     * Channel. Individual stock levels can still override it.
     */
    effectiveTrackInventory: boolean | undefined;
    /** The threshold value to show in the input: the Channel's value while inheriting, else the variant's own. */
    displayedThreshold: number;
    /** Whether the threshold input is disabled because the variant inherits the Channel's value. */
    thresholdDisabled: boolean;
    /**
     * The threshold that applies to the variant: the Channel's while inheriting, else the
     * variant's own. Undefined while the Channel's value is still loading.
     */
    effectiveThreshold: number | undefined;
}

/**
 * Resolves the effective stock settings displayed on the variant detail page from the
 * variant's own flags plus the Channel settings. Both the track-inventory select
 * label and the out-of-stock threshold input consume this single source so they can never
 * disagree about what the inherited value actually is.
 */
export function resolveEffectiveStockSettings(input: EffectiveStockSettingsInput): EffectiveStockSettings {
    const inheritedTrackInventory = input.channelTrackInventory ?? undefined;
    const effectiveTrackInventory =
        input.trackInventory === 'INHERIT' ? inheritedTrackInventory : input.trackInventory === 'TRUE';
    return {
        inheritedTrackInventory,
        effectiveTrackInventory,
        displayedThreshold: input.useGlobalOutOfStockThreshold
            ? (input.channelOutOfStockThreshold ?? 0)
            : (input.outOfStockThreshold ?? 0),
        thresholdDisabled: input.useGlobalOutOfStockThreshold,
        effectiveThreshold: input.useGlobalOutOfStockThreshold
            ? (input.channelOutOfStockThreshold ?? undefined)
            : Number.isFinite(input.outOfStockThreshold)
              ? (input.outOfStockThreshold as number)
              : 0,
    };
}

export interface SaleableStockInput {
    stockOnHand: number | null | undefined;
    stockAllocated: number;
    /** The threshold from `effectiveThreshold`; undefined while it loads. */
    threshold: number | undefined;
    /** Whether inventory is tracked at the location; undefined while it loads. */
    tracked: boolean | undefined;
}

/**
 * The units of a stock level that can still be sold: on hand, minus allocated, minus the
 * out-of-stock threshold. `null` when the location does not track inventory, as there is no
 * limit then. Undefined while the Channel's settings that decide it are still loading.
 */
export function getSaleableStock(input: SaleableStockInput): number | null | undefined {
    if (input.tracked === false) {
        return null;
    }
    if (input.tracked === undefined || input.threshold === undefined) {
        return undefined;
    }
    return (input.stockOnHand ?? 0) - input.stockAllocated - input.threshold;
}

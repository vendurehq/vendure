interface PriceDrafts {
    isDirty: boolean;
    /** Writes the changed prices. False when any of them is not saved. */
    save(variantDirty: boolean): Promise<boolean>;
}

/**
 * Saves the variant page: the prices first, each through its own list, then the variant.
 *
 * - The variant saves only after every price write is confirmed.
 * - A save of prices only ends with `onPricesSaved`.
 * - `pricesSaved` is set when the prices were saved and the variant is still to save. The
 *   variant's error toast reads it. It stays set on a retry, which has no price changes to
 *   send, until the page clears it after the variant saves.
 */
export async function savePricesThenVariant({
    prices,
    variantDirty,
    validate,
    pricesSaved,
    onPricesSaved,
    saveVariant,
}: {
    prices: PriceDrafts;
    variantDirty: boolean;
    validate: () => Promise<boolean>;
    pricesSaved: { current: boolean };
    onPricesSaved: () => void;
    saveVariant: () => unknown;
}) {
    if (prices.isDirty) {
        if (!(await validate()) || !(await prices.save(variantDirty))) {
            return;
        }
        pricesSaved.current = variantDirty;
        if (!variantDirty) {
            onPricesSaved();
            return;
        }
    }
    await saveVariant();
}

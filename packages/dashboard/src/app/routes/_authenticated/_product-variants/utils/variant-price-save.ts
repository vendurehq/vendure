interface PriceDrafts {
    isDirty: boolean;
    /** Writes the changed prices. False when any of them is not saved. */
    save(othersDirty: boolean): Promise<boolean>;
}

interface StoreFieldDrafts {
    isDirty: boolean;
    /** Writes the changed values, one request per Store. False when any Store is not saved. */
    save(): Promise<boolean>;
}

/**
 * Saves the variant page: the prices first, each through its own list, then the Store-scoped custom
 * fields, each through its own Store, then the variant.
 *
 * - Each step starts only after the one before it is confirmed. What a failed step could save stays
 *   saved, and the rest stays on the page.
 * - A save without variant changes ends with `onDraftsSaved`.
 * - `pricesSaved` is set when the prices were saved and the variant is still to save. The
 *   variant's error toast reads it. It stays set on a retry, which has no price changes to
 *   send, until the page clears it after the variant saves.
 */
export async function savePricesThenVariant({
    prices,
    storeFields,
    variantDirty,
    validate,
    pricesSaved,
    onDraftsSaved,
    onStoreFieldsFailed,
    saveVariant,
}: {
    prices: PriceDrafts;
    storeFields: StoreFieldDrafts;
    variantDirty: boolean;
    validate: () => Promise<boolean>;
    pricesSaved: { current: boolean };
    onDraftsSaved: () => void;
    onStoreFieldsFailed: () => void;
    saveVariant: () => unknown;
}) {
    if (prices.isDirty || storeFields.isDirty) {
        if (!(await validate())) {
            return;
        }
        if (prices.isDirty) {
            if (!(await prices.save(variantDirty || storeFields.isDirty))) {
                return;
            }
            pricesSaved.current = variantDirty;
        }
        if (storeFields.isDirty && !(await storeFields.save())) {
            onStoreFieldsFailed();
            return;
        }
        if (!variantDirty) {
            onDraftsSaved();
            return;
        }
    }
    await saveVariant();
}

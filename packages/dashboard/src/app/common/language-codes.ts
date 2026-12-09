/**
 * The available language codes sent to the server, or `undefined` when none are selected.
 *
 * Leaving out an empty list lets the server use the default language alone, as opposed to `[]`,
 * which would be saved as no available languages at all. A non-empty list gets the default added,
 * because `CreateStoreInput` is passed on to the Store's Channel, which does not add the default
 * language to the available languages. MarketService adds it itself, so for a Market this only
 * keeps the form in line with what the server saves.
 */
export function withDefaultLanguage<T extends string>(
    available: readonly T[] | null | undefined,
    defaultCode: T | null | undefined,
): T[] | undefined {
    if (!available?.length) {
        return undefined;
    }
    return [...new Set(defaultCode ? [...available, defaultCode] : available)];
}

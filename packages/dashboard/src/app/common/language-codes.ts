/**
 * The available language codes sent to the server, or `undefined` when none are selected.
 *
 * Leaving out an empty list lets the server use the default language alone, as opposed to `[]`,
 * which would be saved as no available languages at all. A non-empty list gets the default added,
 * because the server does not check that the default is among the available languages.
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

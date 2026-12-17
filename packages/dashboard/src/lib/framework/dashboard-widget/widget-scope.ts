/**
 * The `placeholderData` of a widget query: the data on screen stays while the query loads again,
 * as for another date range, but not when Home shows another Store. Its figures would show in the
 * new Store's currency until the new ones arrive.
 *
 * `localScopeKey` is the `queryKey` of `useLocalScope()`, which the widget's query key contains.
 */
export function keepDataOfSameStore(localScopeKey: string | undefined) {
    return <TData>(
        previousData: TData | undefined,
        previousQuery: { queryKey: readonly unknown[] } | undefined,
    ): TData | undefined => (previousQuery?.queryKey.includes(localScopeKey) ? previousData : undefined);
}

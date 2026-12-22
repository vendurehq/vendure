export function requireItem<T>(item: T | null | undefined): T {
    if (item == null) {
        throw new Error('Expected an item');
    }
    return item;
}

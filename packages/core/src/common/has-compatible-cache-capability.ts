/**
 * A guarded capability may be inherited only while its coordinated methods are
 * inherited from the same level or an ancestor. Overriding those methods requires
 * an explicit capability override to confirm the shared storage contract.
 * Inspect descriptors rather than bound method identities so instrumentation
 * proxies and unchanged subclasses remain supported.
 *
 * @internal
 */
export function hasCompatibleCacheCapability(
    strategy: object,
    capability: string,
    coordinatedMethods: readonly string[],
): boolean {
    for (let owner: object | null = strategy; owner; owner = Object.getPrototypeOf(owner)) {
        const descriptor = Object.getOwnPropertyDescriptor(owner, capability);
        if (descriptor) {
            return typeof descriptor.value === 'function';
        }
        if (coordinatedMethods.some(method => Object.prototype.hasOwnProperty.call(owner, method))) {
            return false;
        }
    }
    return false;
}

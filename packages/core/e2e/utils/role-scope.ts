/**
 * The scope of a role assignment, as the Admin API `OwnerInput` takes it and the `Owner` type
 * returns it. The Store of a Channel has the Channel's id.
 */
export const globalScope = { kind: 'GLOBAL', storeId: null, sellerId: null } as const;

export function storeScope(storeId: string) {
    return { kind: 'STORE', storeId, sellerId: null } as const;
}

export function sellerScope(sellerId: string) {
    return { kind: 'SELLER', storeId: null, sellerId } as const;
}

export type TestScope = typeof globalScope | ReturnType<typeof storeScope> | ReturnType<typeof sellerScope>;

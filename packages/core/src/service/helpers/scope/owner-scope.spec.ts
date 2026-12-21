import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { FacetValue } from '../../../entity/facet-value/facet-value.entity';
import { Facet } from '../../../entity/facet/facet.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';

import {
    getFacetValuesHiddenFromContext,
    getReadScope,
    isReadableOwned,
    toOwnerColumns,
} from './owner-scope';

const storeA = new Store({ id: '2', code: 'store-a' });

function context(options: { seller?: boolean; store?: Store; isGlobal?: boolean }) {
    return new RequestContext({
        apiType: 'admin',
        ...(options.store ? { store: options.store } : {}),
        ...(options.seller ? { seller: new Seller({ id: '7', name: 'Seller 7' }) } : {}),
        isGlobal: options.isGlobal,
        isAuthorized: true,
        authorizedAsOwnerOnly: false,
    });
}

const sellerOwned = { ownerStoreId: null, ownerSellerId: '7' };
const otherSellerOwned = { ownerStoreId: null, ownerSellerId: '8' };
const storeOwned = { ownerStoreId: '2', ownerSellerId: null };
const globalOwned = { ownerStoreId: null, ownerSellerId: null };

describe('owner scope in a Seller context', () => {
    it('reads only the Seller as owner, also with a Store', () => {
        for (const ctx of [context({ seller: true }), context({ seller: true, store: storeA })]) {
            expect(getReadScope(ctx).owners).toEqual([{ kind: 'seller', sellerId: '7' }]);
            expect(isReadableOwned(ctx, sellerOwned)).toBe(true);
            expect(isReadableOwned(ctx, otherSellerOwned)).toBe(false);
            expect(isReadableOwned(ctx, storeOwned)).toBe(false);
            expect(isReadableOwned(ctx, globalOwned)).toBe(false);
        }
    });

    it('reads the global Facets and FacetValues too, but not those of a Store', () => {
        const owned = (type: typeof Facet | typeof FacetValue, owner: Partial<Facet>) =>
            Object.assign(new type(), owner);
        for (const ctx of [context({ seller: true }), context({ seller: true, store: storeA })]) {
            for (const type of [Facet, FacetValue]) {
                expect(isReadableOwned(ctx, owned(type, globalOwned))).toBe(true);
                expect(isReadableOwned(ctx, owned(type, storeOwned))).toBe(false);
                expect(isReadableOwned(ctx, owned(type, otherSellerOwned))).toBe(false);
                // The list filters read the same owners as the single reads
                expect(getReadScope(ctx).ownersOf(type)).toEqual([
                    { kind: 'seller', sellerId: '7' },
                    { kind: 'global' },
                ]);
            }
            expect(getReadScope(ctx).ownersOf(Store)).toEqual(getReadScope(ctx).owners);
        }
    });

    it('hides from a Seller the FacetValues of a Store', () => {
        const value = (owner: Partial<FacetValue>) => Object.assign(new FacetValue(), owner);
        const global = value(globalOwned);
        const ofStore = value(storeOwned);
        for (const ctx of [context({ seller: true }), context({ seller: true, store: storeA })]) {
            expect(getFacetValuesHiddenFromContext(ctx, [global, ofStore])).toEqual([ofStore]);
        }
    });

    it('gives the scoped helpers no Store without one, rather than the default Store', () => {
        expect(getReadScope(context({ seller: true })).storeId).toBeUndefined();
        expect(getReadScope(context({ seller: true, store: storeA })).storeId).toBe('2');
    });

    it('keeps the Store and global owners outside a Seller context', () => {
        const ctx = context({ store: storeA });
        expect(getReadScope(ctx).owners).toEqual([{ kind: 'global' }, { kind: 'store', storeId: '2' }]);
        expect(isReadableOwned(ctx, storeOwned)).toBe(true);
        expect(isReadableOwned(ctx, sellerOwned)).toBe(false);
        expect(getReadScope(ctx).storeId).toBe('2');
        expect(getReadScope(context({ isGlobal: true })).owners).toBeUndefined();
    });
});

describe('getReadScope()', () => {
    const shopContext = (store?: Store) =>
        new RequestContext({
            apiType: 'shop',
            ...(store ? { store } : {}),
            isGlobal: true,
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        });

    it('reads everything in a global admin context without a Store', () => {
        const scope = getReadScope(context({ isGlobal: true }));
        expect(scope.readsEverything).toBe(true);
        expect(scope.owners).toBeUndefined();
        expect(scope.filterStoreId).toBeUndefined();
        expect(scope.catalogStoreId).toBeUndefined();
        expect(() => scope.storeId).toThrow();
    });

    it('keeps the Store of a global admin context for catalog reads only', () => {
        const scope = getReadScope(context({ isGlobal: true, store: storeA }));
        expect(scope.readsEverything).toBe(true);
        expect(scope.storeId).toBe('2');
        expect(scope.filterStoreId).toBeUndefined();
        expect(scope.catalogStoreId).toBe('2');
    });

    it('limits a Store context to its Store', () => {
        const scope = getReadScope(context({ store: storeA }));
        expect(scope.readsEverything).toBe(false);
        expect(scope.filterStoreId).toBe('2');
        expect(scope.catalogStoreId).toBe('2');
    });

    it('limits a global Shop API context to its Store', () => {
        const scope = getReadScope(shopContext(storeA));
        expect(scope.readsEverything).toBe(false);
        expect(scope.owners).toEqual([{ kind: 'global' }, { kind: 'store', storeId: '2' }]);
        expect(scope.filterStoreId).toBe('2');
        expect(() => getReadScope(shopContext()).filterStoreId).toThrow();
    });

    it('gives a Seller context without a Store no Store id, rather than throwing', () => {
        const scope = getReadScope(context({ seller: true }));
        expect(scope.filterStoreId).toBeUndefined();
        expect(scope.catalogStoreId).toBeUndefined();
    });
});

describe('toOwnerColumns()', () => {
    it('gives the columns of each owner kind', () => {
        expect(toOwnerColumns({ kind: 'global' })).toEqual({ ownerStoreId: null, ownerSellerId: null });
        expect(toOwnerColumns({ kind: 'store', storeId: '2' })).toEqual({
            ownerStoreId: '2',
            ownerSellerId: null,
        });
        expect(toOwnerColumns({ kind: 'seller', sellerId: '7' })).toEqual({
            ownerStoreId: null,
            ownerSellerId: '7',
        });
    });

    it('throws for an owner without a known kind, rather than giving a global owner', () => {
        expect(() => toOwnerColumns({ storeId: '2' } as any)).toThrow('Unknown owner kind');
    });
});

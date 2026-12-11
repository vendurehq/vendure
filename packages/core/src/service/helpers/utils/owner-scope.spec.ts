import { LanguageCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { Channel } from '../../../entity/channel/channel.entity';
import { FacetValue } from '../../../entity/facet-value/facet-value.entity';
import { Facet } from '../../../entity/facet/facet.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';

import {
    canEditOwned,
    getAdminReadChannelId,
    getFacetValuesHiddenFromContext,
    getReadableOwners,
    getStoreIdOfRead,
    isReadableOwned,
} from './owner-scope';

const channel = new Channel({ id: '1', code: '__default_channel__', defaultLanguageCode: LanguageCode.en });
const channelA = new Channel({ id: '2', code: 'store-a', defaultLanguageCode: LanguageCode.en });
// A Store has the id of the Channel it mirrors
const storeA = new Store({ id: '2', code: 'store-a' });

function context(options: { seller?: boolean; store?: Store; isGlobal?: boolean }) {
    return new RequestContext({
        apiType: 'admin',
        channel: options.store ? channelA : channel,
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
            expect(getReadableOwners(ctx)).toEqual([{ kind: 'seller', sellerId: '7' }]);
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
            }
        }
    });

    it('hides from a Seller the FacetValues of a Store, whatever their Channels', () => {
        const value = (owner: Partial<FacetValue>, channelIds: string[]) =>
            Object.assign(new FacetValue(), owner, { channels: channelIds.map(id => ({ id })) });
        const global = value(globalOwned, ['1']);
        const ofStore = value(storeOwned, ['2']);
        for (const ctx of [context({ seller: true }), context({ seller: true, store: storeA })]) {
            expect(getFacetValuesHiddenFromContext(ctx, [global, ofStore])).toEqual([ofStore]);
        }
    });

    it('edits only the Seller own entities, also in a Store it names', () => {
        const ctx = context({ seller: true, store: storeA });
        expect(canEditOwned(ctx, sellerOwned)).toBe(true);
        expect(canEditOwned(ctx, storeOwned)).toBe(false);
        expect(canEditOwned(ctx, globalOwned)).toBe(false);
    });

    it('gives the scoped helpers no Store without one, rather than the default Store', () => {
        expect(getStoreIdOfRead(context({ seller: true }))).toBeUndefined();
        expect(getStoreIdOfRead(context({ seller: true, store: storeA }))).toBe('2');
        expect(getAdminReadChannelId(context({ seller: true }))).toBeUndefined();
    });

    it('keeps the Store and global owners outside a Seller context', () => {
        const ctx = context({ store: storeA });
        expect(getReadableOwners(ctx)).toEqual([{ kind: 'global' }, { kind: 'store', storeId: '2' }]);
        expect(isReadableOwned(ctx, storeOwned)).toBe(true);
        expect(isReadableOwned(ctx, sellerOwned)).toBe(false);
        expect(getStoreIdOfRead(ctx)).toBe('2');
        expect(getReadableOwners(context({ isGlobal: true }))).toBeUndefined();
    });
});

import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { Channel } from '../channel/channel.entity';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';

import { getAssignmentScopeId, requireAssignmentScopeId } from './assignment-scope-id';

describe('assignment-scope-id', () => {
    const defaultChannel = new Channel({ id: 1, code: DEFAULT_CHANNEL_CODE });
    const storeChannel = new Channel({ id: 2, code: 'store-b' });
    const storeB = new Store({ id: 2, code: 'store-b' });

    const storeCtx = () =>
        new RequestContext({
            apiType: 'admin',
            channel: storeChannel,
            store: storeB,
            isGlobal: false,
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        });

    const globalWithoutStoreCtx = () =>
        new RequestContext({
            apiType: 'admin',
            channel: defaultChannel,
            isGlobal: true,
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        });

    const sellerWithoutStoreCtx = () =>
        new RequestContext({
            apiType: 'admin',
            channel: defaultChannel,
            seller: new Seller({ id: 5, name: 'Acme' }),
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        });

    describe('getAssignmentScopeId()', () => {
        it('returns the Store id when ctx.store is set', () => {
            expect(getAssignmentScopeId(storeCtx())).toBe(2);
        });

        it('returns undefined in a global context without a Store even when ctx.channelId is 1', () => {
            const ctx = globalWithoutStoreCtx();
            expect(ctx.channelId).toBe(1);
            expect(ctx.store).toBeUndefined();
            expect(getAssignmentScopeId(ctx)).toBeUndefined();
        });

        it('returns undefined in a Seller context without a Store', () => {
            const ctx = sellerWithoutStoreCtx();
            expect(ctx.channelId).toBe(1);
            expect(getAssignmentScopeId(ctx)).toBeUndefined();
        });

        it('returns undefined for RequestContext.empty()', () => {
            expect(getAssignmentScopeId(RequestContext.empty())).toBeUndefined();
        });
    });

    describe('requireAssignmentScopeId()', () => {
        it('returns the Store id when ctx.store is set', () => {
            const ctx = storeCtx();
            expect(requireAssignmentScopeId(ctx, 'Product')).toBe(2);
            expect(requireAssignmentScopeId(ctx, 'Order')).toBe(2);
        });

        it('throws error.request-context-global-without-store in a global context without a Store', () => {
            const ctx = globalWithoutStoreCtx();
            expect(() => requireAssignmentScopeId(ctx, 'Product')).toThrow(
                'error.request-context-global-without-store',
            );
            expect(() => requireAssignmentScopeId(ctx, 'Order')).toThrow(
                'error.request-context-global-without-store',
            );
        });

        it('throws error.request-context-seller-without-store in a Seller context without a Store', () => {
            const ctx = sellerWithoutStoreCtx();
            expect(() => requireAssignmentScopeId(ctx, 'Order')).toThrow(
                'error.request-context-seller-without-store',
            );
        });

        it('throws for RequestContext.empty()', () => {
            const ctx = RequestContext.empty();
            expect(() => requireAssignmentScopeId(ctx, 'Order')).toThrow(
                'The Store-scoped custom fields of Order are read and written for a Store, but the RequestContext has no Channel',
            );
        });
    });
});

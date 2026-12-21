import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import {
    CACHED_SESSION_USER_SHAPE_VERSION,
    CachedSession,
    CachedSessionUser,
} from '../../config/session-cache/session-cache-strategy';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { Store } from '../../entity/store/store.entity';
import { MutableRequestContext } from '../../plugin/default-search-plugin/indexer/mutable-request-context';

import { RequestContext, SerializedRequestContext } from './request-context';
import { runWithRequestId } from './request-id';

describe('RequestContext', () => {
    describe('requestId', () => {
        it('is the current request ID when the context is created', () => {
            const ctx = runWithRequestId('req-1', () => createRequestContext());
            expect(ctx.requestId).toBe('req-1');
        });

        it('is undefined for a context created outside a request', () => {
            expect(createRequestContext().requestId).toBeUndefined();
        });

        it('is kept by serialize() and deserialize()', () => {
            const serialized = runWithRequestId('req-1', () => createRequestContext()).serialize();
            expect(serialized._requestId).toBe('req-1');
            expect(RequestContext.deserialize(serialized).requestId).toBe('req-1');
        });

        it('is kept by copy()', () => {
            const ctx = runWithRequestId('req-1', () => createRequestContext());
            expect(ctx.copy().requestId).toBe('req-1');
        });
    });

    describe('serialize/deserialize', () => {
        let serializedCtx: SerializedRequestContext;
        let original: RequestContext;

        beforeAll(() => {
            original = createRequestContext();
            serializedCtx = original.serialize();
        });

        it('apiType', () => {
            const result = RequestContext.deserialize(serializedCtx);
            expect(result.apiType).toBe(original.apiType);
        });

        it('storeId', () => {
            const result = RequestContext.deserialize(serializedCtx);
            expect(result.storeId).toBe(original.storeId);
        });

        it('languageCode', () => {
            const result = RequestContext.deserialize(serializedCtx);
            expect(result.languageCode).toBe(original.languageCode);
        });

        it('acceptedLanguageCodes', () => {
            const result = RequestContext.deserialize(serializedCtx);
            expect(result.acceptedLanguageCodes).toEqual(original.acceptedLanguageCodes);
        });

        it('acceptedLanguageCodes absent from a payload serialized before the field existed', () => {
            const { _acceptedLanguageCodes, ...withoutField } = serializedCtx;
            const result = RequestContext.deserialize(withoutField);
            expect(result.acceptedLanguageCodes).toEqual([]);
        });

        it('activeUserId', () => {
            const result = RequestContext.deserialize(serializedCtx);
            expect(result.activeUserId).toBe(original.activeUserId);
        });

        it('isAuthorized', () => {
            const result = RequestContext.deserialize(serializedCtx);
            expect(result.serialize()._isAuthorized).toBe(original.serialize()._isAuthorized);
        });

        it('authorizedAsOwnerOnly', () => {
            const result = RequestContext.deserialize(serializedCtx);
            expect(result.authorizedAsOwnerOnly).toBe(original.authorizedAsOwnerOnly);
        });

        it('currencyCode', () => {
            const result = RequestContext.deserialize(serializedCtx);
            expect(result.currencyCode).toBe(original.currencyCode);
        });

        it('session (without token)', () => {
            const result = RequestContext.deserialize(serializedCtx);
            // The session token is intentionally not serialized, so the deserialized session
            // matches the original minus its token.
            const { token, ...sessionWithoutToken } = original.session as CachedSession;
            expect(result.session).toEqual(sessionWithoutToken);
        });

        // The raw request object (and therefore all HTTP headers) and the session token must
        // never be written into the serialized context, which is persisted (e.g. in job data).
        it('does not serialize the session token', () => {
            expect((serializedCtx as any)._session.token).toBeUndefined();
        });

        it('does not serialize the raw request or its headers', () => {
            const requestContext = createRequestContext({
                headers: {
                    authorization: 'Bearer super-secret-token',
                    cookie: 'session=super-secret-cookie',
                },
            });

            const serialized = requestContext.serialize();
            const asJson = JSON.stringify(serialized);

            expect((serialized as any)._req).toBeUndefined();
            expect(asJson).not.toContain('super-secret-token');
            expect(asJson).not.toContain('super-secret-cookie');
        });

        // The serialized shape is an allowlist, so that a field added to RequestContext in
        // future is not persisted into job data without a deliberate decision.
        it('serializes only the allowlisted fields', () => {
            // The original has no SalesChannel, so it is given here
            const market = new Market({
                id: '5',
                storeId: original.storeId,
                code: 'eu',
                currencyCode: CurrencyCode.EUR,
            });
            const salesChannel = new SalesChannel({ id: '6', storeId: original.storeId, code: 'web' });
            const withMarket = original.copy({ store: original.store, market, salesChannel });
            expect(Object.keys(withMarket.serialize()).sort()).toEqual([
                '_acceptedLanguageCodes',
                '_apiType',
                '_authorizedAsOwnerOnly',
                '_currencyCode',
                '_isAuthorized',
                '_isGlobal',
                '_languageCode',
                '_market',
                '_salesChannel',
                '_session',
                '_store',
            ]);
        });

        // The same holds one level down. CachedSession is where the session token lived, so a
        // secret added to it or to its user later must not reach job data by default.
        it('serializes only the allowlisted session fields', () => {
            const session = {
                cacheExpiry: Number.MAX_SAFE_INTEGER,
                expires: new Date(),
                id: '1234',
                token: '2d37187e9e8fc47807fe4f58ca',
                activeOrderId: '123',
                activeStoreId: '995859',
                activeMarketId: '4',
                activeSalesChannelId: '5',
                authenticationStrategy: 'native',
                refreshToken: 'not-a-cached-session-field',
                user: {
                    id: '8833774',
                    identifier: 'user',
                    verified: true,
                    shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
                    globalPermissions: [],
                    storePermissions: [],
                    sellerPermissions: [],
                    mfaSecret: 'not-a-cached-session-user-field',
                },
            };
            const serialized = createRequestContext(undefined, session).serialize();

            expect(Object.keys(serialized._session).sort()).toEqual([
                'activeMarketId',
                'activeOrderId',
                'activeSalesChannelId',
                'activeStoreId',
                'authenticationStrategy',
                'cacheExpiry',
                'expires',
                'id',
                'user',
            ]);
            expect(Object.keys(serialized._session.user).sort()).toEqual([
                'globalPermissions',
                'id',
                'identifier',
                'sellerPermissions',
                'shapeVersion',
                'storePermissions',
                'verified',
            ]);
        });

        // https://github.com/vendurehq/vendure/issues/864
        // The Express request holds circular references. serialize() must not walk it.
        it('serialize request context with circular refs', () => {
            const cyclic: any = {};
            const cyclic1: any = {
                prop: cyclic,
            };
            cyclic.prop = cyclic1;

            const requestContext = createRequestContext({
                simple: 'foo',
                arr: [1, 2, 3],
                cycle: cyclic,
                cycleArr: [cyclic, cyclic],
            });

            expect(() => requestContext.serialize()).not.toThrow();
            expect((requestContext.serialize() as any)._req).toBeUndefined();
        });

        // Job.ensureDataIsSerializable() prefers toJSON() over walking the instance, so a
        // RequestContext passed straight into job data must serialize the same way.
        it('JSON.stringify uses serialize()', () => {
            const requestContext = createRequestContext({
                headers: {
                    authorization: 'Bearer super-secret-token',
                    cookie: 'session=super-secret-cookie',
                },
            });

            const asJson = JSON.stringify(requestContext);

            expect(JSON.parse(asJson)).toEqual(requestContext.serialize());
            expect(asJson).not.toContain('super-secret-token');
            expect(asJson).not.toContain('super-secret-cookie');
            expect(asJson).not.toContain('2d37187e9e8fc47807fe4f58ca');
        });
    });

    // Job data written before GHSA-32jm-mf7r-7qw5 was fixed still holds `_req` and a session
    // token. Both deserializers must accept it and must not carry either through.
    describe('deserialize a context serialized before the fix', () => {
        const legacySerializedCtx = {
            _apiType: 'admin',
            _channel: { id: '995859', code: '__default_channel__' },
            _languageCode: LanguageCode.en,
            _isAuthorized: true,
            _authorizedAsOwnerOnly: false,
            _currencyCode: CurrencyCode.EUR,
            _session: {
                id: '1234',
                token: 'legacy-session-token',
                expires: new Date().toISOString(),
                activeOrderId: '123',
                user: {
                    id: '8833774',
                    identifier: 'user',
                    verified: true,
                    channelPermissions: [
                        { id: '995859', token: 'ch-token', code: 'default', permissions: [] },
                    ],
                },
            },
            _req: { headers: { authorization: 'Bearer legacy-session-token' } },
        } as unknown as SerializedRequestContext;

        for (const [name, deserialize] of [
            ['RequestContext', (input: SerializedRequestContext) => RequestContext.deserialize(input)],
            [
                'MutableRequestContext',
                (input: SerializedRequestContext) => MutableRequestContext.deserialize(input),
            ],
        ] as const) {
            it(`${name} deserializes it without a request or a token`, () => {
                const result = deserialize(legacySerializedCtx);

                expect(result.req).toBeUndefined();
                expect(result.session?.token).toBeUndefined();
                expect(result.activeUserId).toBe('8833774');
                expect(result.session?.activeOrderId).toBe('123');
                // Each Channel entry becomes the entry of the Store with the id of the Channel
                expect(result.session?.user).toEqual({
                    id: '8833774',
                    identifier: 'user',
                    verified: true,
                    shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
                    globalPermissions: [],
                    storePermissions: [{ storeId: '995859', permissions: [] }],
                    sellerPermissions: [],
                });
                expect(result.storeId).toBe('995859');
                expect(result.languageCode).toBe(LanguageCode.en);
            });
        }

        // Before v4.0 the default Channel saw everything, so its entry grants global permissions
        it('turns the default Channel entry into global permissions', () => {
            const result = RequestContext.deserialize({
                ...legacySerializedCtx,
                _session: {
                    ...legacySerializedCtx._session,
                    user: {
                        id: '8833774',
                        identifier: 'user',
                        verified: true,
                        channelPermissions: [
                            {
                                id: '1',
                                token: 'default-token',
                                code: '__default_channel__',
                                permissions: [Permission.ReadCatalog, Permission.UpdateGlobalSettings],
                            },
                            {
                                id: '2',
                                token: 'other-token',
                                code: 'other',
                                permissions: [Permission.ReadOrder],
                            },
                        ],
                    },
                },
            } as unknown as SerializedRequestContext);

            expect(result.session?.user).toEqual({
                id: '8833774',
                identifier: 'user',
                verified: true,
                shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
                globalPermissions: [Permission.ReadCatalog, Permission.UpdateGlobalSettings],
                storePermissions: [{ storeId: '2', permissions: [Permission.ReadOrder] }],
                sellerPermissions: [],
            });
            expect(result.userHasPermissions([Permission.UpdateGlobalSettings], { kind: 'global' })).toBe(
                true,
            );
            expect(result.userHasPermissions([Permission.ReadOrder], { kind: 'store', storeId: '2' })).toBe(
                true,
            );
            expect(result.userHasPermissions([Permission.ReadOrder], { kind: 'store', storeId: '1' })).toBe(
                false,
            );
        });
    });

    describe('copy', () => {
        let original: RequestContext;

        beforeAll(() => {
            original = createRequestContext();
        });

        it('is a RequestContext instance', () => {
            const copy = original.copy();
            expect(copy instanceof RequestContext).toBe(true);
        });

        it('is not identical to original', () => {
            const copy = original.copy();
            expect(copy === original).toBe(false);
        });

        it('getters work', () => {
            const copy = original.copy();

            expect(copy.apiType).toEqual(original.apiType);
            expect(copy.storeId).toEqual(original.storeId);
            expect(copy.languageCode).toEqual(original.languageCode);
            expect(copy.acceptedLanguageCodes).toEqual(original.acceptedLanguageCodes);
            expect(copy.activeUserId).toEqual(original.activeUserId);
            expect(copy.serialize()._isAuthorized).toEqual(original.serialize()._isAuthorized);
            expect(copy.authorizedAsOwnerOnly).toEqual(original.authorizedAsOwnerOnly);
            expect(copy.store).toEqual(original.store);
            expect(copy.session).toEqual(original.session);
        });

        it('mutating copy leaves original intact', () => {
            const copy = original.copy();
            (copy as any).foo = 'bar';

            expect((copy as any).foo).toBe('bar');
            expect((original as any).foo).toBeUndefined();
        });

        it('mutating deep property affects both', () => {
            const copy = original.copy();
            Object.assign(copy.store ?? {}, { code: 'changed' });

            expect(copy.store?.code).toBe('changed');
            expect(original.store?.code).toBe('changed');
        });
    });

    describe('userHasPermissions', () => {
        it('returns false when no session', () => {
            const ctx = createRequestContextWithPermissions([], false);
            expect(ctx.userHasPermissions([Permission.ReadProduct])).toBe(false);
        });

        it('returns false when user has no permissions on channel', () => {
            const ctx = createRequestContextWithPermissions([]);
            expect(ctx.userHasPermissions([Permission.ReadProduct])).toBe(false);
        });

        it('returns true if user has ANY of the permissions (OR logic)', () => {
            const ctx = createRequestContextWithPermissions([Permission.ReadProduct]);
            expect(ctx.userHasPermissions([Permission.ReadProduct, Permission.UpdateProduct])).toBe(true);
        });

        it('returns false if user has none of the permissions', () => {
            const ctx = createRequestContextWithPermissions([Permission.ReadOrder]);
            expect(ctx.userHasPermissions([Permission.ReadProduct, Permission.UpdateProduct])).toBe(false);
        });

        it('returns true for single permission match', () => {
            const ctx = createRequestContextWithPermissions([
                Permission.ReadProduct,
                Permission.UpdateProduct,
            ]);
            expect(ctx.userHasPermissions([Permission.ReadProduct])).toBe(true);
        });

        it('returns true via globalPermissions with no permissions on the channel', () => {
            const ctx = createRequestContextWithPermissions([], true, [Permission.ReadProduct]);
            expect(ctx.userHasPermissions([Permission.ReadProduct])).toBe(true);
        });

        it('returns false when neither channel nor global permissions match', () => {
            const ctx = createRequestContextWithPermissions([Permission.ReadOrder], true, [
                Permission.ReadCustomer,
            ]);
            expect(ctx.userHasPermissions([Permission.ReadProduct])).toBe(false);
        });

        it('checks the given channel instead of the active channel', () => {
            const ctx = createRequestContextWithPermissions([], true, undefined, [Permission.ReadProduct]);
            expect(ctx.userHasPermissions([Permission.ReadProduct])).toBe(false);
            expect(
                ctx.userHasPermissions([Permission.ReadProduct], {
                    kind: 'store',
                    storeId: OTHER_CHANNEL_ID,
                }),
            ).toBe(true);
        });

        it('returns false when user has no permissions on the given channel', () => {
            const ctx = createRequestContextWithPermissions([Permission.ReadProduct]);
            expect(
                ctx.userHasPermissions([Permission.ReadProduct], {
                    kind: 'store',
                    storeId: OTHER_CHANNEL_ID,
                }),
            ).toBe(false);
        });

        it('applies globalPermissions on the given channel', () => {
            const ctx = createRequestContextWithPermissions([], true, [Permission.SuperAdmin]);
            expect(
                ctx.userHasPermissions([Permission.SuperAdmin], { kind: 'store', storeId: OTHER_CHANNEL_ID }),
            ).toBe(true);
        });
    });

    describe('userHasAllPermissions', () => {
        it('returns false when no session', () => {
            const ctx = createRequestContextWithPermissions([], false);
            expect(ctx.userHasAllPermissions([Permission.ReadProduct])).toBe(false);
        });

        it('returns false when user has no permissions on channel', () => {
            const ctx = createRequestContextWithPermissions([]);
            expect(ctx.userHasAllPermissions([Permission.ReadProduct])).toBe(false);
        });

        it('returns true if user has ALL of the permissions (AND logic)', () => {
            const ctx = createRequestContextWithPermissions([
                Permission.ReadProduct,
                Permission.UpdateProduct,
            ]);
            expect(ctx.userHasAllPermissions([Permission.ReadProduct, Permission.UpdateProduct])).toBe(true);
        });

        it('returns false if user is missing any permission', () => {
            const ctx = createRequestContextWithPermissions([Permission.ReadProduct]);
            expect(ctx.userHasAllPermissions([Permission.ReadProduct, Permission.UpdateProduct])).toBe(false);
        });

        it('returns true for empty permissions array', () => {
            const ctx = createRequestContextWithPermissions([Permission.ReadProduct]);
            expect(ctx.userHasAllPermissions([])).toBe(true);
        });

        it('returns true for single permission match', () => {
            const ctx = createRequestContextWithPermissions([
                Permission.ReadProduct,
                Permission.UpdateProduct,
            ]);
            expect(ctx.userHasAllPermissions([Permission.ReadProduct])).toBe(true);
        });

        it('returns true when permissions are split across channel and global', () => {
            const ctx = createRequestContextWithPermissions([Permission.ReadProduct], true, [
                Permission.UpdateProduct,
            ]);
            expect(ctx.userHasAllPermissions([Permission.ReadProduct, Permission.UpdateProduct])).toBe(true);
        });

        it('returns true via globalPermissions alone with no permissions on the channel', () => {
            const ctx = createRequestContextWithPermissions([], true, [
                Permission.ReadProduct,
                Permission.UpdateProduct,
            ]);
            expect(ctx.userHasAllPermissions([Permission.ReadProduct, Permission.UpdateProduct])).toBe(true);
        });

        it('returns false when globalPermissions are missing a required permission', () => {
            const ctx = createRequestContextWithPermissions([], true, [Permission.ReadProduct]);
            expect(ctx.userHasAllPermissions([Permission.ReadProduct, Permission.UpdateProduct])).toBe(false);
        });

        it('checks the given channel instead of the active channel', () => {
            const ctx = createRequestContextWithPermissions([], true, undefined, [
                Permission.ReadProduct,
                Permission.UpdateProduct,
            ]);
            expect(ctx.userHasAllPermissions([Permission.ReadProduct, Permission.UpdateProduct])).toBe(false);
            expect(
                ctx.userHasAllPermissions([Permission.ReadProduct, Permission.UpdateProduct], {
                    kind: 'store',
                    storeId: OTHER_CHANNEL_ID,
                }),
            ).toBe(true);
        });

        it('returns false when user has no permissions on the given channel', () => {
            const ctx = createRequestContextWithPermissions([Permission.ReadProduct]);
            expect(
                ctx.userHasAllPermissions([Permission.ReadProduct], {
                    kind: 'store',
                    storeId: OTHER_CHANNEL_ID,
                }),
            ).toBe(false);
        });
    });

    describe('permission targets', () => {
        const SELLER_ID = '77';

        it('defaults to the Store of the context', () => {
            const ctx = createRequestContextWithPermissions([Permission.ReadProduct]);
            expect(ctx.permissionTarget).toEqual({ kind: 'store', storeId: '995859' });
            expect(ctx.userHasPermissions([Permission.ReadProduct])).toBe(true);
        });

        it('defaults to the global target in a global context, even when a Store is set', () => {
            const ctx = createRequestContextWithPermissions(
                [Permission.ReadProduct],
                true,
                [Permission.ReadOrder],
                undefined,
                undefined,
                true,
            );
            expect(ctx.store).toBeUndefined();
            expect(ctx.permissionTarget).toEqual({ kind: 'global' });
            // The Store assignment does not cover the global target
            expect(ctx.userHasPermissions([Permission.ReadProduct])).toBe(false);
            expect(ctx.userHasPermissions([Permission.ReadOrder])).toBe(true);

            // Even with a Store (e.g. single-Store global context), permissionTarget is global
            const globalWithStore = new RequestContext({
                apiType: 'admin',
                store: new Store({ id: '995859', code: 'default' }),
                isGlobal: true,
                session: ctx.session,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            expect(globalWithStore.store?.id).toBe('995859');
            expect(globalWithStore.isGlobal).toBe(true);
            expect(globalWithStore.permissionTarget).toEqual({ kind: 'global' });
            expect(globalWithStore.userHasPermissions([Permission.ReadProduct])).toBe(false);
            expect(globalWithStore.userHasPermissions([Permission.ReadOrder])).toBe(true);
        });

        it('covers the global target with global permissions only', () => {
            const ctx = createRequestContextWithPermissions([Permission.ReadProduct], true, [
                Permission.ReadOrder,
            ]);
            expect(ctx.userHasPermissions([Permission.ReadProduct], { kind: 'global' })).toBe(false);
            expect(ctx.userHasPermissions([Permission.ReadOrder], { kind: 'global' })).toBe(true);
            expect(
                ctx.userHasAllPermissions([Permission.ReadOrder, Permission.ReadProduct], { kind: 'global' }),
            ).toBe(false);
        });

        it('covers every Store, including one it has no entry for, with global permissions', () => {
            const ctx = createRequestContextWithPermissions([], true, [Permission.ReadOrder]);
            expect(
                ctx.userHasPermissions([Permission.ReadOrder], { kind: 'store', storeId: 'a-later-store' }),
            ).toBe(true);
        });

        it('checks a Seller target against the Seller entry', () => {
            const ctx = createRequestContextWithPermissions(
                [Permission.ReadOrder],
                true,
                undefined,
                undefined,
                [{ sellerId: SELLER_ID, permissions: [Permission.ReadProduct] }],
            );
            expect(
                ctx.userHasPermissions([Permission.ReadProduct], { kind: 'seller', sellerId: SELLER_ID }),
            ).toBe(true);
            expect(ctx.userHasPermissions([Permission.ReadProduct], { kind: 'seller', sellerId: '78' })).toBe(
                false,
            );
            // A Seller entry does not cover the Store, nor the Store entry the Seller
            expect(ctx.userHasPermissions([Permission.ReadProduct])).toBe(false);
            expect(
                ctx.userHasPermissions([Permission.ReadOrder], { kind: 'seller', sellerId: SELLER_ID }),
            ).toBe(false);
        });

        it('ignores a global-only permission in a Store entry', () => {
            const ctx = createRequestContextWithPermissions([Permission.UpdateGlobalSettings]);
            expect(ctx.userHasPermissions([Permission.UpdateGlobalSettings])).toBe(false);
        });

        it('does not let a Store entry satisfy an aggregate paired with a global-only permission', () => {
            const ctx = createRequestContextWithPermissions([Permission.UpdateSettings]);
            expect(ctx.userHasPermissions([Permission.UpdateSettings])).toBe(true);
            expect(ctx.userHasPermissions([Permission.UpdateSettings, Permission.UpdateGlobalSettings])).toBe(
                false,
            );
            const globalCtx = createRequestContextWithPermissions([], true, [Permission.UpdateSettings]);
            expect(
                globalCtx.userHasPermissions([Permission.UpdateSettings, Permission.UpdateGlobalSettings]),
            ).toBe(true);
        });
    });

    describe('Seller context', () => {
        const seller = () => new Seller({ id: '77', name: 'Acme', countryCode: 'DE', customFields: {} });
        const sellerContext = (store?: Store) => {
            const base = createRequestContextWithPermissions(
                [Permission.ReadOrder],
                true,
                undefined,
                undefined,
                [{ sellerId: '77', permissions: [Permission.ReadProduct] }],
            );
            return new RequestContext({
                apiType: 'admin',
                ...(store ? { store } : {}),
                seller: seller(),
                session: base.session,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
        };

        it('has the Seller, and is not global', () => {
            const ctx = sellerContext();
            expect(ctx.isSellerContext).toBe(true);
            expect(ctx.sellerId).toBe('77');
            expect(ctx.seller?.name).toBe('Acme');
            expect(ctx.isGlobal).toBe(false);
        });

        it('has no Store unless it is given one', () => {
            expect(sellerContext().store).toBeUndefined();
            // The error names the Store header, through which a request names its Store
            expect(() => sellerContext().storeId).toThrow('error.request-context-seller-without-store');
            const store = new Store({ id: '995859', code: 'default' });
            expect(sellerContext(store).storeId).toBe('995859');
        });

        it('checks permissions for its Seller, also with a Store', () => {
            const store = new Store({ id: '995859', code: 'default' });
            for (const ctx of [sellerContext(), sellerContext(store)]) {
                expect(ctx.permissionTarget).toEqual({ kind: 'seller', sellerId: '77' });
                expect(ctx.userHasPermissions([Permission.ReadProduct])).toBe(true);
                // The Store assignment does not count in a Seller context
                expect(ctx.userHasPermissions([Permission.ReadOrder])).toBe(false);
            }
        });

        it('gives a global admin only the permissions which apply to a Seller', () => {
            const base = createRequestContextWithPermissions([], true, [
                Permission.ReadProduct,
                Permission.ReadCustomer,
                Permission.SuperAdmin,
            ]);
            const ctx = new RequestContext({
                apiType: 'admin',
                seller: seller(),
                session: base.session,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            expect(ctx.userHasPermissions([Permission.ReadProduct])).toBe(true);
            // The kind of context decides: Customers and SuperAdmin do not apply to a Seller
            expect(ctx.userHasPermissions([Permission.ReadCustomer])).toBe(false);
            expect(ctx.userHasPermissions([Permission.SuperAdmin], { kind: 'global' })).toBe(false);
            expect(ctx.userHasAllPermissions([Permission.ReadProduct, Permission.ReadCustomer])).toBe(false);
            // Outside a Seller context the global assignment grants them all
            expect(base.userHasPermissions([Permission.ReadCustomer], { kind: 'global' })).toBe(true);
        });

        it('throws on sellerId outside a Seller context', () => {
            const ctx = createRequestContext();
            expect(ctx.isSellerContext).toBe(false);
            expect(ctx.seller).toBeUndefined();
            expect(() => ctx.sellerId).toThrow('error.request-context-scope-not-set');
        });

        it('keeps the Seller through serialize() and deserialize()', () => {
            const serialized = sellerContext().serialize();
            expect(serialized._seller).toEqual({ id: '77', name: 'Acme', countryCode: 'DE' });
            const result = RequestContext.deserialize(serialized);
            expect(result.sellerId).toBe('77');
            expect(result.seller?.name).toBe('Acme');
            expect(result.isGlobal).toBe(false);
            expect(result.store).toBeUndefined();
            const withStore = RequestContext.deserialize(
                sellerContext(new Store({ id: '995859', code: 'default' })).serialize(),
            );
            expect(withStore.sellerId).toBe('77');
            expect(withStore.storeId).toBe('995859');
        });

        it('has no Seller after deserialize() of a context serialized without one', () => {
            const result = RequestContext.deserialize(createRequestContext().serialize());
            expect(result.isSellerContext).toBe(false);
        });

        it('keeps the Seller in a copy, which stays without a Store and non-global', () => {
            const ctx = sellerContext();
            const plain = ctx.copy();
            expect(plain.sellerId).toBe('77');
            const noStore = ctx.copy({});
            expect(noStore.sellerId).toBe('77');
            expect(noStore.store).toBeUndefined();
            expect(noStore.isGlobal).toBe(false);
            const other = new Store({
                id: OTHER_CHANNEL_ID,
                code: 'other',
                defaultLanguageCode: LanguageCode.de,
            });
            const otherCopy = ctx.copy({ store: other }, { isGlobal: true });
            expect(otherCopy.sellerId).toBe('77');
            expect(otherCopy.storeId).toBe(OTHER_CHANNEL_ID);
            expect(otherCopy.isGlobal).toBe(false);
        });
    });

    describe('Permission.Authenticated across scopes', () => {
        function unscopedAdminCtx(user: Partial<CachedSessionUser> | undefined, withStore = false) {
            return new RequestContext({
                apiType: 'admin',
                isGlobal: false,
                ...(withStore ? defaultScope() : {}),
                session: user
                    ? {
                          cacheExpiry: Number.MAX_SAFE_INTEGER,
                          expires: new Date(),
                          id: '1234',
                          token: 'tok',
                          user: {
                              id: 'u1',
                              identifier: 'admin',
                              verified: true,
                              shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
                              globalPermissions: [],
                              storePermissions: [],
                              sellerPermissions: [],
                              ...user,
                          },
                      }
                    : undefined,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
        }

        it('grants Authenticated on unscoped Admin API context to multi-Store admin, while denying scoped permissions and explicit global target', () => {
            const ctx = unscopedAdminCtx({
                storePermissions: [
                    { storeId: STORE_ID, permissions: [Permission.Authenticated, Permission.ReadOrder] },
                    {
                        storeId: OTHER_CHANNEL_ID,
                        permissions: [Permission.Authenticated, Permission.ReadProduct],
                    },
                ],
            });
            expect(ctx.userHasPermissions([Permission.Authenticated])).toBe(true);
            expect(ctx.userHasAllPermissions([Permission.Authenticated])).toBe(true);
            // Non-Authenticated permissions still require a matching target
            expect(ctx.userHasPermissions([Permission.ReadOrder])).toBe(false);
            expect(ctx.userHasAllPermissions([Permission.Authenticated, Permission.ReadOrder])).toBe(false);
            // Explicit targets still check only that target (e.g. writing global SettingsStore fields)
            expect(ctx.userHasPermissions([Permission.Authenticated], { kind: 'global' })).toBe(false);
            expect(ctx.userHasAllPermissions([Permission.Authenticated], { kind: 'global' })).toBe(false);
            expect(
                ctx.userHasPermissions([Permission.Authenticated], { kind: 'store', storeId: 'uncovered' }),
            ).toBe(false);
            expect(
                ctx.userHasPermissions([Permission.Authenticated], { kind: 'store', storeId: STORE_ID }),
            ).toBe(true);
            expect(
                ctx.userHasAllPermissions([Permission.Authenticated, Permission.ReadOrder], {
                    kind: 'store',
                    storeId: STORE_ID,
                }),
            ).toBe(true);
            expect(
                ctx.userHasAllPermissions([Permission.Authenticated, Permission.ReadOrder], {
                    kind: 'store',
                    storeId: OTHER_CHANNEL_ID,
                }),
            ).toBe(false);
        });

        it('grants Authenticated on unscoped Admin API context to multi-Seller admin, while keeping strict scope isolation when a Store, Seller, or global flag is set', () => {
            const multiSellerUser = {
                sellerPermissions: [
                    { sellerId: '7', permissions: [Permission.Authenticated, Permission.ReadCatalog] },
                    { sellerId: '8', permissions: [Permission.Authenticated, Permission.ReadCatalog] },
                ],
            };
            const unscoped = unscopedAdminCtx(multiSellerUser, false);
            expect(unscoped.userHasPermissions([Permission.Authenticated])).toBe(true);
            expect(unscoped.userHasAllPermissions([Permission.Authenticated])).toBe(true);
            expect(unscoped.userHasPermissions([Permission.ReadCatalog])).toBe(false);
            expect(unscoped.userHasPermissions([Permission.Authenticated], { kind: 'global' })).toBe(false);

            // Context WITH a Store must keep strict Store isolation (e.g. ctx.copy() into another Store)
            const withStore = unscopedAdminCtx(multiSellerUser, true);
            expect(withStore.userHasPermissions([Permission.Authenticated])).toBe(false);
            expect(withStore.userHasAllPermissions([Permission.Authenticated])).toBe(false);

            const store1AdminInStore2 = new RequestContext({
                apiType: 'admin',
                isGlobal: false,
                store: new Store({
                    id: OTHER_CHANNEL_ID,
                    code: 'other',
                    defaultLanguageCode: LanguageCode.en,
                }),
                session: unscopedAdminCtx({
                    storePermissions: [
                        { storeId: STORE_ID, permissions: [Permission.Authenticated, Permission.ReadOrder] },
                    ],
                }).session,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            expect(store1AdminInStore2.userHasPermissions([Permission.Authenticated])).toBe(false);
            expect(store1AdminInStore2.userHasAllPermissions([Permission.Authenticated])).toBe(false);

            // Context WITH a Seller must keep strict Seller isolation
            const wrongSellerCtx = new RequestContext({
                apiType: 'admin',
                isGlobal: false,
                seller: new Seller({ id: '99', name: 'Other Seller' }),
                session: unscoped.session,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            expect(wrongSellerCtx.userHasPermissions([Permission.Authenticated])).toBe(false);
            expect(wrongSellerCtx.userHasAllPermissions([Permission.Authenticated])).toBe(false);

            // Context WITH isGlobal: true must check globalPermissions only
            const globalCtxWithStoreOnlyUser = new RequestContext({
                apiType: 'admin',
                isGlobal: true,
                session: store1AdminInStore2.session,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            expect(globalCtxWithStoreOnlyUser.userHasPermissions([Permission.Authenticated])).toBe(false);
            expect(globalCtxWithStoreOnlyUser.userHasAllPermissions([Permission.Authenticated])).toBe(false);
        });

        it('exposes isUnscoped accurately across global, Store, Seller, and unscoped contexts', () => {
            expect(unscopedAdminCtx({}).isUnscoped).toBe(true);
            expect(unscopedAdminCtx({}, true).isUnscoped).toBe(false);
            expect(
                new RequestContext({
                    apiType: 'admin',
                    isGlobal: true,
                    isAuthorized: true,
                    authorizedAsOwnerOnly: false,
                }).isUnscoped,
            ).toBe(false);
            expect(
                new RequestContext({
                    apiType: 'admin',
                    seller: new Seller({ id: '7', name: 'Seller 7' }),
                    isAuthorized: true,
                    authorizedAsOwnerOnly: false,
                }).isUnscoped,
            ).toBe(false);
        });

        it('evaluates remaining permissions in userHasAllPermissions on an unscoped Admin context', () => {
            // On an unscoped Admin context, Authenticated is satisfied while any additional
            // permission still requires a matching scope.
            const unscoped = unscopedAdminCtx({
                storePermissions: [
                    { storeId: STORE_ID, permissions: [Permission.Authenticated, Permission.ReadOrder] },
                ],
            });
            expect(unscoped.userHasAllPermissions([Permission.Authenticated])).toBe(true);
            expect(unscoped.userHasAllPermissions([Permission.Authenticated, Permission.ReadOrder])).toBe(
                false,
            );
            expect(unscoped.userHasAllPermissions([Permission.Authenticated, Permission.Authenticated])).toBe(
                true,
            );
        });

        it('evaluates all permissions on a covered Store context in userHasAllPermissions', () => {
            const store1Ctx = unscopedAdminCtx(
                {
                    storePermissions: [
                        { storeId: STORE_ID, permissions: [Permission.Authenticated, Permission.ReadOrder] },
                    ],
                },
                true,
            );
            expect(store1Ctx.userHasAllPermissions([Permission.Authenticated, Permission.ReadOrder])).toBe(
                true,
            );
            expect(store1Ctx.userHasAllPermissions([Permission.Authenticated, Permission.ReadProduct])).toBe(
                false,
            );
        });

        it('denies Authenticated when user has no session or no permissions in any scope', () => {
            expect(unscopedAdminCtx(undefined).userHasPermissions([Permission.Authenticated])).toBe(false);
            expect(unscopedAdminCtx({}).userHasPermissions([Permission.Authenticated])).toBe(false);
            expect(unscopedAdminCtx({}).userHasAllPermissions([Permission.Authenticated])).toBe(false);
        });

        it('keeps Store-scoped Authenticated check on Shop API (preserves CustomerStoreLinkStrategy)', () => {
            const shopCtx = new RequestContext({
                apiType: 'shop',
                isGlobal: false,
                store: new Store({
                    id: OTHER_CHANNEL_ID,
                    code: 'other',
                    defaultLanguageCode: LanguageCode.en,
                }),
                session: {
                    cacheExpiry: Number.MAX_SAFE_INTEGER,
                    expires: new Date(),
                    id: '1234',
                    token: 'tok',
                    user: {
                        id: 'c1',
                        identifier: 'customer@example.com',
                        verified: true,
                        shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
                        globalPermissions: [],
                        storePermissions: [{ storeId: STORE_ID, permissions: [Permission.Authenticated] }],
                        sellerPermissions: [],
                    },
                },
                isAuthorized: false,
                authorizedAsOwnerOnly: false,
            });
            expect(shopCtx.userHasPermissions([Permission.Authenticated])).toBe(false);
            expect(shopCtx.userHasAllPermissions([Permission.Authenticated])).toBe(false);
        });
    });

    function createRequestContext(req?: any, sessionOverride?: CachedSession) {
        const activeOrder = new Order({
            id: '55555',
            active: true,
            code: 'ADAWDJAWD',
        });
        const session: CachedSession = sessionOverride ?? {
            cacheExpiry: Number.MAX_SAFE_INTEGER,
            expires: new Date(),
            id: '1234',
            token: '2d37187e9e8fc47807fe4f58ca',
            activeOrderId: '123',
            user: {
                id: '8833774',
                identifier: 'user',
                verified: true,
                shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
                globalPermissions: [],
                storePermissions: [],
                sellerPermissions: [],
            },
        };
        return new RequestContext({
            apiType: 'admin',
            languageCode: LanguageCode.en,
            acceptedLanguageCodes: [LanguageCode.ja, LanguageCode.de],
            ...defaultScope(),
            session,
            req: req ?? {},
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        });
    }

    const STORE_ID = '995859';
    const OTHER_CHANNEL_ID = '995860';

    function defaultScope() {
        return {
            store: new Store({ id: STORE_ID, code: 'default', defaultLanguageCode: LanguageCode.en }),
            market: new Market({
                id: STORE_ID,
                storeId: STORE_ID,
                code: 'default',
                currencyCode: CurrencyCode.EUR,
                pricesIncludeTax: true,
                defaultLanguageCode: LanguageCode.en,
            }),
        };
    }

    function createRequestContextWithPermissions(
        permissions: Permission[],
        withSession = true,
        globalPermissions?: Permission[],
        permissionsOnOtherChannel?: Permission[],
        sellerPermissions?: CachedSessionUser['sellerPermissions'],
        isGlobal?: boolean,
    ) {
        const session: CachedSession | undefined = withSession
            ? {
                  cacheExpiry: Number.MAX_SAFE_INTEGER,
                  expires: new Date(),
                  id: '1234',
                  token: '2d37187e9e8fc47807fe4f58ca',
                  activeOrderId: '123',
                  user: {
                      id: '8833774',
                      identifier: 'user',
                      verified: true,
                      shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
                      storePermissions: [
                          { storeId: STORE_ID, permissions },
                          ...(permissionsOnOtherChannel
                              ? [{ storeId: OTHER_CHANNEL_ID, permissions: permissionsOnOtherChannel }]
                              : []),
                      ],
                      globalPermissions: globalPermissions ?? [],
                      sellerPermissions: sellerPermissions ?? [],
                  },
              }
            : undefined;
        return new RequestContext({
            apiType: 'admin',
            languageCode: LanguageCode.en,
            // A global context has no Store
            ...(isGlobal ? {} : defaultScope()),
            isGlobal: isGlobal ?? false,
            session,
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        });
    }
});

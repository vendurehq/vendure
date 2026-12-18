import { describe, expect, it } from 'vitest';

import { canEditBaseData } from './editable-base-data.js';

const update = ['UpdateCatalog', 'UpdateProduct'];
const storeOwner = { kind: 'STORE' as const, storeId: '2' };
const globalOwner = { kind: 'GLOBAL' as const };
const sellerOwner = { kind: 'SELLER' as const, sellerId: '5' };

describe('canEditBaseData()', () => {
    it('allows a new entity, which has no owner yet', () => {
        expect(
            canEditBaseData({
                owner: undefined,
                scope: undefined,
                globalPermissions: [],
                permissions: update,
            }),
        ).toBe(true);
    });

    it("lets the owner Store edit its own entity, and not another Store's or a global one", () => {
        const scope = { kind: 'STORE' as const, storeId: '2' };
        expect(
            canEditBaseData({ owner: storeOwner, scope, globalPermissions: [], permissions: update }),
        ).toBe(true);
        expect(
            canEditBaseData({
                owner: { kind: 'STORE', storeId: '3' },
                scope,
                globalPermissions: [],
                permissions: update,
            }),
        ).toBe(false);
        expect(
            canEditBaseData({ owner: globalOwner, scope, globalPermissions: [], permissions: update }),
        ).toBe(false);
    });

    it('lets a global admin with one of the permissions edit in any Store, or globally', () => {
        for (const scope of [{ kind: 'STORE' as const, storeId: '3' }, { kind: 'GLOBAL' as const }]) {
            expect(
                canEditBaseData({
                    owner: storeOwner,
                    scope,
                    globalPermissions: ['UpdateProduct'],
                    permissions: update,
                }),
            ).toBe(true);
            expect(
                canEditBaseData({
                    owner: globalOwner,
                    scope,
                    globalPermissions: ['SuperAdmin'],
                    permissions: update,
                }),
            ).toBe(true);
            expect(
                canEditBaseData({
                    owner: globalOwner,
                    scope,
                    globalPermissions: ['ReadCatalog'],
                    permissions: update,
                }),
            ).toBe(false);
        }
    });

    it("lets a Seller scope edit only its Seller's own entities, also for a global admin", () => {
        const scope = { kind: 'SELLER' as const, sellerId: '5' };
        expect(
            canEditBaseData({ owner: sellerOwner, scope, globalPermissions: [], permissions: update }),
        ).toBe(true);
        expect(
            canEditBaseData({
                owner: globalOwner,
                scope,
                globalPermissions: ['SuperAdmin'],
                permissions: update,
            }),
        ).toBe(false);
    });
});

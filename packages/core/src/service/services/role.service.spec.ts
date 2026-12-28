import { Permission } from '@vendure/common/lib/generated-types';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { Store } from '../../entity/store/store.entity';
import { ResolvedUserPermissions } from '../helpers/role-permission-resolver/role-permission-resolver';

import { RoleService } from './role.service';

function createRoleService(resolvePermissions: () => Promise<ResolvedUserPermissions>) {
    const resolver = { resolvePermissions: vi.fn(resolvePermissions) };
    const service = new RoleService(
        {} as any,
        {} as any,
        { authOptions: { customPermissions: [] } } as any,
        { ofType: () => new Subject() } as any,
        new RequestContextCacheService(),
        { createCache: () => ({}) } as any,
        resolver as any,
        {} as any,
        {} as any,
    );
    return { service, resolver };
}

function createAdminContext(userId: string): RequestContext {
    return new RequestContext({
        apiType: 'admin',
        store: new Store({ id: 1, code: 'store-channel' }),
        isAuthorized: true,
        authorizedAsOwnerOnly: false,
        session: { user: { id: userId } } as any,
    });
}

describe('RoleService request-cached permissions', () => {
    it('resolves the active user permissions once per request', async () => {
        const { service, resolver } = createRoleService(() =>
            Promise.resolve({
                globalPermissions: [Permission.ReadCatalog],
                storePermissions: [],
                sellerPermissions: [],
            }),
        );
        const ctx = createAdminContext('7');

        expect(await service.userHasPermissionsFresh(ctx, [Permission.ReadCatalog], { kind: 'global' })).toBe(
            true,
        );
        expect(await service.userHasPermissionsFresh(ctx, [Permission.ReadCatalog], { kind: 'global' })).toBe(
            true,
        );
        expect(resolver.resolvePermissions).toHaveBeenCalledTimes(1);
    });

    it('sees an assignment change made earlier in the same request after invalidation', async () => {
        let granted = false;
        const { service, resolver } = createRoleService(() =>
            Promise.resolve({
                globalPermissions: granted ? [Permission.ReadCatalog] : [],
                storePermissions: [],
                sellerPermissions: [],
            }),
        );
        const ctx = createAdminContext('7');

        expect(await service.userHasPermissionsFresh(ctx, [Permission.ReadCatalog], { kind: 'global' })).toBe(
            false,
        );
        granted = true;
        service.invalidateRequestCachedPermissions(ctx, '7');

        expect(await service.userHasPermissionsFresh(ctx, [Permission.ReadCatalog], { kind: 'global' })).toBe(
            true,
        );
        expect(resolver.resolvePermissions).toHaveBeenCalledTimes(2);
    });
});

import { Permission } from '@vendure/common/lib/generated-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../common/request-context';

import { CurrentUserEntityResolver } from './current-user-entity.resolver';

describe('CurrentUserEntityResolver.channels', () => {
    const channels = [{ id: '1', token: 'token', code: 'default', permissions: [Permission.ReadCatalog] }];

    it('expands the scopes', async () => {
        const expandGlobalPermissions = vi.fn(() => Promise.resolve(channels));
        const resolver = new CurrentUserEntityResolver({ expandGlobalPermissions } as any);
        const ctx = RequestContext.empty();

        const result = await resolver.channels(ctx, {
            id: '1',
            identifier: 'admin',
            scopes: { global: [Permission.ReadCatalog], stores: [], sellers: [] },
        });

        expect(result).toEqual(channels);
        expect(expandGlobalPermissions).toHaveBeenCalledWith(
            { globalPermissions: [Permission.ReadCatalog], storePermissions: [], sellerPermissions: [] },
            ctx,
        );
    });

    // A plugin written before v4.0 may build a CurrentUser with channels and no scopes
    it('keeps the stored channels of a CurrentUser without scopes', async () => {
        const expandGlobalPermissions = vi.fn();
        const resolver = new CurrentUserEntityResolver({ expandGlobalPermissions } as any);

        const result = await resolver.channels(RequestContext.empty(), {
            id: '1',
            identifier: 'admin',
            channels,
        } as any);

        expect(result).toEqual(channels);
        expect(expandGlobalPermissions).not.toHaveBeenCalled();
    });
});

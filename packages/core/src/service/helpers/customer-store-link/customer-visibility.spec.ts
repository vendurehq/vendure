import { Permission } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
// Loads the entity graph in the order the app does
import '../../../entity';

import { getCustomerVisibility } from './customer-visibility';

function ctx(options: { isGlobal?: boolean; apiType?: string; permissions?: Permission[] }): RequestContext {
    return {
        isGlobal: options.isGlobal ?? false,
        apiType: options.apiType ?? 'admin',
        storeId: 'T_2',
        userHasPermissions: (permissions: Permission[]) =>
            permissions.some(p => (options.permissions ?? []).includes(p)),
    } as unknown as RequestContext;
}

describe('getCustomerVisibility()', () => {
    it('shows only the linked Customers to a Store admin', () => {
        expect(getCustomerVisibility(ctx({}))).toEqual({ kind: 'linked', storeId: 'T_2' });
    });

    it('shows the whole pool to a Store admin with ReadPoolCustomers', () => {
        expect(getCustomerVisibility(ctx({ permissions: [Permission.ReadPoolCustomers] }))).toEqual({
            kind: 'all',
        });
    });

    it('shows every Customer in a global context', () => {
        expect(getCustomerVisibility(ctx({ isGlobal: true }))).toEqual({ kind: 'all' });
    });

    it('does not limit the Shop API, which finds Customers by their User or email address', () => {
        expect(getCustomerVisibility(ctx({ apiType: 'shop' }))).toEqual({ kind: 'all' });
    });

    it('shows no Customer in a Seller context', () => {
        expect(getCustomerVisibility(ctx({ permissions: [Permission.ReadPoolCustomers] }), 'seller')).toEqual(
            {
                kind: 'none',
            },
        );
        expect(getCustomerVisibility(ctx({ apiType: 'shop' }), 'seller')).toEqual({ kind: 'none' });
    });
});

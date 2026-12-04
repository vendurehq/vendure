import { describe, expect, it } from 'vitest';

import { DEFAULT_PERMISSIONS, getAllPermissionsMetadata } from './constants';
import {
    CrudPermissionDefinition,
    PermissionDefinition,
    PermissionScope,
    RwPermissionDefinition,
} from './permission-definition';
import { getPermissionScopes, permissionAppliesAt } from './permission-scopes';

const all: PermissionScope[] = ['global', 'store', 'seller'];

describe('permission scopes', () => {
    it('tags every default permission explicitly, except the internal ones', () => {
        const untagged = DEFAULT_PERMISSIONS.filter(def => {
            const { config, scopes } = def as any;
            return !config.internal && !(scopes ?? config.scopes);
        });

        expect(untagged.map(def => def.Permission ?? (def as any).config.name)).toEqual([]);
    });

    it('tags the default permissions', () => {
        const tags = Object.fromEntries(getAllPermissionsMetadata([]).map(p => [p.name, p.scopes.join(',')]));
        const namesWith = (scopes: string) =>
            Object.keys(tags)
                .filter(name => tags[name] === scopes)
                .sort();
        const crud = (...names: string[]) =>
            names.flatMap(name => ['Create', 'Read', 'Update', 'Delete'].map(op => `${op}${name}`));

        expect(namesWith('global')).toEqual(
            [
                ...crud('Country', 'System', 'TaxCategory'),
                'CreateChannel',
                'DeleteChannel',
                'CreateSeller',
                'DeleteSeller',
                'CreateStore',
                'DeleteStore',
                'UpdateGlobalSettings',
            ].sort(),
        );
        expect(namesWith('global,store')).toEqual(
            [
                ...crud(
                    'Collection',
                    'Customer',
                    'CustomerGroup',
                    'Facet',
                    'PaymentMethod',
                    'Settings',
                    'Tag',
                    'TaxRate',
                    'Zone',
                ),
                'ReadChannel',
                'UpdateChannel',
                'ReadStore',
                'UpdateStore',
                'ApproveListing',
            ].sort(),
        );
        expect(namesWith('global,store,seller')).toEqual(
            [
                ...crud(
                    'Administrator',
                    'ApiKey',
                    'Asset',
                    'Catalog',
                    'Order',
                    'Product',
                    'Promotion',
                    'Role',
                    'ShippingMethod',
                    'StockLocation',
                ),
                'Authenticated',
                'SuperAdmin',
                'Owner',
                'Public',
                'ReadSecret',
                'ReadSeller',
                'UpdateSeller',
                'UpdateListing',
            ].sort(),
        );
    });

    it('applies a definition without scopes at every scope', () => {
        const definitions = [
            new PermissionDefinition({ name: 'Sync' }),
            new CrudPermissionDefinition('Wishlist'),
            new RwPermissionDefinition('Views'),
        ];

        for (const metadata of definitions.flatMap(d => d.getMetadata())) {
            expect(metadata.scopes).toEqual(all);
        }
    });

    it('accepts one list or a list per operation for Crud and Rw definitions', () => {
        const scopesByName = (definition: PermissionDefinition) =>
            Object.fromEntries(definition.getMetadata().map(m => [m.name, m.scopes]));

        expect(scopesByName(new CrudPermissionDefinition('A', undefined, ['global']))).toEqual({
            CreateA: ['global'],
            ReadA: ['global'],
            UpdateA: ['global'],
            DeleteA: ['global'],
        });
        expect(scopesByName(new CrudPermissionDefinition('B', undefined, { create: ['global'] }))).toEqual({
            CreateB: ['global'],
            ReadB: all,
            UpdateB: all,
            DeleteB: all,
        });
        expect(scopesByName(new RwPermissionDefinition('C', undefined, { write: ['store'] }))).toEqual({
            ReadC: all,
            WriteC: ['store'],
        });
    });

    it('permissionAppliesAt() lets a global assignment grant everything', () => {
        const custom = [new PermissionDefinition({ name: 'StoreOnly', scopes: ['store'] })];

        expect(permissionAppliesAt('StoreOnly', 'global', custom)).toBe(true);
        expect(permissionAppliesAt('StoreOnly', 'store', custom)).toBe(true);
        expect(permissionAppliesAt('StoreOnly', 'seller', custom)).toBe(false);
        expect(permissionAppliesAt('CreateStore', 'global', [])).toBe(true);
        expect(permissionAppliesAt('CreateStore', 'store', [])).toBe(false);
    });

    it('reads the tags of custom permissions', () => {
        const custom = [new PermissionDefinition({ name: 'Sync', scopes: ['global'] })];

        expect(permissionAppliesAt('Sync', 'store', custom)).toBe(false);
        expect(getPermissionScopes('NotDefined', custom)).toEqual(all);
    });

    it('does not let a custom definition widen a default permission', () => {
        const custom = [new PermissionDefinition({ name: 'UpdateGlobalSettings' })];

        expect(getPermissionScopes('UpdateGlobalSettings', custom)).toEqual(['global']);
    });
});

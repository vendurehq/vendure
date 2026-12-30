import { Permission } from '@vendure/common/lib/generated-types';
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

import type { EntityOwner } from '../connection/types';

import { getAllPermissionsMetadata, getReusedPermissionNames } from './constants';
import {
    CrudPermissionDefinition,
    PermissionDefinition,
    RwPermissionDefinition,
} from './permission-definition';
import { allowedPermissionsAt, getPermissionScopes, permissionAppliesAt } from './permission-scopes';

const all: Array<EntityOwner['kind']> = ['global', 'store', 'seller'];

describe('permission scopes', () => {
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
                ...crud('CustomerPool', 'System'),
                // Every Store and Seller may read these, see below
                'CreateCountry',
                'UpdateCountry',
                'DeleteCountry',
                'CreateTaxCategory',
                'UpdateTaxCategory',
                'DeleteTaxCategory',
                'CreateSeller',
                'DeleteSeller',
                'CreateStore',
                'DeleteStore',
                'SuperAdmin',
                'UpdateGlobalSettings',
            ].sort(),
        );
        expect(namesWith('global,store')).toEqual(
            [
                ...crud(
                    'Collection',
                    'Customer',
                    'CustomerGroup',
                    'Market',
                    'PaymentMethod',
                    'SalesChannel',
                    'Settings',
                    'Tag',
                    'TaxRate',
                    'Zone',
                ),
                'CreateFacet',
                'UpdateFacet',
                'DeleteFacet',
                'ImpersonateCustomer',
                'ReadPoolCustomers',
                'UpdatePoolCustomers',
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
                    'Listing',
                    'Order',
                    'PriceList',
                    'Product',
                    'Promotion',
                    'Role',
                    'ShippingMethod',
                    'StockLocation',
                ),
                'Authenticated',
                'Owner',
                'Public',
                'ReadCountry',
                'ReadFacet',
                'ReadSecret',
                'ReadSeller',
                'ReadTaxCategory',
                'UpdateSeller',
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

        expect(scopesByName(new CrudPermissionDefinition('A', { scopes: ['global'] }))).toEqual({
            CreateA: ['global'],
            ReadA: ['global'],
            UpdateA: ['global'],
            DeleteA: ['global'],
        });
        expect(scopesByName(new CrudPermissionDefinition('B', { scopes: { create: ['global'] } }))).toEqual({
            CreateB: ['global'],
            ReadB: all,
            UpdateB: all,
            DeleteB: all,
        });
        expect(scopesByName(new RwPermissionDefinition('C', { scopes: { write: ['store'] } }))).toEqual({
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

    it('does not let a custom definition widen or repeat a default permission', () => {
        const custom = [new PermissionDefinition({ name: 'UpdateGlobalSettings' })];

        expect(getPermissionScopes('UpdateGlobalSettings', custom)).toEqual(['global']);
        expect(getAllPermissionsMetadata(custom).filter(m => m.name === 'UpdateGlobalSettings').length).toBe(
            1,
        );
    });

    it('reports reused names, but not a definition registered twice', () => {
        const sync = new PermissionDefinition({ name: 'Sync' });

        expect(getReusedPermissionNames([sync, sync])).toEqual([]);
        expect(
            getReusedPermissionNames([
                sync,
                new PermissionDefinition({ name: 'Sync' }),
                new PermissionDefinition({ name: 'ReadOrder' }),
            ]),
        ).toEqual(['Sync', 'ReadOrder']);
    });
});

describe('allowedPermissionsAt()', () => {
    const sourceRoot = path.join(__dirname, '..');
    // Every `@Allow()` list in core, found by scanning the source
    const allowLists = (readdirSync(sourceRoot, { recursive: true }) as string[])
        .filter(file => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
        .flatMap(file => [
            ...readFileSync(path.join(sourceRoot, file), 'utf-8').matchAll(/^\s*@Allow\(([^)]*)\)/gm),
        ])
        .map(match =>
            match[1]
                .split(',')
                .map(arg => arg.trim())
                .filter(arg => arg !== ''),
        )
        .map(args =>
            args.map(arg => {
                // A list written any other way would escape these checks
                expect(arg).toMatch(/^Permission\.\w+$/);
                return arg.replace('Permission.', '') as Permission;
            }),
        );

    const aggregate = /^(Create|Read|Update|Delete)(Catalog|Settings)$/;
    const listsWithAggregate = allowLists.filter(list => list.some(p => aggregate.test(p)));
    const aggregatesAt = (list: Permission[], kind: EntityOwner['kind']) =>
        allowedPermissionsAt(list, kind, []).filter(p => aggregate.test(p));

    it('finds the lists', () => {
        expect(allowLists.length).toBeGreaterThan(300);
        expect(listsWithAggregate.length).toBeGreaterThan(80);
    });

    it('never lets an aggregate grant a global-only operation at Store scope', () => {
        const globalOnly =
            /^((Create|Read|Update|Delete)System|(Create|Update|Delete)(Country|TaxCategory)|UpdateGlobalSettings)$/;
        const lists = listsWithAggregate.filter(list => list.some(p => globalOnly.test(p)));

        expect(lists.length).toBeGreaterThan(10);
        expect(lists.filter(list => aggregatesAt(list, 'store').length)).toEqual([]);
    });

    it('never lets Catalog grant a Collection operation or a Facet change at Seller scope', () => {
        const lists = listsWithAggregate.filter(list =>
            list.some(p => /Collection$|^(Create|Update|Delete)Facet$/.test(p)),
        );

        expect(lists.length).toBeGreaterThanOrEqual(8);
        expect(lists.filter(list => aggregatesAt(list, 'seller').length)).toEqual([]);
    });

    // A Seller reads the global Facets, to use their values on its own Products
    it('lets ReadCatalog read Facets at Seller scope', () => {
        const lists = listsWithAggregate.filter(list => list.includes(Permission.ReadFacet));

        expect(lists.length).toBeGreaterThanOrEqual(4);
        expect(lists.filter(list => !aggregatesAt(list, 'seller').includes(Permission.ReadCatalog))).toEqual(
            [],
        );
    });

    // Every Store and Seller picks from these: a TaxCategory for its variants, a Country for its Zones
    it('lets a Store and a Seller read TaxCategories, and a Store read Countries', () => {
        const listsWith = (permission: Permission) =>
            listsWithAggregate.filter(list => list.includes(permission));
        const taxCategoryLists = listsWith(Permission.ReadTaxCategory);
        const countryLists = listsWith(Permission.ReadCountry);

        expect(taxCategoryLists.length).toBeGreaterThanOrEqual(2);
        expect(countryLists.length).toBeGreaterThanOrEqual(2);
        for (const list of [...taxCategoryLists, ...countryLists]) {
            expect(aggregatesAt(list, 'store')).not.toEqual([]);
        }
        expect(taxCategoryLists.flatMap(list => aggregatesAt(list, 'seller'))).toContain(
            Permission.ReadCatalog,
        );
    });

    it('limits an aggregate only by the specific permissions it is listed with', () => {
        const at = (list: string[], kind: EntityOwner['kind']) =>
            allowedPermissionsAt(list as Permission[], kind, []);

        expect(at(['UpdateSettings', 'UpdateGlobalSettings'], 'store')).toEqual([]);
        expect(at(['UpdateSettings', 'UpdateGlobalSettings'], 'global')).toEqual([
            'UpdateSettings',
            'UpdateGlobalSettings',
        ]);
        expect(at(['CreateCatalog', 'CreateProduct'], 'seller')).toEqual(['CreateCatalog', 'CreateProduct']);
        expect(at(['ReadCatalog', 'Public', 'ReadProduct'], 'seller')).toEqual([
            'ReadCatalog',
            'Public',
            'ReadProduct',
        ]);
        // A specific permission still grants what the list gives it
        expect(at(['UpdateCatalog', 'UpdateProduct', 'UpdateFacet'], 'seller')).toEqual(['UpdateProduct']);
        expect(at(['ReadSettings', 'ReadMarket', 'ReadPriceList'], 'seller')).toEqual(['ReadPriceList']);
        expect(at(['SuperAdmin', 'UpdateCatalog'], 'seller')).toEqual(['UpdateCatalog']);
    });

    // Aggregate-only @Allow() lists are limited only by the aggregate's own scope tags, so any new
    // one fails this test to ensure its Store and Seller scope behaviour is audited.
    // `storeReadinessMissingPrices` checks the Store of the Market and refuses a Seller context.
    it('lists the operations guarded by an aggregate alone', () => {
        const alone = listsWithAggregate
            .filter(list => list.every(p => aggregate.test(p)))
            .map(list => list.join(','));

        expect(alone).toEqual(['ReadSettings']);
    });
});

import { describe, expect, it } from 'vitest';

import {
    addAssignments,
    AssignmentScope,
    filterAssignmentGroups,
    GLOBAL_SCOPE,
    groupAssignmentsByRole,
    initialAssignmentScopes,
    labelMatches,
    removeAssignments,
    RoleAssignmentValue,
    roleIdsInEffectAt,
    scopesInUse,
    sellerScope,
    storeScope,
    storeSearchFilter,
    toRoleAssignmentInputs,
} from './role-assignment-scopes.js';

describe('groupAssignmentsByRole', () => {
    it('makes one group per Role, global first, then Stores, then Sellers', () => {
        const groups = groupAssignmentsByRole([
            { roleId: '1', scope: sellerScope('3') },
            { roleId: '2', scope: storeScope('10') },
            { roleId: '1', scope: storeScope('2') },
            { roleId: '1', scope: GLOBAL_SCOPE },
            { roleId: '1', scope: storeScope('10') },
        ]);
        expect(groups.map(g => g.roleId)).toEqual(['1', '2']);
        expect(groups[0].assignments.map(a => a.scope)).toEqual([
            GLOBAL_SCOPE,
            storeScope('2'),
            storeScope('10'),
            sellerScope('3'),
        ]);
    });

    it('keeps a global assignment as one entry and groups 3,000 Store assignments in one row', () => {
        const assignments: RoleAssignmentValue[] = [
            { roleId: 'global', scope: GLOBAL_SCOPE },
            ...Array.from({ length: 3000 }, (_, i) => ({
                roleId: 'support',
                scope: storeScope(String(i + 1)),
            })),
        ];
        const groups = groupAssignmentsByRole(assignments);
        expect(groups).toHaveLength(2);
        expect(groups[0].assignments).toHaveLength(1);
        expect(groups[1].assignments).toHaveLength(3000);
        expect(groups[1].assignments[2999].scope).toEqual(storeScope('3000'));
    });
});

describe('toRoleAssignmentInputs', () => {
    it('drops incomplete and duplicate assignments and keeps only the input fields', () => {
        expect(
            toRoleAssignmentInputs([
                { roleId: '', scope: GLOBAL_SCOPE },
                { roleId: '1', scope: { kind: 'STORE' } },
                { roleId: '1', scope: { kind: 'STORE', storeId: '2', sellerId: '5' } },
                { roleId: '1', scope: storeScope('2') },
                { roleId: '1', scope: { kind: 'GLOBAL', storeId: null } },
                null,
            ]),
        ).toEqual([
            { roleId: '1', scope: storeScope('2') },
            { roleId: '1', scope: GLOBAL_SCOPE },
        ]);
    });
});

describe('addAssignments and removeAssignments', () => {
    const values: RoleAssignmentValue[] = [
        { roleId: '1', scope: storeScope('2') },
        { roleId: '2', scope: storeScope('2') },
    ];

    it('adds only new assignments', () => {
        expect(
            addAssignments(values, [
                { roleId: '1', scope: storeScope('2') },
                { roleId: '1', scope: sellerScope('4') },
            ]),
        ).toEqual([...values, { roleId: '1', scope: sellerScope('4') }]);
    });

    it('removes a Role at the given scopes only', () => {
        expect(removeAssignments(values, [{ roleId: '1', scope: storeScope('2') }])).toEqual([values[1]]);
    });
});

describe('effective permissions', () => {
    const assignments: RoleAssignmentValue[] = [
        { roleId: 'g', scope: GLOBAL_SCOPE },
        { roleId: 's', scope: storeScope('2') },
        { roleId: 'v', scope: sellerScope('3') },
        { roleId: 's', scope: storeScope('4') },
    ];

    it('lists the scopes in use', () => {
        expect(scopesInUse(assignments)).toEqual([
            GLOBAL_SCOPE,
            storeScope('2'),
            storeScope('4'),
            sellerScope('3'),
        ]);
    });

    it('counts the global Roles at every scope', () => {
        expect(roleIdsInEffectAt(assignments, GLOBAL_SCOPE)).toEqual(['g']);
        expect(roleIdsInEffectAt(assignments, storeScope('2'))).toEqual(['g', 's']);
        expect(roleIdsInEffectAt(assignments, sellerScope('3'))).toEqual(['g', 'v']);
    });
});

describe('filterAssignmentGroups', () => {
    const groups = groupAssignmentsByRole([
        { roleId: 'support', scope: storeScope('1') },
        { roleId: 'support', scope: storeScope('2') },
        { roleId: 'support', scope: sellerScope('9') },
        { roleId: 'admin', scope: GLOBAL_SCOPE },
    ]);
    const roleLabel = (group: { roleId: string }) => (group.roleId === 'support' ? 'Support' : 'Admin');
    const scopeLabel = (scope: AssignmentScope) =>
        scope.kind === 'GLOBAL' ? 'All Stores' : scope.kind === 'STORE' ? `shop-${scope.storeId}` : 'Acme';

    it('shows every row and scope without a term', () => {
        const rows = filterAssignmentGroups(groups, '  ', roleLabel, scopeLabel);
        expect(rows.map(row => row.shown.length)).toEqual([3, 1]);
    });

    it('keeps every scope of a role whose name matches', () => {
        const rows = filterAssignmentGroups(groups, 'SUPP', roleLabel, scopeLabel);
        expect(rows).toHaveLength(1);
        expect(rows[0].shown).toHaveLength(3);
    });

    it('shows only the matching scopes, but keeps every assignment of the role for removal', () => {
        const rows = filterAssignmentGroups(groups, 'shop-2', roleLabel, scopeLabel);
        expect(rows).toHaveLength(1);
        expect(rows[0].shown.map(a => a.scope)).toEqual([storeScope('2')]);
        expect(rows[0].group.assignments).toHaveLength(3);
    });

    it('drops the roles with no match', () => {
        expect(filterAssignmentGroups(groups, 'nothing', roleLabel, scopeLabel)).toEqual([]);
    });
});

describe('storeSearchFilter', () => {
    it('searches by code, and finds the default Store by its label', () => {
        expect(storeSearchFilter('', 'Default channel', '__default_channel__')).toEqual({});
        expect(storeSearchFilter('shop', 'Default channel', '__default_channel__')).toEqual({
            code: { contains: 'shop' },
        });
        expect(storeSearchFilter(' Default ', 'Default channel', '__default_channel__')).toEqual({
            _or: [{ code: { contains: 'Default' } }, { code: { eq: '__default_channel__' } }],
        });
    });

    it('leaves out the default Store when asked, also when searching for its label', () => {
        expect(
            storeSearchFilter('', 'Default channel', '__default_channel__', { excludeDefaultStore: true }),
        ).toEqual({ code: { notEq: '__default_channel__' } });
        expect(
            storeSearchFilter('Default', 'Default channel', '__default_channel__', {
                excludeDefaultStore: true,
            }),
        ).toEqual({ code: { notEq: '__default_channel__', contains: 'Default' } });
    });

    it('matches labels ignoring case', () => {
        expect(labelMatches('Store 12', 'store 1')).toBe(true);
        expect(labelMatches('Store 12', 'seller')).toBe(false);
    });
});

describe('initialAssignmentScopes()', () => {
    const grantable = (...kinds: Array<'GLOBAL' | 'STORE' | 'SELLER'>) =>
        (['GLOBAL', 'STORE', 'SELLER'] as const).map(kind =>
            kinds.includes(kind) ? { kind } : { kind, refusal: 'MISSING_PERMISSIONS' as const },
        );

    it('starts on the default scope of the active Store or Seller', () => {
        expect(initialAssignmentScopes(grantable('GLOBAL', 'STORE'), [storeScope('2')])).toEqual({
            kind: 'STORE',
            scopes: [storeScope('2')],
        });
        expect(initialAssignmentScopes(grantable('GLOBAL', 'SELLER'), [sellerScope('7')])).toEqual({
            kind: 'SELLER',
            scopes: [sellerScope('7')],
        });
    });

    it('picks the global scope when it starts on the global kind', () => {
        // The SuperAdmin Role defaults to the global scope
        expect(initialAssignmentScopes(grantable('GLOBAL'), [GLOBAL_SCOPE])).toEqual({
            kind: 'GLOBAL',
            scopes: [GLOBAL_SCOPE],
        });
        // In All Stores a shared Role has no default scope, and the global kind is the first grantable one
        expect(initialAssignmentScopes(grantable('GLOBAL', 'STORE'), [])).toEqual({
            kind: 'GLOBAL',
            scopes: [GLOBAL_SCOPE],
        });
    });

    it('starts on the first grantable kind with no scope when the global kind is refused', () => {
        expect(initialAssignmentScopes(grantable('STORE', 'SELLER'), [])).toEqual({
            kind: 'STORE',
            scopes: [],
        });
        expect(initialAssignmentScopes(grantable(), [])).toEqual({ kind: 'STORE', scopes: [] });
    });
});

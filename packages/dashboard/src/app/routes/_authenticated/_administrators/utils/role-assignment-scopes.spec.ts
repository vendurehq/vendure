import { describe, expect, it } from 'vitest';

import {
    addAssignments,
    GLOBAL_SCOPE,
    groupAssignmentsByRole,
    removeAssignments,
    RoleAssignmentValue,
    roleIdsInEffectAt,
    scopesInUse,
    sellerScope,
    storeScope,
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

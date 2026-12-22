import type { Permission } from '@vendure/common/lib/generated-types';
import type { SimpleGraphQLClient } from '@vendure/testing';

import type { VariablesOf } from '../graphql/graphql-admin';
import { createAdministratorDocument, createRoleDocument } from '../graphql/shared-definitions';

import type { TestScope } from './role-scope';

type RolePermissions = VariablesOf<typeof createRoleDocument>['input']['permissions'];

/**
 * Creates a Role with the permissions, and an Administrator who holds it in each of the scopes. The
 * names and the Role code are derived or fixed, so use this only where a test does not check them.
 *
 * The client must be logged in with the rights to do so. Its active SalesChannel decides who owns
 * the Role, as for any `createRole` mutation. The permissions can include custom ones.
 *
 * Returns the created Administrator. To act as them, log in with the same credentials.
 */
export async function createAdminWithRole(
    adminClient: SimpleGraphQLClient,
    credentials: { emailAddress: string; password: string },
    permissions: Array<Permission | (string & {})>,
    scopes: TestScope[],
) {
    const { createRole } = await adminClient.query(createRoleDocument, {
        input: {
            code: credentials.emailAddress,
            description: '',
            permissions: permissions as RolePermissions,
        },
    });
    const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
        input: {
            ...credentials,
            firstName: 'Test',
            lastName: 'Admin',
            roleAssignments: scopes.map(scope => ({ roleId: createRole.id, scope })),
        },
    });
    return createAdministrator;
}

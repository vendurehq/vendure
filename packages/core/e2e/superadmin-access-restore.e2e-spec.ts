import { ID } from '@vendure/common/lib/shared-types';
import {
    AdministratorService,
    EventBus,
    idsAreEqual,
    RequestContext,
    RequestContextService,
    RoleAssignmentService,
    RoleService,
    SuperAdminAccessRestoredEvent,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { Subscription } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import {
    attemptLoginDocument,
    createAdministratorDocument,
    createCustomerDocument,
    deleteAdministratorDocument,
    getActiveAdministratorDocument,
} from './graphql/shared-definitions';

// OSS-1879 — AdministratorService.restoreSuperAdminAccess, which `vendure superadmin restore` calls
describe('AdministratorService.restoreSuperAdminAccess', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());

    let ctx: RequestContext;
    let administratorService: AdministratorService;
    const events: SuperAdminAccessRestoredEvent[] = [];
    let subscription: Subscription;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
        administratorService = server.app.get(AdministratorService);
        ctx = await server.app.get(RequestContextService).create({ apiType: 'admin', isGlobal: true });
        subscription = server.app
            .get(EventBus)
            .ofType(SuperAdminAccessRestoredEvent)
            .subscribe(event => events.push(event));
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        subscription.unsubscribe();
        await server.destroy();
    });

    async function canLogIn(identifier: string, password: string): Promise<boolean> {
        const { login } = await adminClient.query(attemptLoginDocument, { username: identifier, password });
        return 'identifier' in login;
    }

    async function holdsSuperAdminRole(userId: ID): Promise<boolean> {
        const superAdminRole = await server.app.get(RoleService).getSuperAdminRole(ctx);
        const assignments = await server.app.get(RoleAssignmentService).getAssignmentsForUser(ctx, userId);
        return assignments.some(
            a => idsAreEqual(a.roleId, superAdminRole.id) && a.storeId == null && a.sellerId == null,
        );
    }

    async function createLockedOutAdministrator(emailAddress: string, roleIds: string[]) {
        await adminClient.asSuperAdmin();
        const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
            input: { emailAddress, firstName: 'Locked', lastName: 'Out', password: 'old-password', roleIds },
        });
        return createAdministrator;
    }

    it('creates a SuperAdmin when no user has the identifier', async () => {
        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'Recovery@Example.com',
            password: 'recovery-password',
        });

        if (result.result !== 'restored') {
            throw new Error(`Expected restored, got ${result.result}`);
        }
        expect(result).toMatchObject({ created: true, undeleted: false, roleAssigned: true });
        // The identifier is normalized, as for any administrator
        expect(result.administrator.emailAddress).toBe('recovery@example.com');
        expect(await holdsSuperAdminRole(result.administrator.user.id)).toBe(true);
        expect(await canLogIn('recovery@example.com', 'recovery-password')).toBe(true);
    });

    it('gives an existing administrator the SuperAdmin role and a new password', async () => {
        await createLockedOutAdministrator('no-role@example.com', []);

        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'no-role@example.com',
            password: 'new-password',
        });

        if (result.result !== 'restored') {
            throw new Error(`Expected restored, got ${result.result}`);
        }
        expect(result).toMatchObject({ created: false, undeleted: false, roleAssigned: true });
        expect(await holdsSuperAdminRole(result.administrator.user.id)).toBe(true);
        expect(await canLogIn('no-role@example.com', 'old-password')).toBe(false);
        expect(await canLogIn('no-role@example.com', 'new-password')).toBe(true);
    });

    it('does not assign the role again to an administrator who holds it', async () => {
        await createLockedOutAdministrator('has-role@example.com', ['1']);

        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'has-role@example.com',
            password: 'new-password',
        });

        expect(result).toMatchObject({ result: 'restored', roleAssigned: false });
    });

    it('ends the sessions of the administrator', async () => {
        await createLockedOutAdministrator('logged-in@example.com', ['1']);
        expect(await canLogIn('logged-in@example.com', 'old-password')).toBe(true);
        const before = await adminClient.query(getActiveAdministratorDocument);
        expect(before.activeAdministrator?.emailAddress).toBe('logged-in@example.com');

        await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'logged-in@example.com',
            password: 'new-password',
        });

        const after = await adminClient.query(getActiveAdministratorDocument);
        expect(after.activeAdministrator).toBeNull();
    });

    it('restores a deleted administrator', async () => {
        const administrator = await createLockedOutAdministrator('deleted@example.com', ['1']);
        await adminClient.asSuperAdmin();
        await adminClient.query(deleteAdministratorDocument, { id: administrator.id });
        expect(await canLogIn('deleted@example.com', 'old-password')).toBe(false);

        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'deleted@example.com',
            password: 'new-password',
        });

        expect(result).toMatchObject({ result: 'restored', undeleted: true, roleAssigned: true });
        expect(await canLogIn('deleted@example.com', 'new-password')).toBe(true);
    });

    it('refuses a password the password validation strategy rejects, and writes nothing', async () => {
        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'short-password@example.com',
            password: 'ab',
        });

        expect(result).toEqual({ result: 'invalid-password', message: expect.any(String) });
        expect(await canLogIn('short-password@example.com', 'ab')).toBe(false);
    });

    it('refuses the identifier of a customer, and writes nothing', async () => {
        await adminClient.asSuperAdmin();
        await adminClient.query(createCustomerDocument, {
            input: { emailAddress: 'customer@example.com', firstName: 'A', lastName: 'Customer' },
            password: 'customer-password',
        });

        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'customer@example.com',
            password: 'new-password',
        });

        expect(result).toEqual({ result: 'not-an-administrator' });
        expect(await canLogIn('customer@example.com', 'new-password')).toBe(false);
    });

    it('publishes a SuperAdminAccessRestoredEvent for each restore', () => {
        expect(events.map(event => [event.administrator.emailAddress, event.created])).toEqual([
            ['recovery@example.com', true],
            ['no-role@example.com', false],
            ['has-role@example.com', false],
            ['logged-in@example.com', false],
            ['deleted@example.com', false],
        ]);
    });
});

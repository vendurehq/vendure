import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { ID } from '@vendure/common/lib/shared-types';
import {
    Administrator,
    AdministratorEvent,
    AdministratorService,
    EventBus,
    idsAreEqual,
    NativeAuthenticationMethod,
    PasswordCipher,
    RequestContext,
    RequestContextService,
    RoleAssignmentService,
    RoleService,
    SuperAdminAccessRestoredEvent,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { Subscription } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    attemptLoginDocument,
    createAdministratorDocument,
    createCustomerDocument,
    deleteAdministratorDocument,
    getActiveAdministratorDocument,
    updateAdministratorDocument,
} from './graphql/shared-definitions';

// AdministratorService.restoreSuperAdminAccess, which `vendure superadmin restore` calls
describe('AdministratorService.restoreSuperAdminAccess', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());

    let ctx: RequestContext;
    let administratorService: AdministratorService;
    const events: SuperAdminAccessRestoredEvent[] = [];
    const administratorEvents: AdministratorEvent[] = [];
    const subscriptions: Subscription[] = [];

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
        administratorService = server.app.get(AdministratorService);
        ctx = await server.app.get(RequestContextService).create({ apiType: 'admin', isGlobal: true });
        const eventBus = server.app.get(EventBus);
        subscriptions.push(
            eventBus.ofType(SuperAdminAccessRestoredEvent).subscribe(event => events.push(event)),
            eventBus.ofType(AdministratorEvent).subscribe(event => administratorEvents.push(event)),
        );
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        subscriptions.forEach(subscription => subscription.unsubscribe());
        await server.destroy();
    });

    // The API encodes entity ids (T_1); the service and the repository use the stored ones.
    const storedId = (id: string) => id.replace('T_', '');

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

    async function createLockedOutAdministrator(
        emailAddress: string,
        { superAdmin }: { superAdmin: boolean },
    ) {
        await adminClient.asSuperAdmin();
        const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
            input: {
                emailAddress,
                firstName: 'Locked',
                lastName: 'Out',
                password: 'old-password',
                roleIds: [],
            },
        });
        if (superAdmin) {
            const superAdminRole = await server.app.get(RoleService).getSuperAdminRole(ctx);
            await server.app
                .get(RoleAssignmentService)
                .createAssignments(ctx, await storedUserId(createAdministrator.id), [
                    { roleId: superAdminRole.id, scope: { storeId: null, sellerId: null } },
                ]);
        }
        return createAdministrator;
    }

    async function storedUserId(administratorId: string): Promise<ID> {
        const { user } = await server.app
            .get(TransactionalConnection)
            .getRepository(ctx, Administrator)
            .findOneOrFail({ where: { id: storedId(administratorId) }, relations: { user: true } });
        return user.id;
    }

    async function nativeLoginOf(administratorId: string) {
        return server.app
            .get(TransactionalConnection)
            .getRepository(ctx, NativeAuthenticationMethod)
            .findOneOrFail({ where: { user: { id: await storedUserId(administratorId) } } });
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
        await createLockedOutAdministrator('no-role@example.com', { superAdmin: false });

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
        await createLockedOutAdministrator('has-role@example.com', { superAdmin: true });

        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'has-role@example.com',
            password: 'new-password',
        });

        expect(result).toMatchObject({ result: 'restored', roleAssigned: false });
    });

    it('ends the sessions of the administrator', async () => {
        await createLockedOutAdministrator('logged-in@example.com', { superAdmin: true });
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
        const administrator = await createLockedOutAdministrator('deleted@example.com', { superAdmin: true });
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

    it('enables a disabled administrator', async () => {
        const administrator = await createLockedOutAdministrator('disabled@example.com', {
            superAdmin: true,
        });
        await adminClient.asSuperAdmin();
        await adminClient.query(updateAdministratorDocument, {
            input: { id: administrator.id, enabled: false },
        });
        expect(await canLogIn('disabled@example.com', 'old-password')).toBe(false);

        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'disabled@example.com',
            password: 'new-password',
        });

        expect(result).toMatchObject({ result: 'restored', undeleted: false, reenabled: true });
        // The published events carry this entity, so it must show the written state
        expect(result.result === 'restored' && result.administrator.user.enabled).toBe(true);
        expect(await canLogIn('disabled@example.com', 'new-password')).toBe(true);
    });

    it('adds a native login to an administrator who has none', async () => {
        const administrator = await createLockedOutAdministrator('no-native-login@example.com', {
            superAdmin: true,
        });
        const nativeLogin = await nativeLoginOf(administrator.id);
        await server.app
            .get(TransactionalConnection)
            .getRepository(ctx, NativeAuthenticationMethod)
            .delete({ id: nativeLogin.id });

        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'no-native-login@example.com',
            password: 'new-password',
        });

        expect(result).toMatchObject({ result: 'restored', created: false });
        expect(await canLogIn('no-native-login@example.com', 'new-password')).toBe(true);
    });

    it('invalidates a pending password reset', async () => {
        const administrator = await createLockedOutAdministrator('pending-reset@example.com', {
            superAdmin: true,
        });
        const nativeLogin = await nativeLoginOf(administrator.id);
        await server.app
            .get(TransactionalConnection)
            .getRepository(ctx, NativeAuthenticationMethod)
            .update({ id: nativeLogin.id }, { passwordResetToken: 'pending-reset-token' });

        await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'pending-reset@example.com',
            password: 'new-password',
        });

        expect((await nativeLoginOf(administrator.id)).passwordResetToken).toBeNull();
    });

    it('refuses a password the password validation strategy rejects, and writes nothing', async () => {
        await createLockedOutAdministrator('short-password@example.com', { superAdmin: false });

        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'short-password@example.com',
            password: 'ab',
        });

        expect(result).toEqual({ result: 'invalid-password', message: expect.any(String) });
        expect(await canLogIn('short-password@example.com', 'old-password')).toBe(true);
    });

    it('creates an administrator when only a customer has the identifier, and leaves the customer alone', async () => {
        await adminClient.asSuperAdmin();
        await adminClient.query(createCustomerDocument, {
            input: { emailAddress: 'customer@example.com', firstName: 'A', lastName: 'Customer' },
            password: 'customer-password',
        });

        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'customer@example.com',
            password: 'new-password',
        });

        if (result.result !== 'restored') {
            throw new Error(`Expected restored, got ${result.result}`);
        }
        expect(result).toMatchObject({ created: true, undeleted: false, roleAssigned: true });
        expect(await holdsSuperAdminRole(result.administrator.user.id)).toBe(true);
        expect(await canLogIn('customer@example.com', 'new-password')).toBe(true);
        const { login } = await shopClient.query(attemptLoginDocument, {
            username: 'customer@example.com',
            password: 'customer-password',
        });
        expect('identifier' in login).toBe(true);
    });

    it('restores the live administrator, not a deleted one with the same identifier', async () => {
        const deleted = await createLockedOutAdministrator('reused@example.com', { superAdmin: true });
        await adminClient.asSuperAdmin();
        await adminClient.query(deleteAdministratorDocument, { id: deleted.id });
        const live = await createLockedOutAdministrator('reused@example.com', { superAdmin: false });

        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'reused@example.com',
            password: 'new-password',
        });

        if (result.result !== 'restored') {
            throw new Error(`Expected restored, got ${result.result}`);
        }
        expect(result).toMatchObject({ created: false, undeleted: false, roleAssigned: true });
        expect(idsAreEqual(result.administrator.id, storedId(live.id))).toBe(true);
        const stillDeleted = await server.app
            .get(TransactionalConnection)
            .getRepository(ctx, Administrator)
            .findOneOrFail({ where: { id: storedId(deleted.id) } });
        expect(stillDeleted.deletedAt).not.toBeNull();
        expect(await canLogIn('reused@example.com', 'new-password')).toBe(true);
    });

    it('finds an administrator whose identifier is stored in mixed case', async () => {
        const administrator = await createLockedOutAdministrator('mixed-case@example.com', {
            superAdmin: false,
        });
        await server.app
            .get(TransactionalConnection)
            .getRepository(ctx, User)
            .update({ id: await storedUserId(administrator.id) }, { identifier: 'Mixed-Case@Example.com' });

        const result = await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'mixed-case@example.com',
            password: 'new-password',
        });

        if (result.result !== 'restored') {
            throw new Error(`Expected restored, got ${result.result}`);
        }
        expect(result).toMatchObject({ created: false, roleAssigned: true });
        expect(idsAreEqual(result.administrator.id, storedId(administrator.id))).toBe(true);
    });

    it('completes a pending invite of the administrator', async () => {
        const administrator = await createLockedOutAdministrator('invited@example.com', {
            superAdmin: false,
        });
        await server.app
            .get(TransactionalConnection)
            .getRepository(ctx, Administrator)
            .update({ id: storedId(administrator.id) }, { invitedAt: new Date() });

        await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'invited@example.com',
            password: 'new-password',
        });

        const stored = await server.app
            .get(TransactionalConnection)
            .getRepository(ctx, Administrator)
            .findOneOrFail({ where: { id: storedId(administrator.id) } });
        expect(stored.invitedAt).toBeNull();
        expect(await canLogIn('invited@example.com', 'new-password')).toBe(true);
    });

    const restoredEventsFor = (emailAddress: string) =>
        events.filter(event => event.administrator.emailAddress === emailAddress);
    const administratorEventTypesFor = (emailAddress: string) =>
        administratorEvents
            .filter(event => event.entity.emailAddress === emailAddress)
            .map(event => event.type);

    it('publishes the events of a new administrator', async () => {
        await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'events-new@example.com',
            password: 'new-password',
        });

        expect(restoredEventsFor('events-new@example.com').map(event => event.created)).toEqual([true]);
        expect(administratorEventTypesFor('events-new@example.com')).toEqual(['created']);
    });

    it('publishes the events of a restored administrator with its restored state', async () => {
        const administrator = await createLockedOutAdministrator('events-deleted@example.com', {
            superAdmin: true,
        });
        await adminClient.asSuperAdmin();
        await adminClient.query(deleteAdministratorDocument, { id: administrator.id });

        await administratorService.restoreSuperAdminAccess(ctx, {
            identifier: 'events-deleted@example.com',
            password: 'new-password',
        });

        const restoredEvents = restoredEventsFor('events-deleted@example.com');
        expect(restoredEvents.map(event => event.created)).toEqual([false]);
        // The first event is from creating the administrator through the Admin API, the second from
        // deleting it
        expect(administratorEventTypesFor('events-deleted@example.com')).toEqual([
            'created',
            'deleted',
            'updated',
        ]);
        const { administrator: restored } = restoredEvents[0];
        expect(restored.deletedAt).toBeNull();
        expect(restored.user.deletedAt).toBeNull();
        expect(restored.user.verified).toBe(true);
        const { passwordHash } = restored.user.getNativeAuthenticationMethod();
        expect(await server.app.get(PasswordCipher).check('new-password', passwordHash)).toBe(true);
    });
});

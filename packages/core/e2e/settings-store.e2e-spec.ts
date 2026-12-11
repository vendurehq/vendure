import {
    CurrencyCode,
    LanguageCode,
    mergeConfig,
    Permission,
    RequestContextService,
    Seller,
    SettingsStoreEntry,
    SettingsStoreService,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';

import { SettingsStoreTestPlugin } from './fixtures/test-plugins/settings-store-test-plugin';
import {
    createAdministratorDocument,
    createRoleDocument,
    getSettingsStoreValueDocument,
    getSettingsStoreValuesDocument,
    setSettingsStoreValueDocument,
    setSettingsStoreValuesDocument,
} from './graphql/shared-definitions';

describe('SettingsStore system', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [SettingsStoreTestPlugin],
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('Global scoped fields', () => {
        it('should set and get a global value', async () => {
            const { setSettingsStoreValue } = await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.globalSetting', value: 'global-value' },
            });
            expect(setSettingsStoreValue.result).toBe(true);
            expect(setSettingsStoreValue.key).toBe('test.globalSetting');
            expect(setSettingsStoreValue.error).toBeNull();

            const { getSettingsStoreValue } = await adminClient.query(getSettingsStoreValueDocument, {
                key: 'test.globalSetting',
            });
            expect(getSettingsStoreValue).toBe('global-value');
        });

        it('should return same global value from different contexts', async () => {
            // Create another user
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Test',
                    lastName: 'Admin',
                    emailAddress: 'test@test.com',
                    password: 'password',
                    roleIds: ['1'], // SuperAdmin role
                },
            });

            // Login as the new user and check global value
            await adminClient.asUserWithCredentials('test@test.com', 'password');

            const { getSettingsStoreValue } = await adminClient.query(getSettingsStoreValueDocument, {
                key: 'test.globalSetting',
            });
            expect(getSettingsStoreValue).toBe('global-value');
        });
    });

    describe('User scoped fields', () => {
        beforeAll(async () => {
            await adminClient.asSuperAdmin();
        });

        it('should store separate values per user', async () => {
            // Set value as superadmin
            await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.userSetting', value: 'superadmin-value' },
            });

            // Create and switch to another user
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Test2',
                    lastName: 'Admin2',
                    emailAddress: 'test2@test.com',
                    password: 'password',
                    roleIds: ['1'],
                },
            });

            await adminClient.asUserWithCredentials('test2@test.com', 'password');

            // Should not see superadmin's value
            const { getSettingsStoreValue: emptyValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.userSetting',
                },
            );
            expect(emptyValue).toBeNull();

            // Set different value for this user
            await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.userSetting', value: 'test2-value' },
            });

            const { getSettingsStoreValue: userValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.userSetting',
                },
            );
            expect(userValue).toBe('test2-value');

            // Switch back to superadmin and verify original value
            await adminClient.asSuperAdmin();
            const { getSettingsStoreValue: superadminValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.userSetting',
                },
            );
            expect(superadminValue).toBe('superadmin-value');
        });
    });

    describe('Store scoped fields', () => {
        let storeAId: string;
        let storeBId: string;

        it('succeeds in a single-Store global context (ctx.isGlobal === true && ctx.store != null)', async () => {
            // Before any extra Store is created, the install has a single Store
            const ctxService = server.app.get(RequestContextService);
            const settingsStoreService = server.app.get(SettingsStoreService);
            const singleStoreGlobalCtx = await ctxService.create({
                apiType: 'admin',
                isGlobal: true,
            });
            expect(singleStoreGlobalCtx.isGlobal).toBe(true);
            expect(singleStoreGlobalCtx.store).toBeDefined();

            const setRes = await settingsStoreService.set(
                singleStoreGlobalCtx,
                'test.storeSetting',
                'single-store-global-value',
            );
            expect(setRes.result).toBe(true);
            expect(await settingsStoreService.get(singleStoreGlobalCtx, 'test.storeSetting')).toBe(
                'single-store-global-value',
            );
        });

        it('should store separate values per Store', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setStoreHeader(undefined);
            adminClient.setChannelToken(null);

            const defaultZoneId = 'T_1';
            const storeA = await createStore(adminClient, {
                code: 'test-store-a',
                token: 'test-store-a-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: defaultZoneId,
                defaultTaxZoneId: defaultZoneId,
            });
            storeAId = storeA.storeId;

            const storeB = await createStore(adminClient, {
                code: 'test-store-b',
                token: 'test-store-b-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: defaultZoneId,
                defaultTaxZoneId: defaultZoneId,
            });
            storeBId = storeB.storeId;

            // Set value in Store A
            adminClient.setStoreHeader(storeAId);
            await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.storeSetting', value: 'store-a-value' },
            });

            // Switch to Store B
            adminClient.setStoreHeader(storeBId);

            // Should not see Store A's value
            const { getSettingsStoreValue: emptyValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.storeSetting',
                },
            );
            expect(emptyValue).toBeNull();

            // Set different value for Store B
            await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.storeSetting', value: 'store-b-value' },
            });

            const { getSettingsStoreValue: storeBValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.storeSetting',
                },
            );
            expect(storeBValue).toBe('store-b-value');

            // Switch back to Store A and verify original value
            adminClient.setStoreHeader(storeAId);

            const { getSettingsStoreValue: storeAValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.storeSetting',
                },
            );
            expect(storeAValue).toBe('store-a-value');
        });

        it('should throw when accessing a Store-scoped field in a global or Seller context without a Store', async () => {
            const ctxService = server.app.get(RequestContextService);
            const settingsStoreService = server.app.get(SettingsStoreService);

            // Multi-Store global context has ctx.store === undefined
            const globalNoStoreCtx = await ctxService.create({
                apiType: 'admin',
                isGlobal: true,
            });
            expect(globalNoStoreCtx.isGlobal).toBe(true);
            expect(globalNoStoreCtx.store).toBeUndefined();

            await expect(settingsStoreService.get(globalNoStoreCtx, 'test.storeSetting')).rejects.toThrow(
                'SettingsStoreScopes.store requires a Store-scoped RequestContext',
            );
            const setGlobalRes = await settingsStoreService.set(
                globalNoStoreCtx,
                'test.storeSetting',
                'should-fail',
            );
            expect(setGlobalRes.result).toBe(false);
            expect(setGlobalRes.error).toContain(
                'SettingsStoreScopes.store requires a Store-scoped RequestContext',
            );

            // Seller context without a Store also has ctx.store === undefined
            const seller = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Seller)
                .findOneOrFail({ where: {} });
            const sellerNoStoreCtx = await ctxService.create({
                apiType: 'admin',
                seller,
            });
            expect(sellerNoStoreCtx.isSellerContext).toBe(true);
            expect(sellerNoStoreCtx.store).toBeUndefined();

            await expect(settingsStoreService.get(sellerNoStoreCtx, 'test.storeSetting')).rejects.toThrow(
                'SettingsStoreScopes.store is not available in a Seller context',
            );

            // Restore Store scope for subsequent tests
            adminClient.setStoreHeader(undefined);
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        // The values of a Store are shared by its administrators, and a Seller context which names
        // the Store does not act for it
        it('does not read or write the values of a Store in a Seller context which names it', async () => {
            const ctxService = server.app.get(RequestContextService);
            const settingsStoreService = server.app.get(SettingsStoreService);
            const seller = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Seller)
                .findOneOrFail({ where: {} });
            const sellerInStoreACtx = await ctxService.create({
                apiType: 'admin',
                seller,
                channelOrToken: 'test-store-a-token',
            });
            expect(sellerInStoreACtx.isSellerContext).toBe(true);
            // The API returns encoded ids, such as `T_2`
            expect(`T_${String(sellerInStoreACtx.store?.id)}`).toBe(storeAId);

            await expect(settingsStoreService.get(sellerInStoreACtx, 'test.storeSetting')).rejects.toThrow(
                'SettingsStoreScopes.store is not available in a Seller context',
            );
            const setRes = await settingsStoreService.set(sellerInStoreACtx, 'test.storeSetting', 'seller');
            expect(setRes.result).toBe(false);

            const storeACtx = await ctxService.create({
                apiType: 'admin',
                channelOrToken: 'test-store-a-token',
            });
            expect(await settingsStoreService.get(storeACtx, 'test.storeSetting')).toBe('store-a-value');
        });

        it('keeps a channel-scoped value per Store, and not in a context without a Store or in a Seller context', async () => {
            const ctxService = server.app.get(RequestContextService);
            const settingsStoreService = server.app.get(SettingsStoreService);
            const storeACtx = await ctxService.create({
                apiType: 'admin',
                channelOrToken: 'test-store-a-token',
            });
            const storeBCtx = await ctxService.create({
                apiType: 'admin',
                channelOrToken: 'test-store-b-token',
            });
            expect((await settingsStoreService.set(storeACtx, 'test.channelSetting', 'a')).result).toBe(true);
            expect((await settingsStoreService.set(storeBCtx, 'test.channelSetting', 'b')).result).toBe(true);
            expect(await settingsStoreService.get(storeACtx, 'test.channelSetting')).toBe('a');
            expect(await settingsStoreService.get(storeBCtx, 'test.channelSetting')).toBe('b');
            // The key is the id of the Channel the Store mirrors, as before 4.0
            const entries = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(SettingsStoreEntry)
                .find({ where: { key: 'test.channelSetting' } });
            expect(entries.map(e => e.scope).sort()).toEqual(
                [`channel:${storeAId.replace('T_', '')}`, `channel:${storeBId.replace('T_', '')}`].sort(),
            );

            // Both of these used to fall back to the default Channel, and so to the default Store's value
            const globalNoStoreCtx = await ctxService.create({ apiType: 'admin', isGlobal: true });
            expect(globalNoStoreCtx.store).toBeUndefined();
            await expect(settingsStoreService.get(globalNoStoreCtx, 'test.channelSetting')).rejects.toThrow(
                'SettingsStoreScopes.channel requires a Store-scoped RequestContext',
            );
            const seller = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Seller)
                .findOneOrFail({ where: {} });
            const sellerCtx = await ctxService.create({ apiType: 'admin', seller });
            const setRes = await settingsStoreService.set(sellerCtx, 'test.channelSetting', 'seller');
            expect(setRes.result).toBe(false);
            expect(setRes.error).toContain(
                'SettingsStoreScopes.channel is not available in a Seller context',
            );
        });
    });

    describe('User and Store scoped fields', () => {
        it('should store separate values per user per Store', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setStoreHeader(undefined);
            adminClient.setChannelToken('test-store-a-token');

            // Set value as superadmin in Store A
            await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.userAndStoreSetting', value: 'superadmin-store-a' },
            });

            // Switch to Store B
            adminClient.setChannelToken('test-store-b-token');
            // Should not see Store A value
            const { getSettingsStoreValue: emptyValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.userAndStoreSetting',
                },
            );
            expect(emptyValue).toBeNull();

            // Set different value for superadmin in Store B
            await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.userAndStoreSetting', value: 'superadmin-store-b' },
            });

            // Switch to test2 user in Store B
            await adminClient.asUserWithCredentials('test2@test.com', 'password');
            adminClient.setChannelToken('test-store-b-token');

            // Should not see superadmin's value
            const { getSettingsStoreValue: emptyUserValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.userAndStoreSetting',
                },
            );
            expect(emptyUserValue).toBeNull();

            // Set value for test2 user in Store B
            await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.userAndStoreSetting', value: 'test2-store-b' },
            });

            // Verify all combinations maintain separate values
            const { getSettingsStoreValue: test2TestValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.userAndStoreSetting',
                },
            );
            expect(test2TestValue).toBe('test2-store-b');

            // Switch back to superadmin in Store B
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken('test-store-b-token');
            const { getSettingsStoreValue: superadminTestValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.userAndStoreSetting',
                },
            );
            expect(superadminTestValue).toBe('superadmin-store-b');

            // Switch to Store A
            adminClient.setChannelToken('test-store-a-token');
            const { getSettingsStoreValue: superadminStoreAValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.userAndStoreSetting',
                },
            );
            expect(superadminStoreAValue).toBe('superadmin-store-a');
        });

        it('should throw when accessing a userAndStore-scoped field without a Store or without an authenticated user', async () => {
            const ctxService = server.app.get(RequestContextService);
            const settingsStoreService = server.app.get(SettingsStoreService);

            // Unauthenticated context (even with a Store) throws
            const unauthStoreCtx = await ctxService.create({
                apiType: 'admin',
                channelOrToken: 'test-store-a-token',
            });
            expect(unauthStoreCtx.activeUserId).toBeUndefined();
            expect(unauthStoreCtx.store).toBeDefined();

            await expect(
                settingsStoreService.get(unauthStoreCtx, 'test.userAndStoreSetting'),
            ).rejects.toThrow('SettingsStoreScopes.userAndStore requires an authenticated user');
            const setUnauthRes = await settingsStoreService.set(
                unauthStoreCtx,
                'test.userAndStoreSetting',
                'should-fail',
            );
            expect(setUnauthRes.result).toBe(false);
            expect(setUnauthRes.error).toContain(
                'SettingsStoreScopes.userAndStore requires an authenticated user',
            );

            // Authenticated user in a global context without a Store throws
            const authGlobalNoStoreCtx = await ctxService.create({
                apiType: 'admin',
                isGlobal: true,
                user: { id: 1 } as any,
            });
            expect(authGlobalNoStoreCtx.activeUserId).toBe(1);
            expect(authGlobalNoStoreCtx.store).toBeUndefined();

            await expect(
                settingsStoreService.get(authGlobalNoStoreCtx, 'test.userAndStoreSetting'),
            ).rejects.toThrow('SettingsStoreScopes.userAndStore requires a Store-scoped RequestContext');
            const setGlobalRes = await settingsStoreService.set(
                authGlobalNoStoreCtx,
                'test.userAndStoreSetting',
                'should-fail',
            );
            expect(setGlobalRes.result).toBe(false);
            expect(setGlobalRes.error).toContain(
                'SettingsStoreScopes.userAndStore requires a Store-scoped RequestContext',
            );

            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });
    });

    describe('Bulk operations', () => {
        it('should get multiple values', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const result = await adminClient.query(getSettingsStoreValuesDocument, {
                keys: ['test.globalSetting', 'test.userSetting'],
            });

            expect(result.getSettingsStoreValues).toEqual({
                'test.globalSetting': 'global-value',
                'test.userSetting': 'superadmin-value',
            });
        });

        it('should set multiple values', async () => {
            await adminClient.asSuperAdmin();

            const { setSettingsStoreValues } = await adminClient.query(setSettingsStoreValuesDocument, {
                inputs: [
                    { key: 'test.bulk1', value: 'bulk-value-1' },
                    { key: 'test.bulk2', value: 'bulk-value-2' },
                ],
            });
            expect(setSettingsStoreValues).toHaveLength(2);
            expect(setSettingsStoreValues[0].result).toBe(true);
            expect(setSettingsStoreValues[0].key).toBe('test.bulk1');
            expect(setSettingsStoreValues[1].result).toBe(true);
            expect(setSettingsStoreValues[1].key).toBe('test.bulk2');

            const result = await adminClient.query(getSettingsStoreValuesDocument, {
                keys: ['test.bulk1', 'test.bulk2'],
            });

            expect(result.getSettingsStoreValues).toEqual({
                'test.bulk1': 'bulk-value-1',
                'test.bulk2': 'bulk-value-2',
            });
        });
    });

    describe('Complex data types', () => {
        it('should handle JSON objects', async () => {
            await adminClient.asSuperAdmin();

            const complexData = {
                nested: {
                    array: [1, 2, 3],
                    boolean: true,
                    null: null,
                },
                string: 'test',
            };

            await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.complexData', value: complexData },
            });

            const { getSettingsStoreValue } = await adminClient.query(getSettingsStoreValueDocument, {
                key: 'test.complexData',
            });

            expect(getSettingsStoreValue).toEqual(complexData);
        });
    });

    describe('Validation', () => {
        it('should validate values according to field config', async () => {
            await adminClient.asSuperAdmin();

            // Try to set invalid theme value - should return structured error result
            const invalidResult = await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.validatedField', value: 'invalid-value' },
            });
            expect(invalidResult.setSettingsStoreValue.result).toBe(false);
            expect(invalidResult.setSettingsStoreValue.key).toBe('test.validatedField');
            expect(invalidResult.setSettingsStoreValue.error).toContain('Validation failed');

            // Set valid value should work
            const { setSettingsStoreValue } = await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.validatedField', value: 'valid-option' },
            });
            expect(setSettingsStoreValue.result).toBe(true);
            expect(setSettingsStoreValue.error).toBeNull();
        });
    });

    describe('Readonly fields', () => {
        it('should prevent modification of readonly fields', async () => {
            await adminClient.asSuperAdmin();

            const { setSettingsStoreValue } = await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.readonlyField', value: 'attempt-change' },
            });
            expect(setSettingsStoreValue.result).toBe(false);
            expect(setSettingsStoreValue.key).toBe('test.readonlyField');
            expect(setSettingsStoreValue.error).toContain('readonly');
        });
    });

    describe('Permission handling', () => {
        it('should reject users without required permissions', async () => {
            await adminClient.asSuperAdmin();

            // Create a role with limited permissions (no CreateAdministrator permission)
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'limited-role',
                    description: 'Limited permissions role',
                    permissions: [Permission.Authenticated, Permission.ReadAdministrator], // No CreateAdministrator
                },
            });

            // Create a user with limited permissions
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Limited',
                    lastName: 'User',
                    emailAddress: 'limited@test.com',
                    password: 'password',
                    roleIds: [createRole.id],
                },
            });

            // Switch to limited user
            await adminClient.asUserWithCredentials('limited@test.com', 'password');

            // Try to access admin-only field - should get null (no access)
            const { getSettingsStoreValue: deniedValue } = await adminClient.query(
                getSettingsStoreValueDocument,
                {
                    key: 'test.adminOnlyField',
                },
            );
            expect(deniedValue).toBeNull();

            // Try to set admin-only field - should return structured error result
            const { setSettingsStoreValue } = await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.adminOnlyField', value: 'denied-value' },
            });
            expect(setSettingsStoreValue.result).toBe(false);
            expect(setSettingsStoreValue.key).toBe('test.adminOnlyField');
            expect(setSettingsStoreValue.error).toContain('Insufficient permissions');
        });

        it('should allow users with required permissions', async () => {
            await adminClient.asSuperAdmin();

            // SuperAdmin should have all permissions
            const { setSettingsStoreValue } = await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.adminOnlyField', value: 'admin-value' },
            });
            expect(setSettingsStoreValue.result).toBe(true);
            expect(setSettingsStoreValue.key).toBe('test.adminOnlyField');
            expect(setSettingsStoreValue.error).toBeNull();

            const { getSettingsStoreValue } = await adminClient.query(getSettingsStoreValueDocument, {
                key: 'test.adminOnlyField',
            });
            expect(getSettingsStoreValue).toBe('admin-value');
        });
    });

    describe('Invalid key handling', () => {
        it('should gracefully handle getting invalid keys', async () => {
            await adminClient.asSuperAdmin();

            try {
                await adminClient.query(getSettingsStoreValueDocument, {
                    key: 'invalid.nonExistentKey',
                });
                expect.fail('Should have thrown an error for invalid key');
            } catch (error) {
                expect((error as Error).message).toContain('not registered');
            }
        });

        it('should gracefully handle setting invalid keys', async () => {
            await adminClient.asSuperAdmin();

            const { setSettingsStoreValue } = await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'invalid.nonExistentKey', value: 'some-value' },
            });
            expect(setSettingsStoreValue.result).toBe(false);
            expect(setSettingsStoreValue.key).toBe('invalid.nonExistentKey');
            expect(setSettingsStoreValue.error).toContain('not registered');
        });
    });

    describe('Bulk operations with mixed keys', () => {
        it('should handle bulk get with one valid, one invalid key', async () => {
            await adminClient.asSuperAdmin();

            try {
                await adminClient.query(getSettingsStoreValuesDocument, {
                    keys: ['test.globalSetting', 'invalid.nonExistentKey'],
                });
                expect.fail('Should have thrown an error for invalid key in bulk operation');
            } catch (error) {
                expect((error as Error).message).toContain('not registered');
            }
        });

        it('should handle bulk set with one valid, one invalid key', async () => {
            await adminClient.asSuperAdmin();

            const { setSettingsStoreValues } = await adminClient.query(setSettingsStoreValuesDocument, {
                inputs: [
                    { key: 'test.bulk1', value: 'valid-value' },
                    { key: 'invalid.nonExistentKey', value: 'invalid-value' },
                ],
            });

            expect(setSettingsStoreValues).toHaveLength(2);
            expect(setSettingsStoreValues[0].result).toBe(true);
            expect(setSettingsStoreValues[0].key).toBe('test.bulk1');
            expect(setSettingsStoreValues[0].error).toBeNull();

            expect(setSettingsStoreValues[1].result).toBe(false);
            expect(setSettingsStoreValues[1].key).toBe('invalid.nonExistentKey');
            expect(setSettingsStoreValues[1].error).toContain('not registered');
        });

        it('should handle bulk operations with permission-restricted keys', async () => {
            await adminClient.asSuperAdmin();

            // First set a value as admin
            await adminClient.query(setSettingsStoreValueDocument, {
                input: { key: 'test.adminOnlyField', value: 'admin-bulk-value' },
            });

            // Switch to limited user
            await adminClient.asUserWithCredentials('limited@test.com', 'password');

            // Try bulk get with mix of accessible and restricted keys
            const { getSettingsStoreValues } = await adminClient.query(getSettingsStoreValuesDocument, {
                keys: ['test.globalSetting', 'test.adminOnlyField'],
            });

            // Should only return values for accessible keys
            expect(getSettingsStoreValues).toEqual({
                'test.globalSetting': 'global-value',
                // adminOnlyField should be omitted due to permissions
            });

            // Try bulk set with mix of accessible and restricted keys
            const { setSettingsStoreValues } = await adminClient.query(setSettingsStoreValuesDocument, {
                inputs: [
                    { key: 'test.globalSetting', value: 'new-global-value' },
                    { key: 'test.adminOnlyField', value: 'denied-value' },
                ],
            });

            expect(setSettingsStoreValues).toHaveLength(2);
            expect(setSettingsStoreValues[0].result).toBe(true);
            expect(setSettingsStoreValues[0].key).toBe('test.globalSetting');
            expect(setSettingsStoreValues[0].error).toBeNull();

            expect(setSettingsStoreValues[1].result).toBe(false);
            expect(setSettingsStoreValues[1].key).toBe('test.adminOnlyField');
            expect(setSettingsStoreValues[1].error).toContain('Insufficient permissions');
        });
    });

    describe('Orphaned entries cleanup', () => {
        let settingsStoreService: SettingsStoreService;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            // Get the SettingsStoreService directly from the application
            try {
                settingsStoreService = server.app.get(SettingsStoreService);
            } catch (error) {
                // eslint-disable-next-line no-console
                console.error('Failed to get SettingsStoreService:', error);
                // Try getting it from the service module
                settingsStoreService = server.app.get('SettingsStoreService');
            }
        });

        it('should identify orphaned entries', async () => {
            // Insert some orphaned entries directly into the database
            const connection = server.app.get(TransactionalConnection);
            const repo = connection.rawConnection.getRepository(SettingsStoreEntry);

            // Create entries with keys that don't have field definitions
            await repo.save([
                {
                    key: 'orphaned.oldSetting1',
                    value: 'old-value-1',
                    scope: '',
                    updatedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000), // 8 days ago
                },
                {
                    key: 'orphaned.oldSetting2',
                    value: { complex: 'object', array: [1, 2, 3] },
                    scope: 'user:123',
                    updatedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000), // 10 days ago
                },
                {
                    key: 'orphaned.recentSetting',
                    value: 'recent-value',
                    scope: '',
                    updatedAt: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000), // 1 day ago
                },
            ]);

            // Test finding orphaned entries older than 7 days
            const orphanedEntries = await settingsStoreService.findOrphanedEntries({
                olderThan: '7d',
                maxDeleteCount: 100,
            });

            expect(orphanedEntries.length).toBe(2); // Should find the 8-day and 10-day old entries
            expect(orphanedEntries.map(e => e.key)).toEqual(
                expect.arrayContaining(['orphaned.oldSetting1', 'orphaned.oldSetting2']),
            );
            expect(orphanedEntries.find(e => e.key === 'orphaned.oldSetting1')?.scope).toBe('');
            expect(orphanedEntries.find(e => e.key === 'orphaned.oldSetting2')?.scope).toBe('user:123');
            expect(orphanedEntries.find(e => e.key === 'orphaned.oldSetting2')?.valuePreview).toContain(
                'complex',
            );
        });

        it('should perform dry-run cleanup', async () => {
            const result = await settingsStoreService.cleanupOrphanedEntries({
                olderThan: '7d',
                dryRun: true,
                maxDeleteCount: 100,
            });

            expect(result.dryRun).toBe(true);
            expect(result.deletedCount).toBe(2); // Should find 2 entries to delete
            expect(result.deletedEntries.length).toBeLessThanOrEqual(10); // Sample entries

            // Verify entries are still in database (dry run shouldn't delete)
            const connection = server.app.get(TransactionalConnection);
            const repo = connection.rawConnection.getRepository(SettingsStoreEntry);
            const remainingEntries = await repo.find({
                where: [{ key: 'orphaned.oldSetting1' }, { key: 'orphaned.oldSetting2' }],
            });
            expect(remainingEntries.length).toBe(2);
        });

        it('should actually cleanup orphaned entries', async () => {
            const result = await settingsStoreService.cleanupOrphanedEntries({
                olderThan: '7d',
                dryRun: false,
                maxDeleteCount: 100,
                batchSize: 50,
            });

            expect(result.dryRun).toBe(false);
            expect(result.deletedCount).toBe(2);
            expect(result.deletedEntries.length).toBeLessThanOrEqual(10);

            // Verify entries are actually deleted from database
            const connection = server.app.get(TransactionalConnection);
            const repo = connection.rawConnection.getRepository(SettingsStoreEntry);
            const remainingEntries = await repo.find({
                where: [{ key: 'orphaned.oldSetting1' }, { key: 'orphaned.oldSetting2' }],
            });
            expect(remainingEntries.length).toBe(0);

            // Recent entry should still exist (not old enough)
            const recentEntry = await repo.findOne({ where: { key: 'orphaned.recentSetting' } });
            expect(recentEntry).not.toBeNull();
        });

        it('should respect age thresholds with ms package formats', async () => {
            // Create entries of different ages
            const connection = server.app.get(TransactionalConnection);
            const repo = connection.rawConnection.getRepository(SettingsStoreEntry);

            await repo.save([
                {
                    key: 'orphaned.veryOld',
                    value: 'very-old',
                    scope: '',
                    updatedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000), // 30 days ago
                },
                {
                    key: 'orphaned.somewhartOld',
                    value: 'somewhat-old',
                    scope: '',
                    updatedAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000), // 5 days ago
                },
            ]);

            // Test different ms package formats
            const old10d = await settingsStoreService.findOrphanedEntries({ olderThan: '10d' });
            expect(old10d.map(e => e.key)).toContain('orphaned.veryOld');
            expect(old10d.map(e => e.key)).not.toContain('orphaned.somewhartOld');

            const old3d = await settingsStoreService.findOrphanedEntries({ olderThan: '3 days' });
            expect(old3d.map(e => e.key)).toContain('orphaned.veryOld');
            expect(old3d.map(e => e.key)).toContain('orphaned.somewhartOld');

            const old1w = await settingsStoreService.findOrphanedEntries({ olderThan: '1w' });
            expect(old1w.map(e => e.key)).toContain('orphaned.veryOld');
            expect(old1w.map(e => e.key)).not.toContain('orphaned.somewhartOld');

            // Cleanup
            await settingsStoreService.cleanupOrphanedEntries({ olderThan: '1d' });
        });
    });
});

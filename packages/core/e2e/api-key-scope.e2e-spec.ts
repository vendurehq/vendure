import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { SUPER_ADMIN_ROLE_CODE } from '@vendure/common/lib/shared-constants';
import { ApiKeyService, RequestContextService, TransactionalConnection, User } from '@vendure/core';
import { CreatedStore, createStore, createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { assignRolesToUserDocument } from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { globalScope, sellerScope, storeScope } from './utils/role-scope';

/**
 * The scope of an API key comes only from the role assignments of its User: global, in a Store or
 * for a Seller. A key belongs to no Store, so it can be presented in any Store and holds only what
 * its assignments give it there.
 */
describe('API-key scope', () => {
    const config = testConfig();
    config.authOptions.tokenMethod = ['cookie', 'bearer', 'api-key'];

    const { server, adminClient } = createTestEnvironment(config);
    const adminApiUrl = () =>
        `http://localhost:${config.apiOptions.port}/${String(config.apiOptions.adminApiPath)}`;
    const apiKeyHeader = String(config.authOptions.apiKeyHeaderKey);
    const channelTokenHeader = String(config.apiOptions.salesChannelTokenKey);
    const DEFAULT_TOKEN = 'e2e-default-channel';

    let storeB: CreatedStore;
    let readerRoleId: string;
    let globalKey: { apiKey: string; entityId: string };
    let storeBKey: { apiKey: string; entityId: string };
    let emptyKeyId: string;
    const storeBAdmin = { emailAddress: 'scope-b-admin@test.com', password: 'test' };

    /** Reads the products list in a Store with a raw API key: it needs `ReadCatalog` there. */
    async function canReadCatalog(apiKey: string, channelToken: string): Promise<boolean> {
        const response = await fetch(adminApiUrl(), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                [apiKeyHeader]: apiKey,
                [channelTokenHeader]: channelToken,
            },
            body: JSON.stringify({ query: '{ products { totalItems } }' }),
        }).then(res => res.json() as Promise<{ errors?: unknown }>);
        return !response.errors;
    }

    async function getApiKeyUser(id: string) {
        const { apiKey } = await adminClient.query(GET_API_KEY_USER, { id });
        if (!apiKey) {
            throw new Error('Expected the API key to exist');
        }
        return apiKey;
    }

    function keyInput(
        name: string,
        roleAssignments?: Array<{
            roleId: string;
            scope: { kind: 'GLOBAL' | 'STORE' | 'SELLER'; storeId?: string | null; sellerId?: string | null };
        }>,
    ) {
        return {
            roleAssignments,
            translations: [{ languageCode: LanguageCode.en, name }],
        };
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        storeB = await createStore(adminClient, {
            code: 'scope-b',
            token: 'scope-b-token',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.GBP,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });

        const { createRole } = await adminClient.query(CREATE_ROLE, {
            input: {
                code: 'catalog-reader',
                description: '',
                permissions: [Permission.ReadCatalog],
            },
        });
        readerRoleId = createRole.id;

        ({ createApiKey: globalKey } = await adminClient.query(CREATE_API_KEY, {
            input: keyInput('global key', [{ roleId: readerRoleId, scope: globalScope }]),
        }));
        ({ createApiKey: storeBKey } = await adminClient.query(CREATE_API_KEY, {
            input: keyInput('store B key', [{ roleId: readerRoleId, scope: storeScope(storeB.storeId) }]),
        }));
        const { createApiKey: empty } = await adminClient.query(CREATE_API_KEY, {
            input: keyInput('key without roles'),
        });
        emptyKeyId = empty.entityId;

        // A Store B admin who manages API keys in Store B
        const { createRole: storeBRole } = await adminClient.query(CREATE_ROLE, {
            input: {
                code: 'store-b-key-manager',
                description: '',
                permissions: [Permission.ReadCatalog, Permission.ReadApiKey, Permission.CreateApiKey],
            },
        });
        await adminClient.query(CREATE_ADMINISTRATOR, {
            input: {
                ...storeBAdmin,
                firstName: 'B',
                lastName: 'Admin',
                roleAssignments: [{ roleId: storeBRole.id, scope: storeScope(storeB.storeId) }],
            },
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('a key with a global role holds its permissions in every Store', async () => {
        expect(await canReadCatalog(globalKey.apiKey, DEFAULT_TOKEN)).toBe(true);
        expect(await canReadCatalog(globalKey.apiKey, storeB.token)).toBe(true);
    });

    it('a key with a Store role holds its permissions in that Store only', async () => {
        expect(await canReadCatalog(storeBKey.apiKey, storeB.token)).toBe(true);
        expect(await canReadCatalog(storeBKey.apiKey, DEFAULT_TOKEN)).toBe(false);
    });

    it(
        'a key cannot hold SuperAdmin',
        assertThrowsWithMessage(async () => {
            await adminClient.asSuperAdmin();
            const { roles } = await adminClient.query(GET_ROLES);
            const superAdmin = roles.items.find(r => r.code === SUPER_ADMIN_ROLE_CODE);
            if (!superAdmin) {
                throw new Error('Expected the SuperAdmin role to exist');
            }
            await adminClient.query(CREATE_API_KEY, {
                input: keyInput('super key', [{ roleId: superAdmin.id, scope: globalScope }]),
            });
        }, 'The SuperAdmin role cannot be granted to an API key'),
    );

    it('a key can be given a role for a Seller', async () => {
        await adminClient.asSuperAdmin();
        const { createSeller } = await adminClient.query(CREATE_SELLER, { input: { name: 'Key seller' } });
        const { createApiKey } = await adminClient.query(CREATE_API_KEY, {
            input: keyInput('seller key', [{ roleId: readerRoleId, scope: storeScope(storeB.storeId) }]),
        });
        const apiKey = await getApiKeyUser(createApiKey.entityId);
        const { assignRolesToUser } = await adminClient.query(assignRolesToUserDocument, {
            input: {
                userId: apiKey.user.id,
                assignments: [{ roleId: readerRoleId, scope: sellerScope(createSeller.id) }],
            },
        });

        expect(assignRolesToUser.roleAssignments.map(a => a.scope.kind).sort()).toEqual(['SELLER', 'STORE']);
    });

    it('a key created in a Store with roleIds holds the roles in that Store', async () => {
        await adminClient.asSuperAdmin();
        adminClient.setChannelToken(storeB.token);
        const { createApiKey } = await adminClient.query(CREATE_API_KEY, {
            input: {
                roleIds: [readerRoleId],
                translations: [{ languageCode: LanguageCode.en, name: 'b key' }],
            },
        });
        adminClient.setChannelToken(DEFAULT_TOKEN);
        const apiKey = await getApiKeyUser(createApiKey.entityId);

        expect(apiKey.user.roleAssignments.map(a => a.scope)).toEqual([
            { kind: 'STORE', storeId: storeB.storeId, sellerId: null },
        ]);
    });

    describe('visibility', () => {
        beforeAll(async () => {
            adminClient.setChannelToken(storeB.token);
            await adminClient.asUserWithCredentials(storeBAdmin.emailAddress, storeBAdmin.password);
        });

        afterAll(async () => {
            adminClient.setChannelToken(DEFAULT_TOKEN);
            await adminClient.asSuperAdmin();
        });

        it('a Store admin sees the keys of their Store, not global keys or keys without roles', async () => {
            const { apiKeys } = await adminClient.query(GET_API_KEYS);
            const ids = apiKeys.items.map(k => k.id);

            expect(ids).toContain(storeBKey.entityId);
            expect(ids).not.toContain(globalKey.entityId);
            expect(ids).not.toContain(emptyKeyId);
        });

        it('a Store admin cannot read a key by id when it is not in their Store', async () => {
            expect((await adminClient.query(GET_API_KEY_USER, { id: globalKey.entityId })).apiKey).toBeNull();
            expect((await adminClient.query(GET_API_KEY_USER, { id: emptyKeyId })).apiKey).toBeNull();
        });

        it('the owner of a key without roles sees it', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(DEFAULT_TOKEN);
            const { apiKeys } = await adminClient.query(GET_API_KEYS);

            expect(apiKeys.items.map(k => k.id)).toContain(emptyKeyId);
        });
    });

    // A key without role assignments belongs to no Store. Seeing it takes the owner or a global
    // ReadApiKey, and changing it takes the matching permission globally too.
    describe('a key without roles', () => {
        const partialAdmin = { emailAddress: 'scope-partial@test.com', password: 'test' };
        const globalManager = { emailAddress: 'scope-global-manager@test.com', password: 'test' };

        beforeAll(async () => {
            // Roles with a global scope are assigned in a global context
            adminClient.setChannelToken(null);
            await adminClient.asSuperAdmin();
            const { createRole: readRole } = await adminClient.query(CREATE_ROLE, {
                input: { code: 'key-reader', description: '', permissions: [Permission.ReadApiKey] },
            });
            const { createRole: storeManageRole } = await adminClient.query(CREATE_ROLE, {
                input: {
                    code: 'key-store-manager',
                    description: '',
                    permissions: [Permission.UpdateApiKey, Permission.DeleteApiKey],
                },
            });
            const { createRole: globalManageRole } = await adminClient.query(CREATE_ROLE, {
                input: {
                    code: 'key-global-manager',
                    description: '',
                    permissions: [Permission.ReadApiKey, Permission.UpdateApiKey, Permission.DeleteApiKey],
                },
            });
            await adminClient.query(CREATE_ADMINISTRATOR, {
                input: {
                    ...partialAdmin,
                    firstName: 'Partial',
                    lastName: 'Admin',
                    roleAssignments: [
                        { roleId: readRole.id, scope: globalScope },
                        { roleId: storeManageRole.id, scope: storeScope(storeB.storeId) },
                    ],
                },
            });
            await adminClient.query(CREATE_ADMINISTRATOR, {
                input: {
                    ...globalManager,
                    firstName: 'Global',
                    lastName: 'Manager',
                    roleAssignments: [{ roleId: globalManageRole.id, scope: globalScope }],
                },
            });
        });

        afterAll(async () => {
            adminClient.setChannelToken(DEFAULT_TOKEN);
            await adminClient.asSuperAdmin();
        });

        async function newKeyWithoutRoles(): Promise<string> {
            adminClient.setChannelToken(DEFAULT_TOKEN);
            await adminClient.asSuperAdmin();
            const { createApiKey } = await adminClient.query(CREATE_API_KEY, {
                input: keyInput('another key without roles'),
            });
            return createApiKey.entityId;
        }

        it('a global ReadApiKey holder sees it, but changing it needs the global permission', async () => {
            const keyId = await newKeyWithoutRoles();
            adminClient.setChannelToken(storeB.token);
            await adminClient.asUserWithCredentials(partialAdmin.emailAddress, partialAdmin.password);

            const { apiKeys } = await adminClient.query(GET_API_KEYS);
            expect(apiKeys.items.map(k => k.id)).toContain(keyId);

            // UpdateApiKey and DeleteApiKey are held in Store B only, which is not enough for a key
            // which belongs to no Store
            await assertThrowsWithMessage(async () => {
                await adminClient.query(UPDATE_API_KEY, {
                    input: {
                        id: keyId,
                        translations: [{ languageCode: LanguageCode.en, name: 'renamed' }],
                    },
                });
            }, 'No ApiKey with the id')();
            await assertThrowsWithMessage(async () => {
                await adminClient.query(ROTATE_API_KEY, { id: keyId });
            }, 'No ApiKey with the id')();
            await assertThrowsWithMessage(async () => {
                await adminClient.query(DELETE_API_KEYS, { ids: [keyId] });
            }, 'No ApiKey with the id')();
        });

        it('a global holder of the matching permissions changes it', async () => {
            const keyId = await newKeyWithoutRoles();
            adminClient.setChannelToken(DEFAULT_TOKEN);
            await adminClient.asUserWithCredentials(globalManager.emailAddress, globalManager.password);

            const { updateApiKey } = await adminClient.query(UPDATE_API_KEY, {
                input: { id: keyId, translations: [{ languageCode: LanguageCode.en, name: 'renamed' }] },
            });
            expect(updateApiKey.id).toBe(keyId);
            const { rotateApiKey } = await adminClient.query(ROTATE_API_KEY, { id: keyId });
            expect(rotateApiKey.apiKey).toBeTruthy();
            const { deleteApiKeys } = await adminClient.query(DELETE_API_KEYS, { ids: [keyId] });
            expect(deleteApiKeys[0].result).toBe('DELETED');
        });

        it('enforces UpdateApiKey at target scopes in deprecated updateApiKey(roleIds)', async () => {
            adminClient.setChannelToken(null);
            await adminClient.asSuperAdmin();
            const { createRole: keyReaderRole } = await adminClient.query(CREATE_ROLE, {
                input: {
                    code: 'api-key-scope-check-reader',
                    description: '',
                    permissions: [Permission.ReadApiKey],
                },
            });
            const { createApiKey: scopedStoreBKey } = await adminClient.query(CREATE_API_KEY, {
                input: {
                    ...keyInput('store-b-key'),
                    roleAssignments: [{ roleId: keyReaderRole.id, scope: storeScope(storeB.storeId) }],
                },
            });

            // Fetch superAdminRole while still SuperAdmin
            const { roles } = await adminClient.query(GET_ROLES);
            const superAdminRole = roles.items.find(r => r.code === SUPER_ADMIN_ROLE_CODE);
            if (!superAdminRole) {
                throw new Error('SuperAdmin role not found');
            }

            // partialAdmin holds ReadApiKey globally (so they can manage scopedStoreBKey and can grant
            // keyReaderRole globally) and UpdateApiKey in storeB ONLY.
            // 1) In storeB, trying to add SuperAdmin (global scope) via deprecated roleIds must fail
            //    with ForbiddenError because partialAdmin lacks global UpdateApiKey.
            adminClient.setChannelToken(storeB.token);
            await adminClient.asUserWithCredentials(partialAdmin.emailAddress, partialAdmin.password);
            await assertThrowsWithMessage(async () => {
                await adminClient.query(UPDATE_API_KEY, {
                    input: {
                        id: scopedStoreBKey.entityId,
                        roleIds: [keyReaderRole.id, superAdminRole.id],
                    },
                });
            }, 'You are not currently authorized to perform this action')();

            // 2) Even in a global context where partialAdmin CAN grant keyReaderRole globally,
            //    replaceRolesFromRoleIds must reject because partialAdmin lacks global UpdateApiKey.
            const connection = server.app.get(TransactionalConnection);
            const partialUser = await connection.rawConnection
                .getRepository(User)
                .findOneOrFail({ where: { identifier: partialAdmin.emailAddress } });
            const globalCtx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', user: partialUser, isGlobal: true });
            const apiKeyService = server.app.get(ApiKeyService);
            await assertThrowsWithMessage(async () => {
                await apiKeyService.update(globalCtx, {
                    id: scopedStoreBKey.entityId.replace('T_', ''),
                    roleIds: [keyReaderRole.id.replace('T_', '')],
                });
            }, 'error.forbidden')();
        });
    });
});

const CREATE_API_KEY = graphql(`
    mutation ScopeCreateApiKey($input: CreateApiKeyInput!) {
        createApiKey(input: $input) {
            apiKey
            entityId
        }
    }
`);

const UPDATE_API_KEY = graphql(`
    mutation ScopeUpdateApiKey($input: UpdateApiKeyInput!) {
        updateApiKey(input: $input) {
            id
        }
    }
`);

const ROTATE_API_KEY = graphql(`
    mutation ScopeRotateApiKey($id: ID!) {
        rotateApiKey(id: $id) {
            apiKey
        }
    }
`);

const DELETE_API_KEYS = graphql(`
    mutation ScopeDeleteApiKeys($ids: [ID!]!) {
        deleteApiKeys(ids: $ids) {
            result
        }
    }
`);

const CREATE_ROLE = graphql(`
    mutation ScopeCreateRole($input: CreateRoleInput!) {
        createRole(input: $input) {
            id
        }
    }
`);

const CREATE_ADMINISTRATOR = graphql(`
    mutation ScopeCreateAdministrator($input: CreateAdministratorInput!) {
        createAdministrator(input: $input) {
            id
        }
    }
`);

const CREATE_SELLER = graphql(`
    mutation ScopeCreateSeller($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`);

const GET_ROLES = graphql(`
    query ScopeGetRoles {
        roles(options: { take: 100 }) {
            items {
                id
                code
            }
        }
    }
`);

const GET_API_KEYS = graphql(`
    query ScopeApiKeys {
        apiKeys(options: { take: 100 }) {
            items {
                id
            }
        }
    }
`);

const GET_API_KEY_USER = graphql(`
    query ScopeApiKeyUser($id: ID!) {
        apiKey(id: $id) {
            id
            user {
                id
                roleAssignments {
                    scope {
                        kind
                        storeId
                        sellerId
                    }
                }
            }
        }
    }
`);

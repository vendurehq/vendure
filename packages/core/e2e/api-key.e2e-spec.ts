import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    DeletionResult,
    HistoryEntryType,
    LanguageCode,
    OwnerKind,
    Permission,
} from '@vendure/common/lib/generated-types';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { createAdministratorDocument, setAdministratorEnabledDocument } from './graphql/shared-definitions';

describe('ApiKey resolver', () => {
    const config = testConfig();
    config.authOptions.tokenMethod = ['cookie', 'bearer', 'api-key'];

    const { server, adminClient } = createTestEnvironment(config);
    const adminApiUrl = () =>
        `http://localhost:${config.apiOptions.port}/${String(config.apiOptions.adminApiPath)}`;

    let createdApiKeyId: string;
    // API keys cannot hold the SuperAdmin Role, so the keys hold every other permission
    let fullAccessRoleId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        const nonAssignable: string[] = [
            Permission.SuperAdmin,
            Permission.Owner,
            Permission.Public,
            Permission.Authenticated,
        ];
        const { createRole } = await adminClient.query(CREATE_ROLE, {
            input: {
                code: 'full-access',
                description: 'Every permission except SuperAdmin',
                permissions: Object.values(Permission).filter(p => !nonAssignable.includes(p)),
            },
        });
        fullAccessRoleId = createRole.id;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('createApiKey', async ({ expect }) => {
        const result = await adminClient.query(CREATE_API_KEY, {
            input: {
                roleAssignments: [{ roleId: fullAccessRoleId, scope: { kind: OwnerKind.GLOBAL } }],
                translations: [{ languageCode: LanguageCode.en, name: 'Test API Key' }],
            },
        });
        expect(result.createApiKey.apiKey).toBeDefined();
        createdApiKeyId = result.createApiKey.entityId;
    });

    it('apiKey', async ({ expect }) => {
        const result = await adminClient.query(API_KEY, { id: createdApiKeyId });
        expect(result.apiKey).toBeDefined();
        expect(result.apiKey?.id).toBe(createdApiKeyId);
        expect(result.apiKey?.name).toBe('Test API Key');
        expect(result.apiKey?.translations.find(t => t.languageCode === LanguageCode.en)).toBeDefined();
    });

    it('apiKeys', async ({ expect }) => {
        const result = await adminClient.query(API_KEYS);
        expect(result.apiKeys.items.length).toBeGreaterThan(0);
        expect(result.apiKeys.items.some((k: any) => k.id === createdApiKeyId)).toBe(true);
    });

    it('updateApiKey', async ({ expect }) => {
        const result = await adminClient.query(UPDATE_API_KEY, {
            input: {
                id: createdApiKeyId,
                // TODO roles
                translations: [
                    { languageCode: LanguageCode.en, name: 'Updated API Key' },
                    { languageCode: LanguageCode.de, name: 'Neuer Eintrag' },
                ],
            },
        });
        expect(result.updateApiKey.id).toBe(createdApiKeyId);
        expect(result.updateApiKey.name).toBe('Updated API Key');
        expect(result.updateApiKey.translations.find(t => t.languageCode === LanguageCode.de)?.name).toBe(
            'Neuer Eintrag',
        );
    });

    it('deleteApiKey', async ({ expect }) => {
        const result = await adminClient.query(DELETE_API_KEY, { ids: [createdApiKeyId] });
        expect(result.deleteApiKeys?.[0]?.result).toBe(DeletionResult.DELETED);
        // Should not be found anymore
        const { apiKey } = await adminClient.query(API_KEY, { id: createdApiKeyId });
        expect(apiKey).toBeNull();
    });

    it('rotateApiKey', async ({ expect }) => {
        const apiKey = await adminClient.query(CREATE_API_KEY, {
            input: {
                roleAssignments: [{ roleId: fullAccessRoleId, scope: { kind: OwnerKind.GLOBAL } }],
                translations: [{ languageCode: LanguageCode.en, name: 'Test API Key' }],
            },
        });
        const result = await adminClient.query(ROTATE_API_KEY, { id: apiKey.createApiKey.entityId });
        expect(result.rotateApiKey.apiKey).toBeDefined();
        expect(apiKey.createApiKey.apiKey).not.toBe(result.rotateApiKey.apiKey);
    });

    it('API-Key usage life cycle: Read, Rotate, Delete', async ({ expect }) => {
        const { apiKey, entityId } = (
            await adminClient.query(CREATE_API_KEY, {
                input: {
                    roleAssignments: [{ roleId: fullAccessRoleId, scope: { kind: OwnerKind.GLOBAL } }],
                    translations: [{ languageCode: LanguageCode.en, name: 'Test API Key' }],
                },
            })
        ).createApiKey;

        type _fetchResponse =
            | {
                  data?: { activeScope?: { store?: { code?: string } | null } };
                  errors?: any[];
              }
            | undefined;

        const fetchConfig = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                [String(config.authOptions.apiKeyHeaderKey)]: apiKey,
            },
            body: '{ "query": "query { activeScope { store { code } } }" }',
        };

        // (1/4): Successfully read

        const readOk01 = (await fetch(adminApiUrl(), fetchConfig).then(res => res.json())) as _fetchResponse;
        expect(readOk01?.data?.activeScope?.store?.code).toBe('default-store');

        // (2/4): Fail to read due to rotation of key

        const rotate = await adminClient.query(ROTATE_API_KEY, { id: entityId });
        const readErr01 = (await fetch(adminApiUrl(), fetchConfig).then(res => res.json())) as _fetchResponse;
        expect(readErr01?.errors).toBeDefined();
        expect(readErr01?.data?.activeScope?.store?.code).toBeUndefined();

        // (3/4): Successfully read via rotated key

        fetchConfig.headers[String(config.authOptions.apiKeyHeaderKey)] = rotate.rotateApiKey.apiKey;
        const readOk02 = (await fetch(adminApiUrl(), fetchConfig).then(res => res.json())) as _fetchResponse;
        expect(readOk02?.data?.activeScope?.store?.code).toBe('default-store');

        // (4/4): Fail to read due to deletion

        const deletion = await adminClient.query(DELETE_API_KEY, { ids: [entityId] });
        expect(deletion.deleteApiKeys?.[0]?.result).toBe(DeletionResult.DELETED);

        const readErr02 = (await fetch(adminApiUrl(), fetchConfig).then(res => res.json())) as _fetchResponse;
        expect(readErr02?.errors).toBeDefined();
        expect(readErr02?.data?.activeScope?.store?.code).toBeUndefined();
    });

    // The API-Key session's user is a synthetic "API-Key user" which has no Administrator row.
    // AdministratorService.resolveActorAdministrator() falls back to the key's `owner`, so that
    // HistoryEntry.administrator is attributed to the Administrator who created the key rather
    // than being null.
    it('HistoryEntry created via API-Key is attributed to the key owner', async ({ expect }) => {
        const { apiKey } = (
            await adminClient.query(CREATE_API_KEY, {
                input: {
                    roleAssignments: [{ roleId: fullAccessRoleId, scope: { kind: OwnerKind.GLOBAL } }],
                    translations: [{ languageCode: LanguageCode.en, name: 'Audit trail key' }],
                },
            })
        ).createApiKey;

        const { activeAdministrator } = await adminClient.query(GET_ACTIVE_ADMINISTRATOR);
        const ownerAdministratorId = activeAdministrator?.id;
        expect(ownerAdministratorId).toBeDefined();

        const { customers } = await adminClient.query(GET_CUSTOMER_LIST);
        const customerId = customers.items[0].id;

        type AddNoteResponse =
            | {
                  data?: { addNoteToCustomer?: { id?: string } };
                  errors?: any[];
              }
            | undefined;

        const addNoteResult = (await fetch(adminApiUrl(), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                [String(config.authOptions.apiKeyHeaderKey)]: apiKey,
            },
            body: JSON.stringify({
                query: `mutation AddNote($input: AddNoteToCustomerInput!) {
                    addNoteToCustomer(input: $input) { id }
                }`,
                variables: {
                    input: { id: customerId, note: 'note via api-key', isPublic: false },
                },
            }),
        }).then(res => res.json())) as AddNoteResponse;

        expect(addNoteResult?.errors).toBeUndefined();
        expect(addNoteResult?.data?.addNoteToCustomer?.id).toBe(customerId);

        const { customer } = await adminClient.query(GET_CUSTOMER_HISTORY, {
            id: customerId,
            options: {
                filter: { type: { eq: HistoryEntryType.CUSTOMER_NOTE } },
            },
        });

        const noteEntry = customer?.history.items.find(
            entry => (entry.data as { note?: string } | null)?.note === 'note via api-key',
        );
        expect(noteEntry).toBeDefined();
        expect(noteEntry?.administrator?.id).toBe(ownerAdministratorId);
    });

    // The attribution fallback must not leak into authorization: `updateActiveAdministrator` is
    // only gated by Permission.Owner, so if the owner's Administrator were resolvable from an
    // API-Key session, any key holder could overwrite the owner's password.
    it('API-Key session cannot update the owner Administrator via updateActiveAdministrator', async ({
        expect,
    }) => {
        const { createRole } = await adminClient.query(CREATE_ROLE, {
            input: {
                code: 'restricted-api-key-role',
                description: 'Restricted role',
                permissions: [Permission.ReadCatalog],
            },
        });

        const { apiKey } = (
            await adminClient.query(CREATE_API_KEY, {
                input: {
                    roleAssignments: [{ roleId: createRole.id, scope: { kind: OwnerKind.GLOBAL } }],
                    translations: [{ languageCode: LanguageCode.en, name: 'Restricted key' }],
                },
            })
        ).createApiKey;

        type UpdateActiveAdministratorResponse =
            | {
                  data?: { updateActiveAdministrator?: { id?: string; firstName?: string } | null };
                  errors?: any[];
              }
            | undefined;

        const result = (await fetch(adminApiUrl(), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                [String(config.authOptions.apiKeyHeaderKey)]: apiKey,
            },
            body: JSON.stringify({
                query: `mutation UpdateActiveAdmin($input: UpdateActiveAdministratorInput!) {
                    updateActiveAdministrator(input: $input) { id firstName }
                }`,
                variables: {
                    input: { firstName: 'Pwned', password: 'not-the-real-password' },
                },
            }),
        }).then(res => res.json())) as UpdateActiveAdministratorResponse;

        // The API-Key user has no Administrator of its own, so the resolver finds nothing to
        // update and the mutation is a no-op. Since `updateActiveAdministrator` is non-nullable,
        // that no-op surfaces as a GraphQL error rather than a null result.
        expect(result?.data?.updateActiveAdministrator).toBeFalsy();
        expect(result?.errors?.[0]?.message).toContain(
            'Cannot return null for non-nullable field Mutation.updateActiveAdministrator',
        );

        // The owner Administrator is untouched...
        const { activeAdministrator } = await adminClient.query(GET_ACTIVE_ADMINISTRATOR);
        expect(activeAdministrator?.firstName).not.toBe('Pwned');

        // ...and in particular their password was not rotated, i.e. the original credentials
        // still authenticate.
        await adminClient.asSuperAdmin();
        const { activeAdministrator: afterReAuthentication } =
            await adminClient.query(GET_ACTIVE_ADMINISTRATOR);
        expect(afterReAuthentication?.id).toBeDefined();
    });

    // Disabling an Administrator does not affect the API keys they created. A key is
    // treated as a credential of the store, not as a personal token of its owner.
    it('API-Key keeps working while its owner is disabled', async ({ expect }) => {
        await adminClient.asSuperAdmin();
        const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
            input: {
                emailAddress: 'key-owner@test.com',
                firstName: 'Key',
                lastName: 'Owner',
                password: 'test',
                roleAssignments: [{ roleId: fullAccessRoleId, scope: { kind: OwnerKind.GLOBAL } }],
            },
        });
        await adminClient.asUserWithCredentials('key-owner@test.com', 'test');
        const { apiKey } = (
            await adminClient.query(CREATE_API_KEY, {
                input: {
                    roleAssignments: [{ roleId: fullAccessRoleId, scope: { kind: OwnerKind.GLOBAL } }],
                    translations: [{ languageCode: LanguageCode.en, name: 'Key of a disabled owner' }],
                },
            })
        ).createApiKey;

        const readActiveStore = async () =>
            (await fetch(adminApiUrl(), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    [String(config.authOptions.apiKeyHeaderKey)]: apiKey,
                },
                body: '{ "query": "query { activeScope { store { code } } }" }',
            }).then(res => res.json())) as {
                data?: { activeScope?: { store?: { code?: string } | null } };
                errors?: any[];
            };

        // Used once first, so that the key's session is in the session cache
        expect((await readActiveStore()).data?.activeScope?.store?.code).toBe('default-store');

        await adminClient.asSuperAdmin();
        await adminClient.query(setAdministratorEnabledDocument, {
            id: createAdministrator.id,
            enabled: false,
        });
        expect((await readActiveStore()).data?.activeScope?.store?.code).toBe('default-store');
    });
});

export const CREATE_API_KEY = graphql(`
    mutation CreateApiKey($input: CreateApiKeyInput!) {
        createApiKey(input: $input) {
            apiKey
            entityId
        }
    }
`);

export const API_KEY = graphql(`
    query ApiKey($id: ID!) {
        apiKey(id: $id) {
            id
            name
            translations {
                id
                languageCode
                name
            }
        }
    }
`);

export const API_KEYS = graphql(`
    query ApiKeys($options: ApiKeyListOptions) {
        apiKeys(options: $options) {
            items {
                id
                name
            }
            totalItems
        }
    }
`);

export const UPDATE_API_KEY = graphql(`
    mutation UpdateApiKey($input: UpdateApiKeyInput!) {
        updateApiKey(input: $input) {
            id
            name
            translations {
                id
                languageCode
                name
            }
        }
    }
`);

export const DELETE_API_KEY = graphql(`
    mutation DeleteApiKey($ids: [ID!]!) {
        deleteApiKeys(ids: $ids) {
            result
            message
        }
    }
`);

export const ROTATE_API_KEY = graphql(`
    mutation RotateApiKey($id: ID!) {
        rotateApiKey(id: $id) {
            apiKey
        }
    }
`);

export const GET_ACTIVE_ADMINISTRATOR = graphql(`
    query ApiKeyTestActiveAdministrator {
        activeAdministrator {
            id
            firstName
        }
    }
`);

export const CREATE_ROLE = graphql(`
    mutation ApiKeyTestCreateRole($input: CreateRoleInput!) {
        createRole(input: $input) {
            id
        }
    }
`);

export const GET_CUSTOMER_LIST = graphql(`
    query ApiKeyTestCustomerList {
        customers(options: { take: 1 }) {
            items {
                id
            }
        }
    }
`);

export const GET_CUSTOMER_HISTORY = graphql(`
    query ApiKeyTestCustomerHistory($id: ID!, $options: HistoryEntryListOptions) {
        customer(id: $id) {
            id
            history(options: $options) {
                items {
                    id
                    type
                    data
                    administrator {
                        id
                    }
                }
            }
        }
    }
`);

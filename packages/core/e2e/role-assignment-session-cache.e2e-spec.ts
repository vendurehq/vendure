import { initialData } from '@tools/e2e/e2e-initial-data';
import { withE2eSlot } from '@tools/e2e/e2e-slot';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { DEFAULT_APIKEY_HEADER_KEY } from '@vendure/common/lib/shared-constants';
import {
    CACHED_SESSION_USER_SHAPE_VERSION,
    CachedSession,
    ConfigService,
    CustomerStoreLinkService,
    DefaultCachePlugin,
    InMemorySessionCacheStrategy,
    mergeConfig,
    RedisCachePlugin,
    RequestContextService,
    VendureConfig,
} from '@vendure/core';
import {
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    SimpleGraphQLClient,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import {
    assignRolesToUserDocument,
    createAdministratorDocument,
    createRoleDocument,
    getAdministratorsDocument,
    getCustomerListDocument,
    getProductListDocument,
    removeRolesFromUserDocument,
    updateProductDocument,
} from './graphql/shared-definitions';
import { globalScope, storeScope } from './utils/role-scope';

const MeDocument = graphql(`
    query SessionCacheMe {
        me {
            identifier
            scopes {
                stores {
                    storeId
                }
            }
        }
    }
`);

/**
 * Permission changes take effect on the next request of a live session. The
 * RoleAssignment security matrix checks this with the default session cache (the
 * DefaultSessionCacheStrategy over the in-memory CacheStrategy). This suite runs the same
 * scenarios against the other session caches a deployment can use: the
 * InMemorySessionCacheStrategy, the SQL CacheStrategy of the DefaultCachePlugin, and Redis.
 */

async function isRedisAvailable(host: string, port: number): Promise<boolean> {
    try {
        const IORedis = await import('ioredis').then(m => m.default);
        const testClient = new IORedis.Redis({
            host,
            port,
            connectTimeout: 2000,
            lazyConnect: true,
            maxRetriesPerRequest: 1,
        });
        await testClient.ping();
        await testClient.quit();
        return true;
    } catch (error) {
        return false;
    }
}

const redisHost = '127.0.0.1';
const redisPort = process.env.CI ? +(process.env.E2E_REDIS_PORT || 6379) : 6379;
const PASSWORD = 'test';
const FORBIDDEN = 'You are not currently authorized to perform this action';

const createApiKeyDocument = graphql(`
    mutation SessionCacheCreateApiKey($input: CreateApiKeyInput!) {
        createApiKey(input: $input) {
            apiKey
            entityId
        }
    }
`);

const roleAssignmentsOfUserDocument = graphql(`
    query SessionCacheRoleAssignments($options: RoleAssignmentListOptions) {
        roleAssignments(options: $options) {
            items {
                userId
                role {
                    code
                }
            }
        }
    }
`);

describe('Role assignment changes reach live sessions with each session cache', async () => {
    const redisAvailable = await isRedisAvailable(redisHost, redisPort);
    if (!redisAvailable) {
        // eslint-disable-next-line no-console
        console.warn(`Redis server not available at ${redisHost}:${redisPort}. Skipping the Redis variant.`);
    }

    // The SQL variant runs first: on sqljs the first environment's schema is cached for the
    // file, and only the DefaultCachePlugin adds the cache table.
    const variants: Array<{ name: string; config: Partial<VendureConfig>; skip?: boolean }> = [
        {
            name: 'DefaultSessionCacheStrategy over the SQL CacheStrategy',
            config: { plugins: [DefaultCachePlugin.init({})] },
        },
        {
            name: 'InMemorySessionCacheStrategy',
            config: { authOptions: { sessionCacheStrategy: new InMemorySessionCacheStrategy() } },
        },
        {
            name: 'DefaultSessionCacheStrategy over Redis',
            config: {
                plugins: [
                    RedisCachePlugin.init({
                        // The Redis server is shared by the e2e tests of all checkouts on the machine.
                        namespace: withE2eSlot('vendure-cache'),
                        redisOptions: { host: redisHost, port: redisPort },
                    }),
                ],
            },
            skip: !redisAvailable,
        },
    ];

    for (const variant of variants) {
        describe.skipIf(variant.skip)(variant.name, () => {
            const config = mergeConfig(testConfig(), {
                ...variant.config,
                authOptions: { ...variant.config.authOptions, tokenMethod: ['bearer', 'api-key'] },
            });
            const { server, adminClient, shopClient } = createTestEnvironment(config);
            const adminApiUrl = () =>
                `http://localhost:${config.apiOptions.port}/${config.apiOptions.adminApiPath ?? 'admin-api'}`;
            // The administrator under test keeps a live session here while adminClient, as the
            // SuperAdmin, changes its assignments.
            const victimClient = new SimpleGraphQLClient(config, adminApiUrl);

            const A = 'T_1';
            let B_TOKEN: string;
            let B_STORE_ID: string;
            let catalogRoleId: string;
            let adminReaderRoleId: string;
            let productId: string;
            let victim: { userId: string; email: string };
            let apiKey: { key: string; userId: string };

            type Scope = typeof globalScope | ReturnType<typeof storeScope>;
            const grant = (userId: string, roleId: string, scope: Scope = storeScope(A)) =>
                adminClient.query(assignRolesToUserDocument, {
                    input: { userId, assignments: [{ roleId, scope }] },
                });
            const revoke = (userId: string, roleId: string, scope: Scope = storeScope(A)) =>
                adminClient.query(removeRolesFromUserDocument, {
                    input: { userId, assignments: [{ roleId, scope }] },
                });
            const updateProduct = (client: SimpleGraphQLClient) =>
                client.query(updateProductDocument, { input: { id: productId, enabled: true } });
            const listProducts = (client: SimpleGraphQLClient) =>
                client.query(getProductListDocument, { options: { take: 1 } });

            async function loginVictim() {
                await victimClient.asUserWithCredentials(victim.email, PASSWORD);
                victimClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }

            beforeAll(async () => {
                await server.init({
                    initialData,
                    productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
                    customerCount: 1,
                });
                await adminClient.asSuperAdmin();

                ({ token: B_TOKEN, storeId: B_STORE_ID } = await createStore(adminClient, {
                    code: 'channel-b',
                    token: 'channel-b-token',
                    defaultLanguageCode: LanguageCode.en,
                    currencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                }));

                const { createRole: catalogRole } = await adminClient.query(createRoleDocument, {
                    input: {
                        code: 'catalog',
                        description: '',
                        permissions: [Permission.ReadCatalog, Permission.UpdateCatalog],
                    },
                });
                catalogRoleId = catalogRole.id;
                const { createRole: adminReaderRole } = await adminClient.query(createRoleDocument, {
                    input: {
                        code: 'admin-reader',
                        description: '',
                        permissions: [Permission.ReadAdministrator],
                    },
                });
                adminReaderRoleId = adminReaderRole.id;

                const email = 'victim@cache.test';
                const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                    input: {
                        firstName: 'Victim',
                        lastName: 'Cache',
                        emailAddress: email,
                        password: PASSWORD,
                        roleAssignments: [{ roleId: catalogRoleId, scope: storeScope(A) }],
                    },
                });
                victim = { userId: createAdministrator.user.id, email };

                const { createApiKey } = await adminClient.query(createApiKeyDocument, {
                    input: {
                        roleAssignments: [{ roleId: catalogRoleId, scope: storeScope(A) }],
                        translations: [{ languageCode: LanguageCode.en, name: 'cache-key' }],
                    },
                });
                const { roleAssignments } = await adminClient.query(roleAssignmentsOfUserDocument, {});
                const keyUser = roleAssignments.items.find(
                    item => item.role.code === 'catalog' && item.userId !== victim.userId,
                );
                if (!keyUser) {
                    throw new Error('Expected to find the API-key user');
                }
                apiKey = { key: createApiKey.apiKey, userId: keyUser.userId };

                const { products } = await listProducts(adminClient);
                productId = products.items[0].id;
            }, TEST_SETUP_TIMEOUT_MS);

            afterAll(async () => {
                await server.destroy();
            });

            it('a removal is effective on the next request of a live session', async () => {
                await loginVictim();
                await updateProduct(victimClient);

                await revoke(victim.userId, catalogRoleId);
                await expect(updateProduct(victimClient)).rejects.toThrow(FORBIDDEN);

                await grant(victim.userId, catalogRoleId);
            });

            it('a removal of a global assignment is effective on the next request of a live session', async () => {
                await grant(victim.userId, catalogRoleId, globalScope);
                await revoke(victim.userId, catalogRoleId);
                await loginVictim();
                await updateProduct(victimClient);

                await revoke(victim.userId, catalogRoleId, globalScope);
                await expect(updateProduct(victimClient)).rejects.toThrow(FORBIDDEN);

                await grant(victim.userId, catalogRoleId);
            });

            it('a removal is effective on the next request of an API-key session', async () => {
                const keyClient = new SimpleGraphQLClient(config, adminApiUrl);
                (keyClient as any).headers[DEFAULT_APIKEY_HEADER_KEY] = apiKey.key;
                keyClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                await listProducts(keyClient);

                await revoke(apiKey.userId, catalogRoleId);
                await expect(listProducts(keyClient)).rejects.toThrow(FORBIDDEN);

                await grant(apiKey.userId, catalogRoleId);
            });

            it('a removal is effective after a channel switch mid-session', async () => {
                await loginVictim();
                victimClient.setSalesChannelToken(B_TOKEN);
                await listProducts(victimClient).catch(() => undefined);
                victimClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

                await revoke(victim.userId, catalogRoleId);
                await expect(listProducts(victimClient)).rejects.toThrow(FORBIDDEN);

                await grant(victim.userId, catalogRoleId);
            });

            it('a new grant is effective without logging in again', async () => {
                await loginVictim();
                await expect(victimClient.query(getAdministratorsDocument, {})).rejects.toThrow(FORBIDDEN);

                await grant(victim.userId, adminReaderRoleId);
                const { administrators } = await victimClient.query(getAdministratorsDocument, {});
                // Only the victim: the SuperAdmin's assignment is not one the victim could grant
                expect(administrators.totalItems).toBe(1);
                expect(administrators.items.map(item => item.emailAddress)).toEqual([victim.email]);

                await revoke(victim.userId, adminReaderRoleId);
            });

            // A session cached by an earlier version stores its permissions per Channel. Read with
            // the current shape it would grant nothing, so it must be read from the database again.
            it('a cached session in the pre-v4.0 shape is treated as stale', async () => {
                await loginVictim();
                await updateProduct(victimClient);
                const cache = server.app.get(ConfigService).authOptions.sessionCacheStrategy;
                const token = victimClient.getAuthToken();
                const cached = (await cache.get(token)) as CachedSession;
                expect(cached.user?.shapeVersion).toBe(CACHED_SESSION_USER_SHAPE_VERSION);

                const legacyUser = {
                    id: cached.user?.id,
                    identifier: cached.user?.identifier,
                    verified: cached.user?.verified,
                    channelPermissions: [],
                };
                await cache.set({ ...cached, user: legacyUser as any });

                await updateProduct(victimClient);
                const refreshed = (await cache.get(token)) as CachedSession;
                expect(refreshed.user?.shapeVersion).toBe(CACHED_SESSION_USER_SHAPE_VERSION);
                expect(refreshed.user?.storePermissions.map(e => String(e.storeId))).toEqual(['1']);
            });

            // A global assignment is resolved once, as the user's global permissions, and a check
            // applies them to any Store. So a Store created after the session was cached is covered
            // by the cached entry itself.
            it('a global assignment covers a Store created after the session was cached', async () => {
                await grant(victim.userId, adminReaderRoleId, globalScope);
                await loginVictim();
                await victimClient.query(getAdministratorsDocument, {});
                const cache = server.app.get(ConfigService).authOptions.sessionCacheStrategy;
                const token = victimClient.getAuthToken();
                const cachedBefore = (await cache.get(token)) as CachedSession;

                const laterStore = await createStore(adminClient, {
                    code: 'channel-later',
                    token: 'channel-later-token',
                    defaultLanguageCode: LanguageCode.en,
                    currencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                });
                const laterStoreId = Number(laterStore.storeId.replace('T_', ''));
                expect(cachedBefore.user?.storePermissions.map(e => Number(e.storeId))).not.toContain(
                    laterStoreId,
                );
                // Creating a Channel clears the session cache. Put the entry cached before the
                // Store existed back, so that the check below reads it. Its active Store, Market
                // and SalesChannel are the new Store's already, or the visit would re-serialize the
                // session.
                const laterCtx = await server.app
                    .get(RequestContextService)
                    .create({ apiType: 'admin', salesChannelToken: laterStore.token });
                const reinstated: CachedSession = {
                    ...cachedBefore,
                    activeStoreId: laterCtx.store?.id,
                    activeMarketId: laterCtx.market?.id,
                    activeSalesChannelId: laterCtx.salesChannel?.id,
                };
                await cache.set(reinstated);

                victimClient.setSalesChannelToken(laterStore.token);
                const { administrators } = await victimClient.query(getAdministratorsDocument, {});
                // Only the victim: the SuperAdmin's assignment is not one the victim could grant
                expect(administrators.totalItems).toBe(1);
                expect(administrators.items.map(item => item.emailAddress)).toEqual([victim.email]);
                const after = (await cache.get(token)) as CachedSession;
                expect(after.user).toEqual(cachedBefore.user);
                expect(after.cacheExpiry).toBe(cachedBefore.cacheExpiry);

                victimClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                await revoke(victim.userId, adminReaderRoleId, globalScope);
            });

            // A Customer holds Authenticated on the Channels of the Stores it is linked to. The first
            // visit to a Channel links the Customer and re-serializes the cached session
            // (SessionService.setActiveChannel); unlinking evicts it.
            it('a customer gains Authenticated on a channel on their first visit', async () => {
                const { customers } = await adminClient.query(getCustomerListDocument, {
                    options: { take: 1 },
                });
                const customer = customers.items[0];
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                await shopClient.asUserWithCredentials(customer.emailAddress, PASSWORD);
                shopClient.setSalesChannelToken(B_TOKEN);

                const { me } = await shopClient.query(MeDocument);
                expect(me?.scopes.stores.map(s => s.storeId)).toContain(B_STORE_ID);
            });

            it('unlinking the customer from the store is effective on the next request', async () => {
                const { customers } = await adminClient.query(getCustomerListDocument, {
                    options: { take: 1 },
                });
                const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
                await server.app
                    .get(CustomerStoreLinkService)
                    .unlinkFromStore(
                        ctx,
                        customers.items[0].id.replace('T_', ''),
                        B_STORE_ID.replace('T_', ''),
                    );

                // The eviction runs after the transaction commits, so allow it a moment
                let denied = false;
                for (let attempt = 0; attempt < 20 && !denied; attempt++) {
                    denied = await shopClient.query(MeDocument).then(
                        () => false,
                        (e: Error) => e.message.includes(FORBIDDEN),
                    );
                    if (!denied) {
                        await new Promise(resolve => setTimeout(resolve, 100));
                    }
                }
                expect(denied).toBe(true);
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            });
        });
    }
});

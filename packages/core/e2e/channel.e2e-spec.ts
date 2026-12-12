/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CreateChannelInput,
    CurrencyCode,
    DeletionResult,
    ErrorCode,
    LanguageCode,
    Permission,
} from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE, SUPER_ADMIN_ROLE_CODE } from '@vendure/common/lib/shared-constants';
import { ChannelService, RequestContextService } from '@vendure/core';
import {
    createErrorResultGuard,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import { ResultOf } from 'gql.tada';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import {
    assignProductToChannelDocument,
    createAdministratorDocument,
    createChannelDocument,
    createRoleDocument,
    deleteChannelDocument,
    getChannelsDocument,
    getCustomerListDocument,
    getProductListDocument,
    getProductWithVariantsDocument,
    MeDocument,
    updateChannelDocument,
} from './graphql/shared-definitions';
import { getActiveOrderDocument } from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { globalScope, storeScope } from './utils/role-scope';

describe('Channels', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());
    const SECOND_CHANNEL_TOKEN = 'second_channel_token';

    let customerUser: ResultOf<typeof getCustomerListDocument>['customers']['items'][number];

    type ChannelFragment = Exclude<
        ResultOf<typeof createChannelDocument>['createChannel'],
        { errorCode: unknown }
    >;

    const channelGuard: ErrorResultGuard<ChannelFragment> = createErrorResultGuard(
        input => !!input.defaultLanguageCode,
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        const { customers } = await adminClient.query(getCustomerListDocument, {
            options: { take: 1 },
        });
        customerUser = customers.items[0];
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('createChannel returns error result defaultLanguageCode not available', async () => {
        const { createChannel } = await adminClient.query(createChannelDocument, {
            input: {
                code: 'second-channel',
                token: SECOND_CHANNEL_TOKEN,
                defaultLanguageCode: LanguageCode.zh,
                defaultCurrencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
        });
        channelGuard.assertErrorResult(createChannel);

        expect(createChannel.message).toBe(
            'Language "zh" is not available. First enable it via GlobalSettings and try again',
        );
        expect(createChannel.errorCode).toBe(ErrorCode.LANGUAGE_NOT_AVAILABLE_ERROR);
        expect(createChannel.languageCode).toBe('zh');
    });

    it('create a new Channel', async () => {
        const { createChannel } = await adminClient.query(createChannelDocument, {
            input: {
                code: 'second-channel',
                token: SECOND_CHANNEL_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
        });
        channelGuard.assertSuccess(createChannel);

        expect(createChannel).toEqual({
            id: 'T_2',
            code: 'second-channel',
            token: SECOND_CHANNEL_TOKEN,
            availableCurrencyCodes: ['GBP'],
            defaultCurrencyCode: 'GBP',
            defaultLanguageCode: 'en',
            defaultShippingZone: {
                id: 'T_1',
            },
            defaultTaxZone: {
                id: 'T_1',
            },
            pricesIncludeTax: true,
        });
    });

    it('superadmin has all permissions on new channel', async () => {
        const { me } = await adminClient.query(MeDocument);

        expect(me!.channels.length).toBe(2);

        const secondChannelData = me!.channels.find(c => c.token === SECOND_CHANNEL_TOKEN);
        const nonOwnerPermissions = Object.values(Permission).filter(
            p => p !== Permission.Owner && p !== Permission.Public,
        );
        expect(secondChannelData!.permissions.sort()).toEqual([...nonOwnerPermissions].sort());
    });

    it('writes no superadmin role assignment for the new channel', async () => {
        const { roleAssignments } = await adminClient.query(getRoleAssignmentsDocument);

        // The SuperAdmin role is held globally, in one row; access to the new channel's Store is
        // derived at check time.
        const superAdminScopes = roleAssignments.items
            .filter(assignment => assignment.role.code === SUPER_ADMIN_ROLE_CODE)
            .map(assignment => assignment.scope);

        expect(superAdminScopes).toEqual([globalScope]);
    });

    it('customer permissions derive from channel membership', async () => {
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await shopClient.asUserWithCredentials(customerUser.emailAddress, 'test');
        const { me } = await shopClient.query(MeDocument);

        // The customer is a member of the default channel only, so the new channel does
        // not appear: creating a channel does not grant every customer access to it.
        expect(me!.channels).toEqual([
            {
                code: DEFAULT_CHANNEL_CODE,
                permissions: ['Authenticated'],
                token: E2E_DEFAULT_CHANNEL_TOKEN,
            },
        ]);
    });

    it('visiting a channel assigns the customer to it and grants Authenticated there', async () => {
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await shopClient.asUserWithCredentials(customerUser.emailAddress, 'test');

        shopClient.setChannelToken(SECOND_CHANNEL_TOKEN);
        const { me } = await shopClient.query(MeDocument);
        expect(me!.channels.length).toBe(2);

        expect(me!.channels).toEqual([
            {
                code: DEFAULT_CHANNEL_CODE,
                permissions: ['Authenticated'],
                token: E2E_DEFAULT_CHANNEL_TOKEN,
            },
            {
                code: 'second-channel',
                permissions: ['Authenticated'],
                token: SECOND_CHANNEL_TOKEN,
            },
        ]);

        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    });

    // Channels created programmatically via channelService.create() (e.g. by a plugin
    // during bootstrap or a migration) must not lock the SuperAdmin out. SuperAdmin access is
    // global, so no assignment is needed for the new Channel.
    it('superadmin has permissions on channel created via channelService.create()', async () => {
        const channelService = server.app.get(ChannelService);
        const requestContextService = server.app.get(RequestContextService);
        const ctx = await requestContextService.create({ apiType: 'admin' });

        const programmaticChannel = await channelService.create(ctx, {
            code: 'programmatic-channel',
            token: 'programmatic-channel-token',
            defaultLanguageCode: LanguageCode.en,
            defaultCurrencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
        } as CreateChannelInput);

        expect('id' in programmaticChannel).toBe(true);
        if (!('id' in programmaticChannel)) return;

        await adminClient.asSuperAdmin();
        const { me } = await adminClient.query(MeDocument);

        const programmaticChannelData = me!.channels.find(c => c.token === 'programmatic-channel-token');
        const nonOwnerPermissions = Object.values(Permission).filter(
            p => p !== Permission.Owner && p !== Permission.Public,
        );
        expect(programmaticChannelData!.permissions.sort()).toEqual([...nonOwnerPermissions].sort());
    });

    // In v4 a Customer holds Authenticated only on the Channels they are a member of, so a
    // Channel created programmatically grants nothing to existing Customers until they join it.
    it('customer has no permissions on a channel created via channelService.create()', async () => {
        await shopClient.asUserWithCredentials(customerUser.emailAddress, 'test');
        const { me } = await shopClient.query(MeDocument);

        const programmaticChannelData = me!.channels.find(c => c.token === 'programmatic-channel-token');
        expect(programmaticChannelData).toBeUndefined();

        // Clean up so subsequent tests are not affected by the extra channel
        const channelService = server.app.get(ChannelService);
        const requestContextService = server.app.get(RequestContextService);
        const ctx = await requestContextService.create({ apiType: 'admin' });
        const channel = await channelService.getChannelFromToken('programmatic-channel-token');
        await channelService.delete(ctx, channel.id);
    });

    // #988 — Channels are cached per token, so create, update and delete must clear the cache
    it('getChannelFromToken reflects created, updated and deleted Channels', async () => {
        const channelService = server.app.get(ChannelService);
        const requestContextService = server.app.get(RequestContextService);
        const ctx = await requestContextService.create({ apiType: 'admin' });

        await expect(channelService.getChannelFromToken('late-channel-token')).rejects.toThrow(
            'error.channel-not-found',
        );

        await channelService.create(ctx, {
            code: 'late-channel',
            token: 'late-channel-token',
            defaultLanguageCode: LanguageCode.en,
            defaultCurrencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
        } as CreateChannelInput);
        const channel = await channelService.getChannelFromToken('late-channel-token');
        expect(channel.code).toBe('late-channel');

        await channelService.update(ctx, { id: channel.id, token: 'renamed-channel-token' });
        await expect(channelService.getChannelFromToken('late-channel-token')).rejects.toThrow(
            'error.channel-not-found',
        );
        const renamed = await channelService.getChannelFromToken('renamed-channel-token');
        expect(renamed.id).toBe(channel.id);

        await channelService.delete(ctx, channel.id);
        await expect(channelService.getChannelFromToken('renamed-channel-token')).rejects.toThrow(
            'error.channel-not-found',
        );
    });

    it('createAdministrator stores the role grant as an assignment on the second channel', async () => {
        // The role is a channel-agnostic template (covered in role.e2e-spec); the channel
        // scope is expressed per user at assignment time.
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                description: 'second channel admin',
                code: 'second-channel-admin',
                permissions: [
                    Permission.ReadCatalog,
                    Permission.ReadSettings,
                    Permission.ReadAdministrator,
                    Permission.CreateAdministrator,
                    Permission.UpdateAdministrator,
                ],
            },
        });

        const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Admin',
                lastName: 'Two',
                emailAddress: 'admin2@test.com',
                password: 'test',
                roleAssignments: [{ roleId: createRole.id, scope: storeScope('T_2') }],
            },
        });

        expect(createAdministrator.user.roles.map(r => r.description)).toEqual(['second channel admin']);
    });

    describe('setting defaultLanguage', () => {
        it('returns error result if languageCode not in availableLanguages', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { updateChannel } = await adminClient.query(updateChannelDocument, {
                input: {
                    id: 'T_1',
                    defaultLanguageCode: LanguageCode.zh,
                },
            });
            channelGuard.assertErrorResult(updateChannel);

            expect(updateChannel.message).toBe(
                'Language "zh" is not available. First enable it via GlobalSettings and try again',
            );
            expect(updateChannel.errorCode).toBe(ErrorCode.LANGUAGE_NOT_AVAILABLE_ERROR);
            expect(updateChannel.languageCode).toBe('zh');
        });

        it('allows setting to an available language', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(updateGlobalLanguagesDocument, {
                input: {
                    availableLanguages: [LanguageCode.en, LanguageCode.zh],
                },
            });

            const { updateChannel } = await adminClient.query(updateChannelDocument, {
                input: {
                    id: 'T_1',
                    defaultLanguageCode: LanguageCode.zh,
                },
            });
            channelGuard.assertSuccess(updateChannel);
            expect(updateChannel.defaultLanguageCode).toBe(LanguageCode.zh);
        });
    });

    // OSS-1299 — the stock settings are nullable in the input, so they can be omitted, but a
    // null must not reach the NOT NULL columns
    it(
        'rejects a null outOfStockThreshold',
        assertThrowsWithMessage(async () => {
            await adminClient.query(updateChannelDocument, {
                input: { id: 'T_1', outOfStockThreshold: null },
            });
        }, 'outOfStockThreshold cannot be null'),
    );

    it(
        'rejects a null trackInventory',
        assertThrowsWithMessage(async () => {
            await adminClient.query(updateChannelDocument, {
                input: { id: 'T_1', trackInventory: null },
            });
        }, 'trackInventory cannot be null'),
    );

    it('deleteChannel', async () => {
        const PROD_ID = 'T_1';
        await adminClient.asSuperAdmin();
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

        const { assignProductsToChannel } = await adminClient.query(assignProductToChannelDocument, {
            input: {
                channelId: 'T_2',
                productIds: [PROD_ID],
            },
        });
        expect(assignProductsToChannel[0].channels.map(c => c.id).sort()).toEqual(['T_1', 'T_2']);

        // create a Session on the Channel to be deleted to ensure it gets cleaned up
        shopClient.setChannelToken(SECOND_CHANNEL_TOKEN);
        await shopClient.query(getActiveOrderDocument);

        const { deleteChannel } = await adminClient.query(deleteChannelDocument, {
            id: 'T_2',
        });

        expect(deleteChannel.result).toBe(DeletionResult.DELETED);

        const { channels } = await adminClient.query(getChannelsDocument);
        expect(channels.items.map(c => c.id).sort()).toEqual(['T_1']);

        const { product } = await adminClient.query(getProductWithVariantsDocument, {
            id: PROD_ID,
        });
        expect(product!.channels.map(c => c.id)).toEqual(['T_1']);
    });

    it('Fail to delete the default channel', async () => {
        await adminClient.asSuperAdmin();

        const defaultChannelId = (await adminClient.query(getChannelsDocument)).channels.items.find(
            channel => channel.code === DEFAULT_CHANNEL_CODE,
        )?.id;

        expect(defaultChannelId).not.toBeUndefined();

        const mutation = await adminClient.query(deleteChannelDocument, { id: defaultChannelId! });

        expect(mutation.deleteChannel).toEqual({
            result: DeletionResult.NOT_DELETED,
            message: 'The default Channel cannot be deleted',
        });
    });

    describe('currencyCode support', () => {
        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        it('initial currencyCode values', async () => {
            const { channel } = await adminClient.query(getChannelDocument, {
                id: 'T_1',
            });

            expect(channel?.defaultCurrencyCode).toBe('USD');
            expect(channel?.availableCurrencyCodes).toEqual(['USD']);
        });

        it('setting defaultCurrencyCode adds it to availableCurrencyCodes', async () => {
            const { updateChannel } = await adminClient.query(updateChannelDocument, {
                input: {
                    id: 'T_1',
                    defaultCurrencyCode: CurrencyCode.MYR,
                },
            });
            channelGuard.assertSuccess(updateChannel);
            expect(updateChannel.defaultCurrencyCode).toBe('MYR');
            expect(updateChannel.availableCurrencyCodes).toEqual(['USD', 'MYR']);
        });

        it('setting defaultCurrencyCode adds it to availableCurrencyCodes 2', async () => {
            // As above, but this time we set the availableCurrencyCodes explicitly
            // to exclude the defaultCurrencyCode
            const { updateChannel } = await adminClient.query(updateChannelDocument, {
                input: {
                    id: 'T_1',
                    defaultCurrencyCode: CurrencyCode.AUD,
                    availableCurrencyCodes: [CurrencyCode.GBP],
                },
            });
            channelGuard.assertSuccess(updateChannel);
            expect(updateChannel.defaultCurrencyCode).toBe('AUD');
            expect(updateChannel.availableCurrencyCodes).toEqual(['GBP', 'AUD']);
        });

        it(
            'cannot remove the defaultCurrencyCode from availableCurrencyCodes',
            assertThrowsWithMessage(async () => {
                await adminClient.query(updateChannelDocument, {
                    input: {
                        id: 'T_1',
                        availableCurrencyCodes: [CurrencyCode.GBP],
                    },
                });
            }, 'availableCurrencyCodes must include the defaultCurrencyCode (AUD)'),
        );

        it(
            'specifying an unsupported currencyCode throws',
            assertThrowsWithMessage(async () => {
                await adminClient.query(
                    getProductListDocument,
                    {
                        options: {
                            take: 1,
                        },
                    },
                    { currencyCode: 'JPY' },
                );
            }, 'The currency "JPY" was requested, but the Market of the request uses "AUD"'),
        );
    });
});

const getChannelDocument = graphql(`
    query GetChannel($id: ID!) {
        channel(id: $id) {
            id
            code
            token
            defaultCurrencyCode
            availableCurrencyCodes
            defaultLanguageCode
            availableLanguageCodes
            outOfStockThreshold
            pricesIncludeTax
        }
    }
`);

const updateGlobalLanguagesDocument = graphql(`
    mutation UpdateGlobalLanguages($input: UpdateGlobalSettingsInput!) {
        updateGlobalSettings(input: $input) {
            ... on GlobalSettings {
                id
                availableLanguages
            }
        }
    }
`);

const getRoleAssignmentsDocument = graphql(`
    query GetRoleAssignments {
        roleAssignments {
            items {
                id
                userId
                role {
                    id
                    code
                }
                scope {
                    kind
                    storeId
                    sellerId
                }
            }
        }
    }
`);

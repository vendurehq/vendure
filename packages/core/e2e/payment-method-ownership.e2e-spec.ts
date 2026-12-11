/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { CurrencyCode, DeletionResult, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    Channel,
    DefaultOrderPlacedStrategy,
    mergeConfig,
    migratePaymentMethodOwners,
    Payment,
    PaymentMethod,
    PaymentMethodHandler,
    Refund,
    TransactionalConnection,
} from '@vendure/core';
import {
    createMarket,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { addItemToOrderDocument } from './graphql/shop-definitions';
import { proceedToArrangingPayment } from './utils/test-order-utils';

/**
 * PaymentMethods are owned by one Store, and can be restricted to its Markets. This is a suite of
 * its own because it needs a second Channel and Markets, which the PaymentMethod CRUD suite does
 * not set up.
 */

const STORE_B_TOKEN = 'payment-store-b';

/** Records which method's args the payment was made with. */
const accountHandler = new PaymentMethodHandler({
    code: 'account-handler',
    description: [{ languageCode: LanguageCode.en, value: 'Account' }],
    args: { account: { type: 'string' } },
    createPayment: (ctx, order, amount, args) => ({
        amount,
        state: 'Authorized',
        metadata: { public: { account: args.account } },
    }),
    settlePayment: () => ({ success: true }),
    createRefund: (ctx, input, total, order, payment, args) => ({
        state: 'Settled',
        metadata: { account: args.account },
    }),
});

const CREATE_METHOD = gql`
    mutation CreateMethod($input: CreatePaymentMethodInput!) {
        createPaymentMethod(input: $input) {
            id
            owner {
                storeId
            }
        }
    }
`;
const METHODS = gql`
    query Methods {
        paymentMethods {
            items {
                id
                code
                owner {
                    storeId
                }
            }
        }
    }
`;
const UPDATE_METHOD = gql`
    mutation UpdateMethod($input: UpdatePaymentMethodInput!) {
        updatePaymentMethod(input: $input) {
            id
            markets {
                code
            }
        }
    }
`;
const DELETE_MARKET = gql`
    mutation DeleteMarket($id: ID!) {
        deleteMarket(id: $id) {
            result
        }
    }
`;
const ASSIGN = gql`
    mutation Assign($input: AssignPaymentMethodsToChannelInput!) {
        assignPaymentMethodsToChannel(input: $input) {
            id
        }
    }
`;
const ACTIVE_METHODS = gql`
    query ActiveMethods {
        activePaymentMethods {
            code
        }
    }
`;
const ADD_PAYMENT = gql`
    mutation AddPayment($method: String!) {
        addPaymentToOrder(input: { method: $method, metadata: {} }) {
            ... on Order {
                payments {
                    metadata
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;

function methodInput(code: string, account: string) {
    return {
        code,
        enabled: true,
        handler: { code: accountHandler.code, arguments: [{ name: 'account', value: account }] },
        translations: [{ languageCode: LanguageCode.en, name: code }],
    };
}

describe('PaymentMethod owners and Market restriction', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [accountHandler] },
            orderOptions: { orderPlacedStrategy: new DefaultOrderPlacedStrategy() },
        }),
    );
    let defaultStoreId: string;
    let storeBId: string;
    let sharedId: string;

    beforeAll(async () => {
        await server.init({
            initialData: { ...initialData, paymentMethods: [] },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 2,
        });
        await adminClient.asSuperAdmin();
        const { activeChannel } = await adminClient.query(gql`
            query {
                activeChannel {
                    id
                }
            }
        `);
        defaultStoreId = activeChannel.id;
        ({ storeId: storeBId } = await createStore(adminClient, {
            code: 'payment-b',
            token: STORE_B_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        }));
        await adminClient.query(
            gql`
                mutation ($input: AssignProductsToChannelInput!) {
                    assignProductsToChannel(input: $input) {
                        id
                    }
                }
            `,
            { input: { productIds: ['T_1'], channelId: storeBId } },
        );
        const { shippingMethods } = await adminClient.query(gql`
            query {
                shippingMethods {
                    items {
                        id
                    }
                }
            }
        `);
        await adminClient.query(
            gql`
                mutation ($input: AssignShippingMethodsToChannelInput!) {
                    assignShippingMethodsToChannel(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    shippingMethodIds: shippingMethods.items.map((m: any) => m.id),
                    channelId: storeBId,
                },
            },
        );
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function methodCodes(token: string) {
        shopClient.setChannelToken(token);
        const { activePaymentMethods } = await shopClient.query(ACTIVE_METHODS);
        return activePaymentMethods.map((m: any) => m.code);
    }

    it('gives a method to the Store it is created in, and hides it from other Stores', async () => {
        adminClient.setChannelToken(STORE_B_TOKEN);
        const { createPaymentMethod } = await adminClient.query(CREATE_METHOD, {
            input: methodInput('b-only', 'b'),
        });
        expect(createPaymentMethod.owner.storeId).toBe(storeBId);

        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { createPaymentMethod: own } = await adminClient.query(CREATE_METHOD, {
            input: methodInput('shared', 'default'),
        });
        sharedId = own.id;
        expect(own.owner.storeId).toBe(defaultStoreId);
        // Assigning it to another Store does not make that Store offer it
        await adminClient.query(ASSIGN, { input: { paymentMethodIds: [sharedId], channelId: storeBId } });

        expect(await methodCodes(STORE_B_TOKEN)).toEqual(['b-only']);
        expect(await methodCodes(E2E_DEFAULT_CHANNEL_TOKEN)).toEqual(['shared']);
        adminClient.setChannelToken(STORE_B_TOKEN);
        const { paymentMethods } = await adminClient.query(METHODS);
        expect(paymentMethods.items.map((m: any) => m.code)).toEqual(['b-only']);
        await adminClient.query(
            gql`
                mutation ($id: ID!) {
                    deletePaymentMethod(id: $id) {
                        result
                    }
                }
            `,
            { id: createPaymentMethod.id },
        );
    });

    it('offers a restricted method in its Markets only', async () => {
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const de = await createMarket(adminClient, {
            storeId: defaultStoreId,
            code: 'de',
            currencyCode: CurrencyCode.USD,
        });
        const at = await createMarket(adminClient, {
            storeId: defaultStoreId,
            code: 'at',
            currencyCode: CurrencyCode.USD,
        });
        const { updatePaymentMethod } = await adminClient.query(UPDATE_METHOD, {
            input: { id: sharedId, marketIds: [de.id] },
        });
        expect(updatePaymentMethod.markets).toEqual([{ code: 'de' }]);

        shopClient.setMarketCode('de');
        expect(await methodCodes(E2E_DEFAULT_CHANNEL_TOKEN)).toEqual(['shared']);
        shopClient.setMarketCode('at');
        expect(await methodCodes(E2E_DEFAULT_CHANNEL_TOKEN)).toEqual([]);
        shopClient.setMarketCode(null);

        const { deleteMarket } = await adminClient.query(DELETE_MARKET, { id: de.id });
        expect(deleteMarket.result).toBe(DeletionResult.NOT_DELETED);
        await adminClient.query(UPDATE_METHOD, { input: { id: sharedId, marketIds: [] } });
        await adminClient.query(DELETE_MARKET, { id: at.id });
    });

    it('copies a shared v3 method per Store, and each storefront pays with its own', async () => {
        // Back to the v3 state: no owner, assigned to both Channels
        const connection = server.app.get(TransactionalConnection);
        await connection.rawConnection
            .getRepository(PaymentMethod)
            .createQueryBuilder()
            .update()
            .set({ ownerStoreId: null })
            .execute();
        const queryRunner = connection.rawConnection.createQueryRunner();
        const repository = connection.rawConnection.getRepository(PaymentMethod);
        const result = await migratePaymentMethodOwners(queryRunner);
        expect(result.copies.map(c => c.code)).toEqual(['shared']);
        expect(await migratePaymentMethodOwners(queryRunner)).toEqual({ migrated: 0, copies: [] });
        await queryRunner.release();

        const [{ originalId, copyId }] = result.copies;
        const [original, copy] = await Promise.all(
            [originalId, copyId].map(id =>
                repository.findOneOrFail({ where: { id }, relations: { channels: true } }),
            ),
        );
        const names = (method: PaymentMethod) => method.translations.map(t => [t.languageCode, t.name]);
        expect(names(copy)).toEqual(names(original));
        expect(copy.customFields).toEqual(original.customFields);
        const channelIds = (method: PaymentMethod) => method.channels.map(c => `T_${String(c.id)}`).sort();
        // Store B's assignment moved to the copy, and both keep the default Channel's
        expect(channelIds(original)).toEqual([defaultStoreId]);
        expect(channelIds(copy)).toEqual([defaultStoreId, storeBId].sort());

        adminClient.setChannelToken(STORE_B_TOKEN);
        const { paymentMethods } = await adminClient.query(METHODS);
        expect(paymentMethods.items.map((m: any) => [m.code, m.owner.storeId])).toEqual([
            ['shared', storeBId],
        ]);
        await adminClient.query(UPDATE_METHOD, {
            input: {
                id: paymentMethods.items[0].id,
                handler: { code: accountHandler.code, arguments: [{ name: 'account', value: 'b' }] },
            },
        });

        for (const [token, account, customer] of [
            [E2E_DEFAULT_CHANNEL_TOKEN, 'default', 0],
            [STORE_B_TOKEN, 'b', 1],
        ] as const) {
            shopClient.setChannelToken(token);
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
            await shopClient.query(
                gql`
                    mutation ($input: CreateCustomerInput!) {
                        setCustomerForOrder(input: $input) {
                            ... on Order {
                                id
                            }
                        }
                    }
                `,
                {
                    input: {
                        firstName: 'Pat',
                        lastName: 'Buyer',
                        emailAddress: `pay-${customer}@test.com`,
                    },
                },
            );
            await proceedToArrangingPayment(shopClient, 0);
            const { addPaymentToOrder } = await shopClient.query(ADD_PAYMENT, { method: 'shared' });
            expect(addPaymentToOrder.payments[0].metadata.public.account).toBe(account);
        }
    });

    it('gives a v3 method in no Channel the default Store, and leaves it unassigned', async () => {
        const connection = server.app.get(TransactionalConnection);
        const repository = connection.rawConnection.getRepository(PaymentMethod);
        const orphan = await repository.save(
            new PaymentMethod({
                code: 'no-channel',
                enabled: true,
                handler: { code: accountHandler.code, args: [{ name: 'account', value: 'x' }] },
                channels: [],
                translations: [],
            }),
        );
        const queryRunner = connection.rawConnection.createQueryRunner();
        const result = await migratePaymentMethodOwners(queryRunner);
        await queryRunner.release();

        expect(result).toEqual({ migrated: 1, copies: [] });
        const migrated = await repository.findOneOrFail({
            where: { id: orphan.id },
            relations: { channels: true },
        });
        expect(`T_${String(migrated.ownerStoreId)}`).toBe(defaultStoreId);
        expect(migrated.channels).toEqual([]);
        await repository.remove(migrated);
    });

    it('gives no copy to a Channel without a Store, which keeps its assignment', async () => {
        const connection = server.app.get(TransactionalConnection).rawConnection;
        // Saved through the repository, the Channel gets no Store, Market or SalesChannel
        const storeless = await connection.getRepository(Channel).save(
            new Channel({
                code: 'storeless',
                token: 'storeless',
                defaultLanguageCode: LanguageCode.en,
                availableLanguageCodes: [LanguageCode.en],
                defaultCurrencyCode: CurrencyCode.USD,
                availableCurrencyCodes: [CurrencyCode.USD],
                pricesIncludeTax: false,
            }),
        );
        const repository = connection.getRepository(PaymentMethod);
        const method = await repository.save(
            new PaymentMethod({
                code: 'storeless-method',
                enabled: true,
                handler: { code: accountHandler.code, args: [{ name: 'account', value: 'x' }] },
                channels: [storeless],
                translations: [],
            }),
        );
        const queryRunner = connection.createQueryRunner();
        try {
            expect(await migratePaymentMethodOwners(queryRunner)).toEqual({ migrated: 1, copies: [] });
        } finally {
            await queryRunner.release();
        }
        const migrated = await repository.findOneOrFail({
            where: { id: method.id },
            relations: { channels: true },
        });
        expect(`T_${String(migrated.ownerStoreId)}`).toBe(defaultStoreId);
        expect(migrated.channels.map(c => c.id)).toEqual([storeless.id]);
        await repository.remove(migrated);
        await connection.getRepository(Channel).delete(storeless.id);
    });

    it('refunds with the method of the Order Store, not one with the same code', async () => {
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const connection = server.app.get(TransactionalConnection);
        const payments = await connection.rawConnection
            .getRepository(Payment)
            .find({ relations: { order: { lines: true } }, order: { id: 'DESC' } });
        // The last payment was made in Store B. The global admin refunds it from the default Channel.
        const payment = payments[0];
        await adminClient.query(
            gql`
                mutation ($id: ID!) {
                    settlePayment(id: $id) {
                        __typename
                    }
                }
            `,
            { id: `T_${String(payment.id)}` },
        );
        await adminClient.query(
            gql`
                mutation ($input: RefundOrderInput!) {
                    refundOrder(input: $input) {
                        __typename
                    }
                }
            `,
            {
                input: {
                    paymentId: `T_${String(payment.id)}`,
                    amount: 100,
                    reason: 'test',
                },
            },
        );
        const refund = await connection.rawConnection.getRepository(Refund).findOneByOrFail({
            paymentId: payment.id,
        });
        expect(refund.metadata.account).toBe('b');
    });
});

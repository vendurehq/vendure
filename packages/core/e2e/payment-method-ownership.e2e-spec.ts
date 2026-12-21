/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, DeletionResult, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    DefaultOrderPlacedStrategy,
    mergeConfig,
    Order,
    Payment,
    PaymentMethod,
    PaymentMethodHandler,
    Refund,
    TransactionalConnection,
} from '@vendure/core';
import { migratePaymentMethodOwners } from '@vendure/core/upgrade';
import {
    createMarket,
    createSalesChannel,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { QueryRunner, Table } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { addItemToOrderDocument } from './graphql/shop-definitions';
import { proceedToArrangingPayment } from './utils/test-order-utils';

/**
 * PaymentMethods are owned by one Store, and can be restricted to its Markets. This is a suite of
 * its own because it needs a second Store and Markets, which the PaymentMethod CRUD suite does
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
            salesChannels {
                code
            }
        }
    }
`;
const DELETE_METHOD = gql`
    mutation DeleteMethod($id: ID!) {
        deletePaymentMethod(id: $id) {
            result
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
            salesChannels {
                code
            }
        }
    }
`;
const DELETE_SALES_CHANNEL = gql`
    mutation DeleteSalesChannel($id: ID!) {
        deleteSalesChannel(id: $id) {
            result
            message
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
const CREATE_SHIPPING_METHOD = gql`
    mutation CreateShippingMethod($input: CreateShippingMethodInput!) {
        createShippingMethod(input: $input) {
            id
        }
    }
`;
const SET_PRODUCTS_LISTING = gql`
    mutation SetProductsListing($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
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
const ELIGIBLE_METHODS = gql`
    query EligibleMethods {
        eligiblePaymentMethods {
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

const V3_ASSIGNMENT_TABLE = 'payment_method_channels_channel';

/**
 * Creates the tables of a v3 database which migratePaymentMethodOwners() reads: the `channel` table,
 * which the v4 schema no longer has, and the join table of a PaymentMethod's `channels` relation.
 * A Channel has the id of its Store.
 */
async function createV3Tables(
    queryRunner: QueryRunner,
    channels: Array<[id: number, code: string]>,
    assignments: Array<[paymentMethodId: number, channelId: number]>,
) {
    await queryRunner.createTable(
        new Table({
            name: 'channel',
            columns: [
                { name: 'id', type: 'int', isPrimary: true },
                { name: 'code', type: 'varchar', length: '255' },
                // The migration orders a method's Channels by createdAt
                { name: 'createdAt', type: 'timestamp', default: 'CURRENT_TIMESTAMP' },
            ],
        }),
    );
    await queryRunner.createTable(
        new Table({
            name: V3_ASSIGNMENT_TABLE,
            columns: [
                { name: 'paymentMethodId', type: 'int', isPrimary: true },
                { name: 'channelId', type: 'int', isPrimary: true },
            ],
        }),
    );
    for (const [id, code] of channels) {
        await queryRunner.query(`INSERT INTO channel (id, code) VALUES (${id}, '${code}')`);
    }
    for (const [paymentMethodId, channelId] of assignments) {
        await queryRunner.query(
            `INSERT INTO ${V3_ASSIGNMENT_TABLE} VALUES (${paymentMethodId}, ${channelId})`,
        );
    }
}

async function dropV3Tables(queryRunner: QueryRunner) {
    await queryRunner.dropTable(V3_ASSIGNMENT_TABLE, true);
    await queryRunner.dropTable('channel', true);
}

/** The ids of the Channels which the PaymentMethod is assigned to, in the v3 join table. */
async function v3ChannelIdsOf(queryRunner: QueryRunner, paymentMethodId: unknown): Promise<string[]> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ channelId: number }> = await queryRunner.query(
        `SELECT ${esc('channelId')} FROM ${V3_ASSIGNMENT_TABLE} WHERE ${esc('paymentMethodId')} = ${Number(paymentMethodId)}`,
    );
    return rows.map(row => `T_${row.channelId}`).sort();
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
        const { activeScope } = await adminClient.query(gql`
            query {
                activeScope {
                    store {
                        id
                    }
                }
            }
        `);
        defaultStoreId = activeScope.store.id;
        ({ storeId: storeBId } = await createStore(adminClient, {
            code: 'payment-b',
            token: STORE_B_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        }));
        await adminClient.query(SET_PRODUCTS_LISTING, {
            input: { productIds: ['T_1'], storeIds: [storeBId], status: 'LISTED' },
        });
        // A ShippingMethod belongs to the Store it is created in
        adminClient.setSalesChannelToken(STORE_B_TOKEN);
        await adminClient.query(CREATE_SHIPPING_METHOD, {
            input: {
                code: 'store-b-shipping',
                fulfillmentHandler: 'manual-fulfillment',
                checker: {
                    code: 'default-shipping-eligibility-checker',
                    arguments: [{ name: 'orderMinimum', value: '0' }],
                },
                calculator: {
                    code: 'default-shipping-calculator',
                    arguments: [
                        { name: 'rate', value: '500' },
                        { name: 'includesTax', value: 'auto' },
                        { name: 'taxRate', value: '0' },
                    ],
                },
                translations: [{ languageCode: LanguageCode.en, name: 'Store B shipping' }],
            },
        });
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function methodCodes(token: string) {
        shopClient.setSalesChannelToken(token);
        const { activePaymentMethods } = await shopClient.query(ACTIVE_METHODS);
        return activePaymentMethods.map((m: any) => m.code);
    }

    it('gives a method to the Store it is created in, and hides it from other Stores', async () => {
        adminClient.setSalesChannelToken(STORE_B_TOKEN);
        const { createPaymentMethod } = await adminClient.query(CREATE_METHOD, {
            input: methodInput('b-only', 'b'),
        });
        expect(createPaymentMethod.owner.storeId).toBe(storeBId);

        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { createPaymentMethod: own } = await adminClient.query(CREATE_METHOD, {
            input: methodInput('shared', 'default'),
        });
        sharedId = own.id;
        expect(own.owner.storeId).toBe(defaultStoreId);

        expect(await methodCodes(STORE_B_TOKEN)).toEqual(['b-only']);
        expect(await methodCodes(E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toEqual(['shared']);
        adminClient.setSalesChannelToken(STORE_B_TOKEN);
        const { paymentMethods } = await adminClient.query(METHODS);
        expect(paymentMethods.items.map((m: any) => m.code)).toEqual(['b-only']);
        await adminClient.query(DELETE_METHOD, { id: createPaymentMethod.id });
    });

    it('offers a restricted method in its Markets only', async () => {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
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
        expect(await methodCodes(E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toEqual(['shared']);
        shopClient.setMarketCode('at');
        expect(await methodCodes(E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toEqual([]);
        shopClient.setMarketCode(null);

        const { deleteMarket } = await adminClient.query(DELETE_MARKET, { id: de.id });
        expect(deleteMarket.result).toBe(DeletionResult.NOT_DELETED);
        await adminClient.query(UPDATE_METHOD, { input: { id: sharedId, marketIds: [] } });
        await adminClient.query(DELETE_MARKET, { id: at.id });
    });

    it("judges an Order by the Order's own Market, not by the request's", async () => {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const nl = await createMarket(adminClient, {
            storeId: defaultStoreId,
            code: 'nl',
            currencyCode: CurrencyCode.USD,
            defaultTaxZoneId: 'T_1',
            defaultShippingZoneId: 'T_1',
        });
        await adminClient.query(UPDATE_METHOD, { input: { id: sharedId, marketIds: [nl.id] } });
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        shopClient.setMarketCode('nl');
        try {
            await shopClient.asAnonymousUser();
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            const eligibleCodes = async () =>
                (await shopClient.query(ELIGIBLE_METHODS)).eligiblePaymentMethods.map((m: any) => m.code);
            expect(await eligibleCodes()).toEqual(['shared']);

            // An Order without a Market is not offered a method restricted to some, even when
            // the request is in one of them
            await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Order)
                .update((addItemToOrder as { id: string }).id.replace(/^T_/, ''), { marketId: null });
            expect(await eligibleCodes()).toEqual([]);
        } finally {
            shopClient.setMarketCode(null);
            await adminClient.query(UPDATE_METHOD, { input: { id: sharedId, marketIds: [] } });
            await adminClient.query(DELETE_MARKET, { id: nl.id });
        }
    });

    it('offers a restricted method through its SalesChannels only, and through all with an empty list', async () => {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const till = await createSalesChannel(adminClient, { code: 'till' });
        const { updatePaymentMethod } = await adminClient.query(UPDATE_METHOD, {
            input: { id: sharedId, salesChannelIds: [till.id] },
        });
        expect(updatePaymentMethod.salesChannels).toEqual([{ code: 'till' }]);

        expect(await methodCodes(till.token)).toEqual(['shared']);
        expect(await methodCodes(E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toEqual([]);

        // Deleting the SalesChannel would widen the method to every SalesChannel of the Store
        const { deleteSalesChannel } = await adminClient.query(DELETE_SALES_CHANNEL, { id: till.id });
        expect(deleteSalesChannel).toEqual({
            result: DeletionResult.NOT_DELETED,
            message:
                'The SalesChannel "till" cannot be deleted as payment methods are restricted to it: shared',
        });

        await adminClient.query(UPDATE_METHOD, { input: { id: sharedId, salesChannelIds: [] } });
        expect(await methodCodes(till.token)).toEqual(['shared']);
        expect(await methodCodes(E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toEqual(['shared']);
        const { deleteSalesChannel: deleted } = await adminClient.query(DELETE_SALES_CHANNEL, {
            id: till.id,
        });
        expect(deleted.result).toBe(DeletionResult.DELETED);
    });

    it('refuses a SalesChannel of another Store', async () => {
        adminClient.setSalesChannelToken(STORE_B_TOKEN);
        const kiosk = await createSalesChannel(adminClient, { code: 'b-kiosk' });
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await expect(
            adminClient.query(UPDATE_METHOD, { input: { id: sharedId, salesChannelIds: [kiosk.id] } }),
        ).rejects.toThrow(`No SalesChannel with the id "${kiosk.id.replace(/^T_/, '')}" could be found`);
        await expect(
            adminClient.query(CREATE_METHOD, {
                input: { ...methodInput('b-kiosk-only', 'default'), salesChannelIds: [kiosk.id] },
            }),
        ).rejects.toThrow(`No SalesChannel with the id "${kiosk.id.replace(/^T_/, '')}" could be found`);
        const { paymentMethods } = await adminClient.query(METHODS);
        expect(paymentMethods.items.map((m: any) => m.code)).toEqual(['shared']);
    });

    it('creates a method limited to SalesChannels', async () => {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const counter = await createSalesChannel(adminClient, { code: 'counter' });
        const { createPaymentMethod } = await adminClient.query(CREATE_METHOD, {
            input: { ...methodInput('counter-only', 'default'), salesChannelIds: [counter.id] },
        });
        try {
            expect(createPaymentMethod.salesChannels).toEqual([{ code: 'counter' }]);
            expect((await methodCodes(counter.token)).sort()).toEqual(['counter-only', 'shared']);
            expect(await methodCodes(E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toEqual(['shared']);
        } finally {
            await adminClient.query(DELETE_METHOD, { id: createPaymentMethod.id });
            await adminClient.query(DELETE_SALES_CHANNEL, { id: counter.id });
        }
    });

    it('copies a shared v3 method per Store, and each storefront pays with its own', async () => {
        // Back to the v3 state: no owner, assigned to both Channels
        const connection = server.app.get(TransactionalConnection);
        const repository = connection.rawConnection.getRepository(PaymentMethod);
        await repository.createQueryBuilder().update().set({ ownerStoreId: null }).execute();
        const queryRunner = connection.rawConnection.createQueryRunner();
        const numeric = (id: string) => Number(id.replace('T_', ''));
        await createV3Tables(
            queryRunner,
            [
                [numeric(defaultStoreId), '__default_channel__'],
                [numeric(storeBId), 'payment-b'],
            ],
            [
                [numeric(sharedId), numeric(defaultStoreId)],
                [numeric(sharedId), numeric(storeBId)],
            ],
        );
        try {
            const result = await migratePaymentMethodOwners(queryRunner);
            expect(result.copies.map(c => c.code)).toEqual(['shared']);
            expect(await migratePaymentMethodOwners(queryRunner)).toEqual({ migrated: 0, copies: [] });

            const [{ originalId, copyId }] = result.copies;
            const [original, copy] = await Promise.all(
                [originalId, copyId].map(id => repository.findOneOrFail({ where: { id } })),
            );
            const names = (method: PaymentMethod) => method.translations.map(t => [t.languageCode, t.name]);
            expect(names(copy)).toEqual(names(original));
            expect(copy.customFields).toEqual(original.customFields);
            // Store B's assignment moved to the copy, and both keep the default Channel's
            expect(await v3ChannelIdsOf(queryRunner, original.id)).toEqual([defaultStoreId]);
            expect(await v3ChannelIdsOf(queryRunner, copy.id)).toEqual([defaultStoreId, storeBId].sort());
        } finally {
            await dropV3Tables(queryRunner);
            await queryRunner.release();
        }

        adminClient.setSalesChannelToken(STORE_B_TOKEN);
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
            [E2E_DEFAULT_SALES_CHANNEL_TOKEN, 'default', 0],
            [STORE_B_TOKEN, 'b', 1],
        ] as const) {
            shopClient.setSalesChannelToken(token);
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
                translations: [],
            }),
        );
        const queryRunner = connection.rawConnection.createQueryRunner();
        try {
            await createV3Tables(
                queryRunner,
                [[Number(defaultStoreId.replace('T_', '')), '__default_channel__']],
                [],
            );
            const result = await migratePaymentMethodOwners(queryRunner);
            expect(result).toEqual({ migrated: 1, copies: [] });
            expect(await v3ChannelIdsOf(queryRunner, orphan.id)).toEqual([]);
        } finally {
            await dropV3Tables(queryRunner);
            await queryRunner.release();
        }
        const migrated = await repository.findOneOrFail({ where: { id: orphan.id } });
        expect(`T_${String(migrated.ownerStoreId)}`).toBe(defaultStoreId);
        await repository.remove(migrated);
    });

    it('gives no copy to a Channel without a Store, which keeps its assignment', async () => {
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const repository = connection.getRepository(PaymentMethod);
        const method = await repository.save(
            new PaymentMethod({
                code: 'storeless-method',
                enabled: true,
                handler: { code: accountHandler.code, args: [{ name: 'account', value: 'x' }] },
                translations: [],
            }),
        );
        const queryRunner = connection.createQueryRunner();
        const storelessChannelId = 9999;
        try {
            // A Channel with no row in the Store table
            await createV3Tables(
                queryRunner,
                [
                    [Number(defaultStoreId.replace('T_', '')), '__default_channel__'],
                    [storelessChannelId, 'storeless'],
                ],
                [[Number(method.id), storelessChannelId]],
            );
            expect(await migratePaymentMethodOwners(queryRunner)).toEqual({ migrated: 1, copies: [] });
            expect(await v3ChannelIdsOf(queryRunner, method.id)).toEqual([`T_${storelessChannelId}`]);
        } finally {
            await dropV3Tables(queryRunner);
            await queryRunner.release();
        }
        const migrated = await repository.findOneOrFail({ where: { id: method.id } });
        expect(`T_${String(migrated.ownerStoreId)}`).toBe(defaultStoreId);
        await repository.remove(migrated);
    });

    it('refunds with the method of the Order Store, not one with the same code', async () => {
        adminClient.setSalesChannelToken(null);
        const connection = server.app.get(TransactionalConnection);
        const payments = await connection.rawConnection
            .getRepository(Payment)
            .find({ relations: { order: { lines: true } }, order: { id: 'DESC' } });
        // The last payment was made in Store B. The global admin refunds it.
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

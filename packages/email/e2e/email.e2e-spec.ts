import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { LanguageCode } from '@vendure/common/lib/generated-types';
import {
    mergeConfig,
    Order,
    OrderService,
    PaymentMethodHandler,
    RefundDestinationStrategy,
    RequestContext,
    TransactionalConnection,
    VendureEvent,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'node:path';
import { createElement, Fragment } from 'react';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EmailText } from '../src/components/blocks';
import { EmailExtensionItemRows, EmailExtensionRows } from '../src/components/order-blocks';
import { defineEmail, definePluginEmails } from '../src/define-email';
import { defineEmailExtension, defineEmailExtensionPoint, emailDetails } from '../src/email-extension';
import { EmailPreviewService } from '../src/email-preview.service';
import { adminInviteEmail, defaultEmails, orderConfirmationEmail, passwordResetEmail } from '../src/emails';
import { EmailContentOverride } from '../src/entities/email-content-override.entity';
import { EmailPlugin } from '../src/plugin';
import { defineEmailTemplate } from '../src/template/email-template';
import { EmailDetails } from '../src/types';

const PASSWORD = 'test-password';

/** An email with cc and bcc, to check that a test email goes to its address only. */
const inviteWithCopies = defineEmail({
    ...adminInviteEmail,
    type: 'admin-invite-with-copies',
    recipient: async input => ({
        to: String(await adminInviteEmail.recipient(input)),
        cc: 'cc@example.com',
        bcc: 'bcc@example.com',
    }),
});

/**
 * Adds a reference and the SKU of each line, both read from the database, to the order
 * confirmation, and stops it for customers whose address starts with "skip-".
 */
const referenceExtension = defineEmailExtension({
    name: 'e2e-reference',
    emails: [orderConfirmationEmail],
    filter: async ({ event, injector }) => {
        const order = await injector
            .get(TransactionalConnection)
            .getRepository(event.ctx, Order)
            .findOne({ where: { id: event.order.id }, relations: { customer: true } });
        return !order?.customer?.emailAddress.startsWith('skip-');
    },
    data: async ({ data, ctx, injector }) => {
        const order = await injector.get(OrderService).findOne(ctx, data.order.id, ['lines.productVariant']);
        if (!order) {
            return undefined;
        }
        return {
            reference: `REF-${order.code}`,
            skus: Object.fromEntries(order.lines.map(line => [String(line.id), line.productVariant.sku])),
        };
    },
    rows: {
        details: { orderReference: { label: 'Reference', value: data => data.reference } },
        lineDetails: { lineSku: { label: 'SKU', value: (data, line) => data.skus[String(line.id)] } },
    },
});

/** The event of an email that is not about an order. */
class QuoteSentEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public quote: { code: string; customerEmail: string; lines: QuoteLine[] },
    ) {
        super();
    }
}

interface QuoteLine {
    id: string;
    sku: string;
}

/** A quote email's own extension point: rows for each quote line. */
const quoteLineDetails = defineEmailExtensionPoint<QuoteLine>({ label: 'Quote line', perItem: true });

/** A quote line: the SKU, and under it the rows that the extensions add to the line. */
function QuoteLineText({ line }: Readonly<{ line: QuoteLine }>) {
    return createElement(
        EmailText,
        null,
        line.sku,
        createElement(EmailExtensionItemRows<QuoteLine>, { extensionPoint: quoteLineDetails, item: line }),
    );
}

/** An email that is not about an order, with the shared `details` point and a point of its own. */
const quoteSentEmail = defineEmail({
    type: 'quote-sent',
    label: 'Quote sent',
    event: QuoteSentEvent,
    extensionPoints: { details: emailDetails, quoteLineDetails },
    data: ({ event }) => ({ quote: event.quote }),
    recipient: ({ data }) => data.quote.customerEmail,
    sample: ({ ctx }) =>
        new QuoteSentEvent(ctx, {
            code: 'Q-1',
            customerEmail: 'quote@example.com',
            lines: [{ id: 'l1', sku: 'QUOTE-SKU' }],
        }),
    template: defineEmailTemplate<any>({
        subject: 'Your quote {{ quote.code }}',
        // This spec is not a .tsx file, so the templates use createElement().
        body: props =>
            createElement(
                Fragment,
                null,
                ...props.quote.lines.map((line: QuoteLine) =>
                    createElement(QuoteLineText, { key: line.id, line }),
                ),
                createElement(EmailExtensionRows, { extensionPoint: emailDetails }),
            ),
    }),
});

/** A version of the quote email whose template leaves out the quote line rows. */
const quoteReminderEmail = defineEmail({
    ...quoteSentEmail,
    type: 'quote-reminder',
    label: 'Quote reminder',
    template: defineEmailTemplate<any>({
        subject: 'Your quote {{ quote.code }}',
        body: () => createElement(EmailExtensionRows, { extensionPoint: emailDetails }),
    }),
});

/** A version of the quote email that the server of this spec does not configure. */
const quoteExpiredEmail = defineEmail({ ...quoteSentEmail, type: 'quote-expired', label: 'Quote expired' });

/**
 * A PO number for an order email and the quote emails, in the `details` point they share. It also
 * names an email that the server does not configure, and skips it.
 */
const purchaseOrderExtension = defineEmailExtension({
    name: 'e2e-purchase-order',
    emails: [orderConfirmationEmail, quoteSentEmail, quoteReminderEmail, quoteExpiredEmail],
    skipUnconfiguredEmails: true,
    // Only the quotes have a PO number in this test.
    data: ({ data }) => ('quote' in data ? { purchaseOrderNumber: `PO-${data.quote.code}` } : undefined),
    rows: {
        details: { purchaseOrderNumber: { label: 'PO number', value: data => data.purchaseOrderNumber } },
    },
});

/** A discount on each quote line, in the quote emails' own point. */
const quoteDiscountExtension = defineEmailExtension({
    name: 'e2e-quote-discount',
    emails: [quoteSentEmail, quoteReminderEmail],
    data: () => ({ discounts: { l1: '10%' } as Record<string, string> }),
    rows: {
        quoteLineDetails: {
            lineDiscount: { label: 'Discount', value: (data, line) => data.discounts[line.id] },
        },
    },
});

/** An email that a plugin package ships. */
const pluginEmails = definePluginEmails('@acme/e2e-plugin', [
    defineEmail({
        ...passwordResetEmail,
        type: 'plugin-password-reset',
        template: defineEmailTemplate({ ...passwordResetEmail.template }),
    }),
]);

/** Settles the payment, and can refund it. */
const refundablePaymentHandler = new PaymentMethodHandler({
    code: 'email-e2e-refundable',
    description: [{ languageCode: LanguageCode.en, value: 'Refundable' }],
    args: {},
    createPayment: (ctx, order, amount, args, metadata) => ({
        amount,
        state: 'Settled',
        transactionId: 'refundable-1',
        metadata,
    }),
    settlePayment: () => ({ success: true }),
    createRefund: () => ({ state: 'Settled', transactionId: 'refund-1' }),
});

/** Declines the payment. */
const decliningPaymentHandler = new PaymentMethodHandler({
    code: 'email-e2e-declining',
    description: [{ languageCode: LanguageCode.en, value: 'Declining' }],
    args: {},
    createPayment: (ctx, order, amount, args, metadata) => ({
        amount,
        state: 'Declined',
        errorMessage: 'Insufficient funds',
        metadata,
    }),
    settlePayment: () => ({ success: true }),
});

const PREVIEW_EMAIL = gql`
    query PreviewEmail($input: EmailPreviewInput!) {
        previewEmail(input: $input) {
            type
            storeCode
            subject
        }
    }
`;

const PREVIEW_ORDER_EMAIL = gql`
    query PreviewOrderEmail($input: OrderEmailInput!) {
        previewOrderEmail(input: $input) {
            subject
        }
    }
`;

const PREVIEW_EMAIL_HTML = gql`
    query PreviewEmailWithWarnings($input: EmailPreviewInput!) {
        previewEmail(input: $input) {
            html
            warnings
        }
    }
`;

const EMAIL_CONTENT = gql`
    query EmailContent($type: String!, $languageCode: LanguageCode!, $scope: EmailContentScope!) {
        emailContent(type: $type, languageCode: $languageCode, scope: $scope) {
            fields {
                name
                value
            }
        }
    }
`;

const UPDATE_EMAIL_CONTENT = gql`
    mutation UpdateEmailContent($input: UpdateEmailContentInput!) {
        updateEmailContent(input: $input) {
            fields {
                name
                value
            }
        }
    }
`;

/** Refunds to a place that is not the original payment method. */
const storeCreditDestination: RefundDestinationStrategy = {
    code: 'email-e2e-store-credit',
    description: [{ languageCode: LanguageCode.en, value: 'Refund as store credit' }],
    isAvailable: () => true,
    createRefund: () => ({ state: 'Settled', transactionId: 'credit-1' }),
};

describe('@vendure/email', () => {
    const sent: EmailDetails[] = [];
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: {
                paymentMethodHandlers: [refundablePaymentHandler, decliningPaymentHandler],
                refundDestinations: [storeCreditDestination],
            },
            plugins: [
                EmailPlugin.init({
                    emails: [
                        ...defaultEmails,
                        inviteWithCopies,
                        ...pluginEmails,
                        quoteSentEmail,
                        quoteReminderEmail,
                    ],
                    extensions: [referenceExtension, purchaseOrderExtension, quoteDiscountExtension],
                    defaultFrom: 'shop@example.com',
                    transport: { type: 'testing', onSend: email => sent.push(email) },
                }),
            ],
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // The suite creates more Stores, so a Shop API request names its SalesChannel.
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    /**
     * Creates an administrator with a role of the given permissions, global or in one Store, and logs
     * in as it.
     */
    async function loginWithPermissions(code: string, permissions: string[], storeId?: string) {
        adminClient.setSalesChannelToken(null);
        await adminClient.asSuperAdmin();
        const { createRole } = await adminClient.query(
            gql`
                mutation CreateRole($input: CreateRoleInput!) {
                    createRole(input: $input) {
                        id
                    }
                }
            `,
            { input: { code, description: code, permissions } },
        );
        const emailAddress = `${code}@example.com`;
        await adminClient.query(
            gql`
                mutation CreateAdministrator($input: CreateAdministratorInput!) {
                    createAdministrator(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    firstName: code,
                    lastName: 'Admin',
                    emailAddress,
                    password: PASSWORD,
                    roleAssignments: [
                        {
                            roleId: createRole.id,
                            scope: storeId ? { kind: 'STORE', storeId } : { kind: 'GLOBAL' },
                        },
                    ],
                },
            },
        );
        await adminClient.asUserWithCredentials(emailAddress, PASSWORD);
    }

    async function errorOf(request: Promise<unknown>): Promise<string> {
        try {
            await request;
        } catch (e: any) {
            return String(e.message);
        }
        throw new Error('Expected the request to fail');
    }

    describe('the PreviewEmail permission', () => {
        const previewInput = { input: { type: 'admin-invite' } };

        afterAll(async () => {
            await adminClient.asSuperAdmin();
        });

        it('the SuperAdmin has it', async () => {
            await adminClient.asSuperAdmin();
            const { previewEmail } = await adminClient.query(PREVIEW_EMAIL, previewInput);
            expect(previewEmail.type).toBe('admin-invite');
        });

        it('previewEmail fails without it, even with the settings permissions', async () => {
            await loginWithPermissions('email-editor', ['ReadSettings', 'UpdateSettings']);
            expect(await errorOf(adminClient.query(PREVIEW_EMAIL, previewInput))).toMatch(
                /not currently authorized/,
            );
            // Reading the text of an email does not render it, so it needs no preview permission.
            const { emailContent } = await adminClient.query(EMAIL_CONTENT, {
                type: 'admin-invite',
                languageCode: 'en',
                scope: 'ALL_STORES',
            });
            expect(emailContent.fields.length).toBeGreaterThan(0);
        });

        it('previewEmail works with it', async () => {
            await loginWithPermissions('email-previewer', ['PreviewEmail']);
            const { previewEmail } = await adminClient.query(PREVIEW_EMAIL, previewInput);
            expect(previewEmail.type).toBe('admin-invite');
            expect(previewEmail.subject).toBe("You've been invited as an administrator");
        });

        it('previewOrderEmail needs ReadOrder as well', async () => {
            await loginWithPermissions('email-previewer-no-orders', ['PreviewEmail']);
            const input = { input: { orderId: '1', type: 'order-confirmation', targetId: '1' } };
            expect(await errorOf(adminClient.query(PREVIEW_ORDER_EMAIL, input))).toMatch(
                /not currently authorized/,
            );
            await loginWithPermissions('order-reader', ['ReadOrder']);
            expect(await errorOf(adminClient.query(PREVIEW_ORDER_EMAIL, input))).toMatch(
                /not currently authorized/,
            );
        });
    });

    describe('the stored text of an email', () => {
        const type = 'password-reset';

        function rowsForAllStores() {
            return server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(EmailContentOverride)
                .find({ where: { type, languageCode: 'en' as any, scopeKey: 'all-stores' } });
        }

        it('concurrent saves for all Stores store one row with the text of each', async () => {
            await adminClient.asSuperAdmin();
            const { emailContent } = await adminClient.query(EMAIL_CONTENT, {
                type,
                languageCode: 'en',
                scope: 'ALL_STORES',
            });
            const names: string[] = emailContent.fields.map((f: { name: string }) => f.name);
            expect(names.length).toBeGreaterThan(1);

            await Promise.all(
                names.map(name =>
                    adminClient.query(UPDATE_EMAIL_CONTENT, {
                        input: {
                            type,
                            languageCode: 'en',
                            scope: 'ALL_STORES',
                            content: { [name]: `${name} text` },
                        },
                    }),
                ),
            );

            const rows = await rowsForAllStores();
            expect(rows).toHaveLength(1);
            expect(rows[0].storeId).toBeNull();
            expect(rows[0].content).toEqual(Object.fromEntries(names.map(name => [name, `${name} text`])));
        });

        it('removes the row when all its text is removed', async () => {
            const { emailContent } = await adminClient.query(EMAIL_CONTENT, {
                type,
                languageCode: 'en',
                scope: 'ALL_STORES',
            });
            const content = Object.fromEntries(
                emailContent.fields.map((f: { name: string }) => [f.name, '']),
            );
            await adminClient.query(UPDATE_EMAIL_CONTENT, {
                input: { type, languageCode: 'en', scope: 'ALL_STORES', content },
            });
            expect(await rowsForAllStores()).toHaveLength(0);
        });

        it('the database refuses a second row for all Stores', async () => {
            const repository = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(EmailContentOverride);
            const row = () =>
                new EmailContentOverride({
                    type: 'unique-check',
                    languageCode: 'en' as any,
                    storeId: null,
                    scopeKey: 'all-stores',
                    content: { subject: 'x' },
                });
            await repository.save(row());
            await expect(repository.save(row())).rejects.toThrow();
        });
    });

    describe('Stores', () => {
        const type = 'admin-invite';
        let storeA: { storeId: string; token: string };

        beforeAll(async () => {
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
            storeA = await createStore(adminClient, { code: 'email-store-a' });
            await createStore(adminClient, { code: 'email-store-b' });
        });

        afterAll(async () => {
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
        });

        it('previewEmail refuses the code of a Store in which the admin has no PreviewEmail', async () => {
            await loginWithPermissions('store-a-previewer', ['PreviewEmail'], storeA.storeId);
            adminClient.setSalesChannelToken(storeA.token);

            const own = await adminClient.query(PREVIEW_EMAIL, {
                input: { type, storeCode: 'email-store-a' },
            });
            expect(own.previewEmail.storeCode).toBe('email-store-a');

            // The same error as for a Store that does not exist, so it does not tell which codes exist.
            expect(
                await errorOf(
                    adminClient.query(PREVIEW_EMAIL, { input: { type, storeCode: 'email-store-b' } }),
                ),
            ).toBe('[context] No Store with code "email-store-b"');
            expect(
                await errorOf(
                    adminClient.query(PREVIEW_EMAIL, { input: { type, storeCode: 'no-such-store' } }),
                ),
            ).toBe('[context] No Store with code "no-such-store"');
        });

        it('a Store-scoped UpdateSettings changes the text of its Store but not the text for all Stores', async () => {
            await loginWithPermissions('store-a-editor', ['UpdateSettings', 'ReadSettings'], storeA.storeId);
            adminClient.setSalesChannelToken(storeA.token);
            const input = (scope: string) => ({
                input: { type, languageCode: 'en', scope, content: { subject: `Subject for ${scope}` } },
            });

            expect(await errorOf(adminClient.query(UPDATE_EMAIL_CONTENT, input('ALL_STORES')))).toMatch(
                /not currently authorized/,
            );
            const { updateEmailContent } = await adminClient.query(UPDATE_EMAIL_CONTENT, input('STORE'));
            expect(updateEmailContent.fields.find((f: { name: string }) => f.name === 'subject').value).toBe(
                'Subject for STORE',
            );
        });

        it('the ALL_STORES preview leaves out the text of the Store', async () => {
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
            await adminClient.query(UPDATE_EMAIL_CONTENT, {
                input: {
                    type,
                    languageCode: 'en',
                    scope: 'ALL_STORES',
                    content: { subject: 'For all Stores' },
                },
            });
            const preview = async (scope?: string) => {
                const { previewEmail } = await adminClient.query(PREVIEW_EMAIL, {
                    input: { type, storeCode: 'email-store-a', scope },
                });
                return previewEmail.subject;
            };

            // Store A has its own subject from the test above.
            expect(await preview()).toBe('Subject for STORE');
            expect(await preview('STORE')).toBe('Subject for STORE');
            expect(await preview('ALL_STORES')).toBe('For all Stores');

            const other = await adminClient.query(PREVIEW_EMAIL, {
                input: { type, storeCode: 'email-store-b', scope: 'STORE' },
            });
            expect(other.previewEmail.subject).toBe('For all Stores');
        });
    });

    describe('sending', () => {
        let orderId: string;
        let orderCode: string;
        let confirmationTargetId: string;
        let paymentTargetId: string;
        const anyId = expect.any(String);
        let customerEmail: string;

        /** Waits for the email job to send an email that matches. The job queue runs in the background. */
        async function waitForEmail(match: (email: EmailDetails) => boolean): Promise<EmailDetails> {
            const deadline = Date.now() + 10_000;
            while (Date.now() < deadline) {
                const email = sent.find(match);
                if (email) {
                    return email;
                }
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            throw new Error(`No matching email was sent. Sent: ${sent.map(e => e.subject).join(', ')}`);
        }

        async function orderNotes(): Promise<string[]> {
            const { order } = await adminClient.query(
                gql`
                    query OrderHistory($id: ID!) {
                        order(id: $id) {
                            history {
                                items {
                                    type
                                    data
                                }
                            }
                        }
                    }
                `,
                { id: orderId },
            );
            return order.history.items
                .filter((entry: { type: string }) => entry.type === 'ORDER_NOTE')
                .map((entry: { data: { note: string } }) => entry.data.note);
        }

        const SEND_ORDER_EMAIL = gql`
            mutation SendOrderEmail($input: SendOrderEmailInput!) {
                sendOrderEmail(input: $input) {
                    success
                    recipient
                }
            }
        `;

        beforeAll(async () => {
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
            await shopClient.asAnonymousUser();
            const shop = async (document: string, variables?: Record<string, unknown>) => {
                const result = await shopClient.query(gql(document), variables);
                const value: any = Object.values(result)[0];
                if (value?.errorCode) {
                    throw new Error(`${document}: ${String(value.message)}`);
                }
                return value;
            };
            const fragment = `... on Order { id code state } ... on ErrorResult { errorCode message }`;
            const { productVariants } = await adminClient.query(gql`
                query {
                    productVariants(options: { filter: { sku: { eq: "TEST-01" } } }) {
                        items {
                            id
                        }
                    }
                }
            `);
            const added = await shop(
                `mutation ($id: ID!) { addItemToOrder(productVariantId: $id, quantity: 1) { ${fragment} } }`,
                { id: productVariants.items[0].id },
            );
            orderId = added.id;
            orderCode = added.code;
            customerEmail = `email-e2e-${String(orderCode).toLowerCase()}@example.com`;
            await shop(
                `mutation ($input: CreateCustomerInput!) { setCustomerForOrder(input: $input) { ${fragment} } }`,
                {
                    input: { firstName: 'Email', lastName: 'Tester', emailAddress: customerEmail },
                },
            );
            await shop(
                `mutation ($input: CreateAddressInput!) { setOrderShippingAddress(input: $input) { ${fragment} } }`,
                { input: { fullName: 'Email Tester', streetLine1: '1 Test Street', countryCode: 'GB' } },
            );
            const methods = await shop(`query { eligibleShippingMethods { id } }`);
            await shop(
                `mutation ($shippingMethods: [ShippingMethodSelectionInput!]!) { setOrderShippingMethod(shippingMethods: $shippingMethods) { ${fragment} } }`,
                {
                    shippingMethods: [{ shippingMethodId: methods[0].id }],
                },
            );
            await shop(`mutation { transitionOrderToState(state: "ArrangingPayment") { ${fragment} } }`);

            const { addManualPaymentToOrder } = await adminClient.query(
                gql`
                    mutation AddManualPayment($input: ManualPaymentInput!) {
                        addManualPaymentToOrder(input: $input) {
                            ... on Order {
                                state
                            }
                            ... on ErrorResult {
                                message
                            }
                        }
                    }
                `,
                { input: { orderId, method: 'manual', transactionId: 'tx-1', metadata: {} } },
            );
            expect(addManualPaymentToOrder.state).toBe('PaymentSettled');
        }, TEST_SETUP_TIMEOUT_MS);

        it('sends the order confirmation when the payment is settled, and notes it in the history', async () => {
            const email = await waitForEmail(e => e.recipient === customerEmail);
            expect(email.subject).toBe(`Order confirmation for #${orderCode}`);
            expect(email.from).toBe('shop@example.com');
            expect(email.body).toContain(orderCode);

            await expect.poll(orderNotes).toContain(`Email "Order confirmation" sent to ${customerEmail}`);
        });

        it('lists which order emails can be sent', async () => {
            const { orderEmails } = await adminClient.query(
                gql`
                    query OrderEmails($orderId: ID!) {
                        orderEmails(orderId: $orderId) {
                            recipient
                            emails {
                                type
                                targets {
                                    id
                                    eligible
                                    reason
                                }
                            }
                        }
                    }
                `,
                { orderId },
            );
            expect(orderEmails.recipient).toBe(customerEmail);
            const targetsOf = (type: string) =>
                orderEmails.emails.find((e: { type: string }) => e.type === type)?.targets;
            // A target id is the id that the email definition gives it, so the API does not encode it.
            expect(targetsOf('order-confirmation')).toEqual([{ id: anyId, eligible: true, reason: null }]);
            expect(targetsOf('payment-failed')).toEqual([
                { id: anyId, eligible: false, reason: 'The payment is "Settled", not Declined or Error.' },
            ]);
            confirmationTargetId = targetsOf('order-confirmation')[0].id;
            paymentTargetId = targetsOf('payment-failed')[0].id;
        });

        it('sends an eligible order email by hand', async () => {
            const before = sent.length;
            const { sendOrderEmail } = await adminClient.query(SEND_ORDER_EMAIL, {
                input: {
                    orderId,
                    type: 'order-confirmation',
                    targetId: confirmationTargetId,
                    recipient: 'copy@example.com',
                },
            });
            expect(sendOrderEmail).toEqual({ success: true, recipient: 'copy@example.com' });

            const email = await waitForEmail(e => e.recipient === 'copy@example.com');
            expect(email.subject).toBe(`Order confirmation for #${orderCode}`);
            expect(sent.length).toBe(before + 1);
            await expect
                .poll(orderNotes)
                .toContain(
                    `Email "Order confirmation" (Order ${orderCode}) sent to copy@example.com, sent manually`,
                );
        });

        describe('test emails', () => {
            const SEND_TEST_EMAIL = gql`
                mutation SendTestEmail($input: SendTestEmailInput!) {
                    sendTestEmail(input: $input) {
                        recipient
                    }
                }
            `;

            afterAll(async () => {
                adminClient.setSalesChannelToken(null);
                await adminClient.asSuperAdmin();
            });

            it('sends the email with the unsaved text to the address only, and adds no history note', async () => {
                adminClient.setSalesChannelToken(null);
                await adminClient.asSuperAdmin();
                const notesBefore = await orderNotes();
                // There are several Stores, so the request names the Store of the email.
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                const { sendTestEmail } = await adminClient.query(SEND_TEST_EMAIL, {
                    input: {
                        type: 'order-confirmation',
                        sampleArgs: { order: orderCode },
                        content: { subject: 'Draft subject for {{ orderCode }}' },
                        to: ' tester@example.com ',
                    },
                });
                expect(sendTestEmail).toEqual({ recipient: 'tester@example.com' });

                const email = await waitForEmail(e => e.recipient === 'tester@example.com');
                expect(email.subject).toBe(`[Test] Draft subject for ${orderCode}`);
                expect(email.body).toContain(orderCode);
                expect(email.cc).toBeUndefined();
                expect(email.bcc).toBeUndefined();
                // The draft was not saved.
                const { emailContent } = await adminClient.query(EMAIL_CONTENT, {
                    type: 'order-confirmation',
                    languageCode: 'en',
                    scope: 'ALL_STORES',
                });
                expect(emailContent.fields.find((f: { name: string }) => f.name === 'subject').value).toBe(
                    null,
                );
                await new Promise(resolve => setTimeout(resolve, 300));
                adminClient.setSalesChannelToken(null);
                expect(await orderNotes()).toEqual(notesBefore);
            });

            it('leaves out the cc and bcc of the email', async () => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                await adminClient.query(SEND_TEST_EMAIL, {
                    input: { type: 'admin-invite-with-copies', to: 'copies@example.com' },
                });
                const email = await waitForEmail(e => e.recipient === 'copies@example.com');
                expect(email.cc).toBeUndefined();
                expect(email.bcc).toBeUndefined();
                adminClient.setSalesChannelToken(null);
            });

            it('refuses an address that is not an email address', async () => {
                const before = sent.length;
                const error = await errorOf(
                    adminClient.query(SEND_TEST_EMAIL, { input: { type: 'admin-invite', to: 'nope' } }),
                );
                expect(error).toBe('"nope" is not an email address');
                await new Promise(resolve => setTimeout(resolve, 300));
                expect(sent.length).toBe(before);
            });

            it('needs both PreviewEmail and UpdateSettings', async () => {
                const input = { input: { type: 'admin-invite', to: 'permissions@example.com' } };
                const loginInDefaultStore = async (code: string, permissions: string[]) => {
                    await loginWithPermissions(code, permissions);
                    adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                };
                await loginInDefaultStore('test-sender-preview-only', ['PreviewEmail']);
                expect(await errorOf(adminClient.query(SEND_TEST_EMAIL, input))).toMatch(
                    /not currently authorized/,
                );
                await loginInDefaultStore('test-sender-settings-only', ['ReadSettings', 'UpdateSettings']);
                expect(await errorOf(adminClient.query(SEND_TEST_EMAIL, input))).toMatch(
                    /not currently authorized/,
                );

                await loginInDefaultStore('test-sender', ['PreviewEmail', 'UpdateSettings']);
                const { sendTestEmail } = await adminClient.query(SEND_TEST_EMAIL, input);
                expect(sendTestEmail.recipient).toBe('permissions@example.com');
                const email = await waitForEmail(e => e.recipient === 'permissions@example.com');
                // The Stores tests stored this subject for all Stores.
                expect(email.subject).toBe('[Test] For all Stores');
            });
        });

        it('refuses an order email that the order is not eligible for', async () => {
            const before = sent.length;
            const error = await errorOf(
                adminClient.query(SEND_ORDER_EMAIL, {
                    input: { orderId, type: 'payment-failed', targetId: paymentTargetId },
                }),
            );
            expect(error).toBe('The payment is "Settled", not Declined or Error.');
            await new Promise(resolve => setTimeout(resolve, 300));
            expect(sent.length).toBe(before);
        });
    });

    describe('the sample data of the order emails', () => {
        const fragment = `... on Order { id code state } ... on ErrorResult { errorCode message }`;

        let shippedCode: string;
        let declinedCode: string;

        async function run(client: typeof shopClient, document: string, variables?: Record<string, unknown>) {
            const result = await client.query(gql(document), variables);
            const value: any = Object.values(result)[0];
            if (value?.errorCode) {
                throw new Error(`${document}: ${String(value.message)}`);
            }
            return value;
        }
        const shop = (document: string, variables?: Record<string, unknown>) =>
            run(shopClient, document, variables);
        const admin = (document: string, variables?: Record<string, unknown>) =>
            run(adminClient, document, variables);

        /** Places an order for a new customer, and pays it with the payment method. */
        async function placeOrder(name: string, method: string) {
            await shopClient.asAnonymousUser();
            const { productVariants } = await adminClient.query(gql`
                query {
                    productVariants(options: { filter: { sku: { eq: "TEST-01" } } }) {
                        items {
                            id
                        }
                    }
                }
            `);
            const added = await shop(
                `mutation ($id: ID!) { addItemToOrder(productVariantId: $id, quantity: 2) { ${fragment} } }`,
                { id: productVariants.items[0].id },
            );
            await shop(
                `mutation ($input: CreateCustomerInput!) { setCustomerForOrder(input: $input) { ${fragment} } }`,
                { input: { firstName: name, lastName: 'Sample', emailAddress: `${name}@example.com` } },
            );
            await shop(
                `mutation ($input: CreateAddressInput!) { setOrderShippingAddress(input: $input) { ${fragment} } }`,
                { input: { fullName: name, streetLine1: '1 Test Street', countryCode: 'GB' } },
            );
            const methods = await shop(`query { eligibleShippingMethods { id } }`);
            await shop(
                `mutation ($shippingMethods: [ShippingMethodSelectionInput!]!) { setOrderShippingMethod(shippingMethods: $shippingMethods) { ${fragment} } }`,
                { shippingMethods: [{ shippingMethodId: methods[0].id }] },
            );
            await shop(`mutation { transitionOrderToState(state: "ArrangingPayment") { ${fragment} } }`);
            // A declined payment is an error result, but the Payment is stored
            await shopClient
                .query(
                    gql(`mutation ($input: PaymentInput!) {
                        addPaymentToOrder(input: $input) { ${fragment} }
                    }`),
                    { input: { method, metadata: {} } },
                )
                .catch(() => undefined);
            return added.code as string;
        }

        beforeAll(async () => {
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            for (const handler of [refundablePaymentHandler, decliningPaymentHandler]) {
                await admin(
                    `mutation ($input: CreatePaymentMethodInput!) {
                        createPaymentMethod(input: $input) { id }
                    }`,
                    {
                        input: {
                            code: handler.code,
                            enabled: true,
                            handler: { code: handler.code, arguments: [] },
                            translations: [{ languageCode: 'en', name: handler.code }],
                        },
                    },
                );
            }
            // A paid order with a delivered fulfillment and a settled refund
            shippedCode = await placeOrder('shipped', refundablePaymentHandler.code);
            const { orders } = await adminClient.query(gql`
                query {
                    orders(options: { sort: { id: DESC }, take: 1 }) {
                        items {
                            id
                            lines {
                                id
                            }
                            payments {
                                id
                            }
                        }
                    }
                }
            `);
            const paid = orders.items[0];
            const fulfillment = await admin(
                `mutation ($input: FulfillOrderInput!) {
                    addFulfillmentToOrder(input: $input) { ... on Fulfillment { id state } ... on ErrorResult { errorCode message } }
                }`,
                {
                    input: {
                        lines: paid.lines.map((l: { id: string }) => ({ orderLineId: l.id, quantity: 2 })),
                        handler: {
                            code: 'manual-fulfillment',
                            arguments: [{ name: 'method', value: 'Post' }],
                        },
                    },
                },
            );
            for (const state of ['Shipped', 'Delivered']) {
                await admin(
                    `mutation ($id: ID!, $state: String!) {
                        transitionFulfillmentToState(id: $id, state: $state) { ... on Fulfillment { id state } ... on ErrorResult { errorCode message } }
                    }`,
                    { id: fulfillment.id, state },
                );
            }
            await admin(
                `mutation ($input: RefundOrderInput!) {
                    refundOrder(input: $input) { ... on Refund { id state } ... on ErrorResult { errorCode message } }
                }`,
                {
                    input: {
                        paymentId: paid.payments[0].id,
                        amount: 100,
                        reason: 'Damaged',
                        lines: paid.lines.map((l: { id: string }) => ({ orderLineId: l.id, quantity: 1 })),
                    },
                },
            );
            // A cancelled order
            await placeOrder('cancelled', refundablePaymentHandler.code);
            const { orders: latest } = await adminClient.query(gql`
                query {
                    orders(options: { sort: { id: DESC }, take: 1 }) {
                        items {
                            id
                        }
                    }
                }
            `);
            await admin(
                `mutation ($input: CancelOrderInput!) {
                    cancelOrder(input: $input) { ... on Order { id state } ... on ErrorResult { errorCode message } }
                }`,
                { input: { orderId: latest.items[0].id, cancelShipping: true } },
            );
            // An order with a declined payment
            declinedCode = await placeOrder('declined', decliningPaymentHandler.code);
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
        });

        // The sample queries page through the orders with the ordered column selected, which
        // Postgres needs when TypeORM wraps a joined, paged query in a DISTINCT subquery.
        it.each([
            ['order-shipped', 'shipped'],
            ['order-delivered', 'shipped'],
            ['order-refunded', 'shipped'],
            ['payment-failed', 'declined'],
        ])('previews the %s email from the order with data for it', async (type, which) => {
            const { previewEmail } = await adminClient.query(PREVIEW_EMAIL, { input: { type } });
            expect(previewEmail.type).toBe(type);
            expect(previewEmail.subject).toContain(`#${which === 'shipped' ? shippedCode : declinedCode}`);
        });

        it.each([
            ['the original payment method', 'refund-original', undefined],
            ['another destination', 'refund-credit', storeCreditDestination.code],
        ])('says where a refund to %s goes', async (_, customer, destination) => {
            await placeOrder(customer, refundablePaymentHandler.code);
            const { orders } = await adminClient.query(gql`
                query {
                    orders(options: { sort: { id: DESC }, take: 1 }) {
                        items {
                            payments {
                                id
                            }
                        }
                    }
                }
            `);
            const { refundOrder } = await adminClient.query(
                gql`
                    mutation ($input: RefundOrderInput!) {
                        refundOrder(input: $input) {
                            ... on Refund {
                                state
                                destination
                            }
                        }
                    }
                `,
                { input: { paymentId: orders.items[0].payments[0].id, amount: 100, destination } },
            );
            expect(refundOrder).toEqual({ state: 'Settled', destination: destination ?? null });

            const isRefundEmail = (e: EmailDetails) =>
                e.recipient === `${customer}@example.com` && e.subject.startsWith('Refund');
            await expect.poll(() => sent.some(isRefundEmail), { timeout: 10_000 }).toBe(true);
            const { body } = sent.find(isRefundEmail) as EmailDetails;
            expect(body.includes('The refund goes to your original payment method.')).toBe(!destination);
            expect(body.includes('This refund does not go to your original payment method.')).toBe(
                !!destination,
            );
            expect(body).not.toContain(storeCreditDestination.code);
        });

        it('check() renders every email without a failure or a skipped email', async () => {
            const { stores } = await adminClient.query(gql`
                query {
                    stores {
                        items {
                            code
                        }
                    }
                }
            `);
            const storeCode = stores.items.find(
                (s: { code: string }) => !s.code.startsWith('email-store'),
            ).code;
            const { ok, results } = await server.app.get(EmailPreviewService).check({ storeCode });
            const problems = results.filter(r => !r.ok || r.skipped);
            expect(problems.map(r => `${r.type}: ${r.message ?? r.error?.message}`)).toEqual([]);
            expect(ok).toBe(true);
        });

        describe('email extensions and plugin emails', () => {
            /** The code of the e2e default Store, which has sample data. */
            async function defaultStoreCode(): Promise<string> {
                const { stores } = await adminClient.query(gql`
                    query {
                        stores {
                            items {
                                code
                            }
                        }
                    }
                `);
                return stores.items.find((s: { code: string }) => !s.code.startsWith('email-store')).code;
            }

            /** Waits for an email to the address. The job queue runs in the background. */
            async function emailTo(recipient: string): Promise<EmailDetails> {
                await expect
                    .poll(() => sent.some(e => e.recipient === recipient), { timeout: 10_000 })
                    .toBe(true);
                return sent.find(e => e.recipient === recipient) as EmailDetails;
            }

            it('adds the rows of an extension, read from the database, to the order confirmation', async () => {
                const code = await placeOrder('ext-rows', refundablePaymentHandler.code);
                const email = await emailTo('ext-rows@example.com');
                expect(email.body).toContain('Reference');
                expect(email.body).toContain(`REF-${code}`);
                expect(email.body).toContain('SKU: TEST-01');
            });

            it('does not send an email that the async filter of an extension stops', async () => {
                await placeOrder('skip-ext', refundablePaymentHandler.code);
                // An email that is sent after it is the barrier.
                await placeOrder('ext-barrier', refundablePaymentHandler.code);
                await emailTo('ext-barrier@example.com');
                expect(sent.filter(e => e.recipient === 'skip-ext@example.com')).toEqual([]);
            });

            it('shows the rows in the preview and in a test email', async () => {
                const { previewEmail } = await adminClient.query(
                    gql`
                        query PreviewEmailHtml($input: EmailPreviewInput!) {
                            previewEmail(input: $input) {
                                html
                            }
                        }
                    `,
                    { input: { type: 'order-confirmation', sampleArgs: { order: shippedCode } } },
                );
                expect(previewEmail.html).toContain(`REF-${shippedCode}`);
                await adminClient.query(
                    gql`
                        mutation SendTestEmail($input: SendTestEmailInput!) {
                            sendTestEmail(input: $input) {
                                recipient
                            }
                        }
                    `,
                    {
                        input: {
                            type: 'order-confirmation',
                            sampleArgs: { order: shippedCode },
                            to: 'ext-test@example.com',
                        },
                    },
                );
                expect((await emailTo('ext-test@example.com')).body).toContain(`REF-${shippedCode}`);
            });

            it('lets admins change the label of a row, and use its value in the text', async () => {
                const { emailContent } = await adminClient.query(EMAIL_CONTENT, {
                    type: 'order-confirmation',
                    languageCode: 'en',
                    scope: 'ALL_STORES',
                });
                expect(emailContent.fields.map((f: { name: string }) => f.name)).toEqual(
                    expect.arrayContaining(['orderReferenceLabel', 'lineSkuLabel']),
                );
                const update = (content: Record<string, string>) =>
                    adminClient.query(UPDATE_EMAIL_CONTENT, {
                        input: {
                            type: 'order-confirmation',
                            languageCode: 'en',
                            scope: 'ALL_STORES',
                            content,
                        },
                    });
                await update({ orderReferenceLabel: 'Your reference', title: 'Order {{ orderReference }}' });
                try {
                    const { previewEmail } = await adminClient.query(
                        gql`
                            query PreviewEmailHtml($input: EmailPreviewInput!) {
                                previewEmail(input: $input) {
                                    html
                                }
                            }
                        `,
                        { input: { type: 'order-confirmation', sampleArgs: { order: shippedCode } } },
                    );
                    expect(previewEmail.html).toContain('Your reference');
                    expect(previewEmail.html).toContain(`Order REF-${shippedCode}`);
                } finally {
                    await update({ orderReferenceLabel: '', title: '' });
                }
            });

            it('reports where each template comes from', async () => {
                const { emailOverview } = await adminClient.query(gql`
                    query {
                        emailOverview {
                            emails {
                                type
                                templateOrigin
                            }
                        }
                    }
                `);
                const origins = Object.fromEntries(
                    emailOverview.emails.map((e: { type: string; templateOrigin: string }) => [
                        e.type,
                        e.templateOrigin,
                    ]),
                );
                expect(origins['order-confirmation']).toBe('package-default');
                expect(origins['plugin-password-reset']).toBe('plugin:@acme/e2e-plugin');
                const { stores } = await adminClient.query(gql`
                    query {
                        stores {
                            items {
                                code
                            }
                        }
                    }
                `);
                const storeCode = stores.items.find(
                    (s: { code: string }) => !s.code.startsWith('email-store'),
                ).code;
                const { results } = await server.app
                    .get(EmailPreviewService)
                    .check({ storeCode, types: ['plugin-password-reset'] });
                expect(results.map(r => [r.ok, r.templateOrigin])).toEqual([
                    [true, 'plugin:@acme/e2e-plugin'],
                ]);
            });

            it('adds rows of a shared point and of its own point to an email that is not about an order', async () => {
                const { previewEmail } = await adminClient.query(PREVIEW_EMAIL_HTML, {
                    input: { type: 'quote-sent' },
                });
                // The label comes from the row, the template does not name its content slot.
                expect(previewEmail.html).toMatch(
                    /QUOTE-SKU(<!-- -->)?<span><br\/><span[^>]*>Discount: 10%<\/span>/,
                );
                expect(previewEmail.html).toContain('PO number');
                expect(previewEmail.html).toContain('PO-Q-1');
                expect(previewEmail.warnings).toEqual([]);
                const fieldsOf = async (type: string) => {
                    const { emailContent } = await adminClient.query(EMAIL_CONTENT, {
                        type,
                        languageCode: 'en',
                        scope: 'ALL_STORES',
                    });
                    return emailContent.fields.map((f: { name: string }) => f.name);
                };
                expect(await fieldsOf('quote-sent')).toEqual(
                    expect.arrayContaining(['purchaseOrderNumberLabel', 'lineDiscountLabel']),
                );
                // Each email gets the label fields of the points it declares only.
                const orderFields = await fieldsOf('order-confirmation');
                expect(orderFields).toContain('purchaseOrderNumberLabel');
                expect(orderFields).not.toContain('lineDiscountLabel');
                const registerFields = await fieldsOf('email-verification');
                for (const label of [
                    'orderReferenceLabel',
                    'lineSkuLabel',
                    'purchaseOrderNumberLabel',
                    'lineDiscountLabel',
                ]) {
                    expect(registerFields).not.toContain(label);
                }
            });

            it('reports an extension point with rows that the template does not render', async () => {
                const { previewEmail } = await adminClient.query(PREVIEW_EMAIL_HTML, {
                    input: { type: 'quote-reminder' },
                });
                expect(previewEmail.html).toContain('PO-Q-1');
                expect(previewEmail.html).not.toContain('QUOTE-SKU');
                expect(previewEmail.warnings).toEqual([
                    expect.stringContaining(
                        'does not render the extension point "quoteLineDetails" (Quote line), so the rows of ' +
                            'the email extensions "e2e-quote-discount" are missing',
                    ),
                ]);
                const { ok, results } = await server.app
                    .get(EmailPreviewService)
                    .check({ storeCode: await defaultStoreCode(), types: ['quote-sent', 'quote-reminder'] });
                expect(ok).toBe(true);
                expect(results.map(r => [r.type, r.ok, r.warnings?.length ?? 0])).toEqual([
                    ['quote-sent', true, 0],
                    ['quote-reminder', true, 1],
                ]);
            });

            it('refuses to start with an extension that names an email that is not configured', () => {
                // purchaseOrderExtension skips the quote-expired email, which this server does not configure.
                const strict = {
                    ...purchaseOrderExtension,
                    skipUnconfiguredEmails: false,
                } as typeof purchaseOrderExtension;
                expect(() =>
                    EmailPlugin.init({
                        emails: [...defaultEmails, quoteSentEmail, quoteReminderEmail],
                        extensions: [strict],
                        defaultFrom: 'shop@example.com',
                        transport: { type: 'none' },
                    }),
                ).toThrow(
                    'The email extension "e2e-purchase-order" names emails that are not configured: quote-expired',
                );
            });

            it('refuses to start with rows for a point that a targeted email does not declare', () => {
                // The types reject this extension; a cast gets past them, the start-up check does not.
                const lineComments = defineEmailExtension({
                    name: 'e2e-line-comments',
                    emails: [orderConfirmationEmail],
                    rows: { lineDetails: { lineComment: { label: 'Comment', value: () => 'x' } } },
                });
                const emails = [...defaultEmails, quoteSentEmail];
                expect(() =>
                    EmailPlugin.init({
                        emails,
                        extensions: [
                            { ...lineComments, emails: [orderConfirmationEmail, quoteSentEmail] } as any,
                        ],
                        defaultFrom: 'shop@example.com',
                        transport: { type: 'none' },
                    }),
                ).toThrow(
                    'The email extension "e2e-line-comments" adds rows to the extension point "lineDetails", ' +
                        'which the "quote-sent" email does not declare. It declares: details, quoteLineDetails.',
                );
            });
        });
    });
});

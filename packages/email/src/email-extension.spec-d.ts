import { FulfillmentStateTransitionEvent, ID, Order, RequestContext, VendureEvent } from '@vendure/core';
import { describe, expectTypeOf, it } from 'vitest';

import { EmailExtensionItemRows } from './components/order-blocks';
import { defineEmail } from './define-email';
import {
    defineEmailExtension,
    defineEmailExtensionPoint,
    emailDetails,
    EmailExtension,
    emailExtensionData,
    EmailLineRef,
    useEmailExtensionRows,
    orderLineDetails,
    RenderedEmailExtensionRow,
    rowLabelSlot,
} from './email-extension';
import { emailVerificationEmail } from './emails/email-verification/definition';
import { orderConfirmationEmail } from './emails/order-confirmation/definition';
import { orderDeliveredEmail } from './emails/order-delivered/definition';
import { orderRefundedEmail } from './emails/order-refunded/definition';
import { orderShippedEmail } from './emails/order-shipped/definition';
import { defineEmailTemplate } from './template/email-template';
import { EmailPluginOptions } from './types';

/*
 * Type-level tests of the email extension API. Run with `vitest --typecheck`, so that a
 * `@ts-expect-error` that no longer has an error fails the test run.
 */

declare function isCollectedInStore(ctx: RequestContext, fulfillmentId: ID): Promise<boolean>;

class QuoteSentEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public quote: { id: ID; code: string; customerEmail: string; purchaseOrderNumber?: string },
    ) {
        super();
    }
}

interface EmailQuoteLine {
    id: string;
    sku: string;
}

/** A plugin's own extension point: rows for each quote line. */
const quoteLineDetails = defineEmailExtensionPoint<EmailQuoteLine>({ label: 'Quote line', perItem: true });

/** A plugin's own email, which is not about an order, with its own extension points. */
const quoteSentEmail = defineEmail({
    type: 'quote-sent',
    event: QuoteSentEvent,
    extensionPoints: { details: emailDetails, quoteLineDetails },
    data: ({ event }) => ({ quote: event.quote }),
    recipient: ({ data }) => data.quote.customerEmail,
    template: defineEmailTemplate({ subject: 'Your quote', body: () => null }),
});

describe('defineEmailExtension()', () => {
    it('types data and rows from the targeted order emails', () => {
        const orderComments = defineEmailExtension({
            name: 'order-comments',
            emails: [orderConfirmationEmail, orderShippedEmail, orderDeliveredEmail],
            data: ({ data }) => {
                // every targeted definition returns an order
                const order = data.order as Order & { customFields: { buyerComment?: string } };
                const lineComments: Record<string, string> = {};
                for (const line of order.lines) {
                    const comment = (line.customFields as { comment?: string }).comment;
                    if (comment) {
                        lineComments[String(line.id)] = comment;
                    }
                }
                const buyerComment = order.customFields.buyerComment;
                return buyerComment || Object.keys(lineComments).length
                    ? { buyerComment, lineComments }
                    : undefined;
            },
            sample: () => ({
                buyerComment: 'Please deliver before noon.',
                lineComments: {} as Record<string, string>,
            }),
            rows: {
                // `details` and `lineDetails` are offered because all three emails declare them
                details: {
                    buyerComment: { label: 'Your comment', value: data => data.buyerComment },
                },
                lineDetails: {
                    lineComment: {
                        label: 'Comment',
                        value: (data, line) => {
                            expectTypeOf(line).toEqualTypeOf<EmailLineRef>();
                            return data.lineComments[String(line.id)];
                        },
                    },
                },
            },
        });
        // A custom template reads the data with the type of the extension.
        expectTypeOf(emailExtensionData({}, orderComments)).toEqualTypeOf<
            { buyerComment: string | undefined; lineComments: Record<string, string> } | undefined
        >();
        // The plugin takes it.
        expectTypeOf(orderComments).toExtend<NonNullable<EmailPluginOptions['extensions']>[number]>();
    });

    it('types the event of a filter from the definition', () => {
        defineEmailExtension({
            name: 'click-and-collect',
            emails: [orderDeliveredEmail],
            filter: async ({ event }) => {
                expectTypeOf(event).toEqualTypeOf<FulfillmentStateTransitionEvent>();
                return !(await isCollectedInStore(event.ctx, event.fulfillment.id));
            },
        });
    });

    it('offers the points that an order email and a plugin email share', () => {
        defineEmailExtension({
            name: 'purchase-order',
            // `details` is the point they share
            emails: [orderConfirmationEmail, quoteSentEmail],
            data: ({ data }) => {
                const purchaseOrderNumber =
                    'quote' in data
                        ? data.quote.purchaseOrderNumber
                        : (data.order.customFields as { purchaseOrderNumber?: string }).purchaseOrderNumber;
                return purchaseOrderNumber ? { purchaseOrderNumber } : undefined;
            },
            sample: () => ({ purchaseOrderNumber: 'PO-4711' }),
            rows: {
                details: {
                    purchaseOrderNumber: { label: 'PO number', value: data => data.purchaseOrderNumber },
                },
            },
        });
    });

    it("types the item of a plugin's own point", () => {
        defineEmailExtension({
            name: 'quote-sku',
            emails: [quoteSentEmail],
            data: () => ({ show: true }),
            rows: {
                quoteLineDetails: {
                    sku: {
                        label: 'SKU',
                        value: (data, line) => {
                            expectTypeOf(line).toEqualTypeOf<EmailQuoteLine>();
                            return data.show ? line.sku : undefined;
                        },
                    },
                },
            },
        });
    });

    it('takes generic keys for every email, and type strings', () => {
        const loyalty = defineEmailExtension({
            name: 'loyalty',
            data: ({ ctx }) => (ctx.activeUserId ? { points: 120 } : undefined),
            variables: { loyaltyPoints: { label: 'Loyalty points', value: data => data.points } },
        });
        expectTypeOf(loyalty).toExtend<EmailExtension<any, any>>();
        defineEmailExtension({
            name: 'by-string',
            emails: ['order-delivered'],
            filter: ({ definition }) => definition.type === 'order-delivered',
        });
    });

    it('rejects rows for a point that a targeted email does not declare', () => {
        defineEmailExtension({
            name: 'rejected-no-points',
            emails: [emailVerificationEmail],
            data: () => ({ comment: 'x' }),
            // @ts-expect-error the register email declares no extension points, so it has no rows
            rows: {
                lineDetails: { c: { label: 'Comment', value: (data: { comment: string }) => data.comment } },
            },
        });
        defineEmailExtension({
            name: 'rejected-not-shared',
            emails: [orderConfirmationEmail, emailVerificationEmail],
            data: () => ({ comment: 'x' }),
            // @ts-expect-error one of the emails has no `details` point
            rows: {
                details: { c: { label: 'Comment', value: (data: { comment: string }) => data.comment } },
            },
        });
        defineEmailExtension({
            name: 'rejected-refunded',
            emails: [orderConfirmationEmail, orderRefundedEmail],
            data: () => ({ comment: 'x' }),
            rows: {
                details: { c: { label: 'Comment', value: data => data.comment } },
                // @ts-expect-error `order-refunded` shows no lines, so it declares only `details`
                lineDetails: { l: { label: 'Comment', value: (data: { comment: string }) => data.comment } },
            },
        });
        defineEmailExtension({
            name: 'rejected-quote',
            emails: [orderConfirmationEmail, quoteSentEmail],
            data: () => ({ comment: 'x' }),
            rows: {
                // @ts-expect-error `lineDetails` is a point of the order emails only
                lineDetails: { l: { label: 'Comment', value: (data: { comment: string }) => data.comment } },
            },
        });
    });

    it('rejects rows without definitions in `emails`', () => {
        defineEmailExtension({
            name: 'rejected-every-email',
            data: () => ({ comment: 'x' }),
            // @ts-expect-error an extension for every email has no rows
            rows: {
                details: { c: { label: 'Comment', value: (data: { comment: string }) => data.comment } },
            },
        });
        defineEmailExtension({
            name: 'rejected-string',
            emails: ['order-confirmation'],
            data: () => ({ comment: 'x' }),
            // @ts-expect-error a type string carries no points: pass the definition to add rows
            rows: {
                details: { c: { label: 'Comment', value: (data: { comment: string }) => data.comment } },
            },
        });
    });

    it('types data and row arguments by email and point', () => {
        defineEmailExtension({
            name: 'rejected-data',
            emails: [emailVerificationEmail],
            // @ts-expect-error the register email has no order
            data: ({ data }) => ({ code: data.order.code }),
        });
        defineEmailExtension({
            name: 'rejected-item',
            emails: [orderConfirmationEmail],
            data: () => ({ comment: 'x' }),
            rows: {
                // @ts-expect-error a row of `details` is about the email, so `value` gets no line
                details: { c: { label: 'Comment', value: (data, line: { id: string }) => line.id } },
            },
        });
    });
});

describe('defineEmailExtensionPoint()', () => {
    it('requires perItem exactly when the point has an item type', () => {
        // @ts-expect-error a point with an item type is per item
        defineEmailExtensionPoint<EmailQuoteLine>({ label: 'Quote line' });
        // @ts-expect-error a point without an item type is not per item
        defineEmailExtensionPoint({ label: 'Details', perItem: true });
    });

    it('types the item that useEmailExtensionRows() takes', () => {
        // Type-level only: this file is type-checked, not run.
        useEmailExtensionRows(orderLineDetails, { id: 1 });
        useEmailExtensionRows(emailDetails);
        // @ts-expect-error the item of an order line point is an order line
        useEmailExtensionRows(orderLineDetails, { sku: 'x' });
        // @ts-expect-error a per-item point needs the item
        useEmailExtensionRows(orderLineDetails);
    });

    it('returns rows with their label', () => {
        const [row] = useEmailExtensionRows(emailDetails);
        expectTypeOf(row).toEqualTypeOf<RenderedEmailExtensionRow>();
        expectTypeOf(row.label).toEqualTypeOf<string>();
        expectTypeOf(rowLabelSlot('purchaseOrderNumber')).toEqualTypeOf<string>();
    });

    it('types the item that EmailExtensionItemRows takes', () => {
        EmailExtensionItemRows({ extensionPoint: orderLineDetails, item: { id: 1 } });
        EmailExtensionItemRows({ extensionPoint: quoteLineDetails, item: { id: 'a', sku: 'SKU-A' } });
        // @ts-expect-error the item of an order line point is an order line
        EmailExtensionItemRows({ extensionPoint: orderLineDetails, item: { sku: 'x' } });
        // @ts-expect-error the item of a quote line point is a quote line
        EmailExtensionItemRows({ extensionPoint: quoteLineDetails, item: { id: 1 } });
    });
});

describe('skipUnconfiguredEmails', () => {
    it('keeps the rows typed by every listed email', () => {
        defineEmailExtension({
            name: 'optional-order-emails',
            emails: [orderConfirmationEmail, orderShippedEmail, orderRefundedEmail],
            skipUnconfiguredEmails: true,
            data: ({ data }) => ({ code: data.order.code }),
            rows: { details: { orderReference: { label: 'Reference', value: data => data.code } } },
        });
        defineEmailExtension({
            name: 'optional-line-rows',
            emails: [orderConfirmationEmail, orderRefundedEmail],
            skipUnconfiguredEmails: true,
            data: () => ({ comment: 'x' }),
            rows: {
                // @ts-expect-error `order-refunded` declares only `details`, also when it may be skipped
                lineDetails: { lineComment: { label: 'Comment', value: data => data.comment } },
            },
        });
    });
});

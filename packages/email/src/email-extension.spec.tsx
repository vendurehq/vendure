import { LanguageCode } from '@vendure/common/lib/generated-types';
import { Job, RequestContext, VendureEvent } from '@vendure/core';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';

import { ejectTemplate } from './cli/eject';
import { EmailText } from './components/blocks';
import { EmailExtensionItemRows, EmailExtensionRows } from './components/order-blocks';
import { defineEmail, definePluginEmails, prepareEmail } from './define-email';
import {
    defineEmailExtension,
    defineEmailExtensionPoint,
    emailDetails,
    emailExtensionData,
    orderEmailExtensionPoints,
    rowLabelSlot,
    useEmailExtensionPointRendered,
    useEmailExtensionRows,
    validateEmailExtensions,
} from './email-extension';
import { EmailRenderService } from './email-render.service';
import {
    defaultEmails,
    emailVerificationEmail,
    orderCancelledEmail,
    orderConfirmationEmail,
    orderRefundedEmail,
} from './emails';
import { listEmailVariables } from './template/email-content';
import { defineEmailTemplate } from './template/email-template';

class TestEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext, // eslint-disable-line @typescript-eslint/no-shadow
        public orderId: number,
    ) {
        super();
    }
}

const ctx = RequestContext.deserialize({
    _store: { code: 'default' },
    _languageCode: LanguageCode.en,
} as any);

const order = {
    id: 1,
    code: 'T_1',
    currencyCode: 'USD',
    orderPlacedAt: '2026-11-01T10:00:00.000Z',
    subTotalWithTax: 12000,
    totalWithTax: 13000,
    customer: { firstName: 'Ada', lastName: 'Lovelace', emailAddress: 'ada@test.com' },
    lines: [
        { id: 11, quantity: 2, discountedLinePriceWithTax: 12000, productVariant: { name: 'Laptop' } },
        { id: 12, quantity: 1, discountedLinePriceWithTax: 0, productVariant: { name: 'Sleeve' } },
    ],
    discounts: [],
};

const testEmail = defineEmail({
    type: 'test',
    event: TestEvent,
    extensionPoints: orderEmailExtensionPoints,
    data: ({ event }) => ({ order: { ...order, id: event.orderId } }),
    recipient: () => 'a@test.com',
    template: defineEmailTemplate<any>({ subject: 'Hi', body: () => null }),
});

interface PurchaseOrderData {
    purchaseOrderNumber: string;
    lineComments?: Record<string, string>;
}

const purchaseOrder = defineEmailExtension({
    name: 'purchase-order',
    emails: [testEmail, orderConfirmationEmail],
    data: ({ data }): PurchaseOrderData | undefined =>
        data.order.id === 1
            ? { purchaseOrderNumber: 'PO-4711', lineComments: { '11': 'Gift wrap' } }
            : undefined,
    sample: (): PurchaseOrderData => ({ purchaseOrderNumber: 'PO-SAMPLE' }),
    rows: {
        details: { purchaseOrderNumber: { label: 'PO number', value: d => d.purchaseOrderNumber } },
        lineDetails: {
            lineComment: { label: 'Comment', value: (d, line) => d.lineComments?.[String(line.id)] },
        },
    },
});

const options = { injector: {} as any, globals: {}, defaultFrom: 'x@test.com' };

async function prepared(email: typeof testEmail, event: TestEvent, extra: Record<string, any> = {}) {
    const result = await prepareEmail(email, event, { ...options, ...extra });
    if (result.status !== 'ready') {
        throw new Error(JSON.stringify(result));
    }
    return new Job({ queueName: 'send-email', data: result.job }).data;
}

describe('the filter of an email definition', () => {
    it('may be async and gets the injector', async () => {
        const injector = { marker: true } as any;
        const seen: any[] = [];
        const email = defineEmail({
            ...testEmail,
            filter: (event, input) => {
                seen.push(input.injector);
                return Promise.resolve(event.orderId === 1);
            },
        });
        expect(await prepareEmail(email, new TestEvent(ctx, 2), { ...options, injector })).toEqual({
            status: 'filtered',
        });
        expect((await prepareEmail(email, new TestEvent(ctx, 1), { ...options, injector })).status).toBe(
            'ready',
        );
        expect(seen).toEqual([injector, injector]);
    });

    it('still accepts a synchronous filter of the event only', async () => {
        const email = defineEmail({ ...testEmail, filter: event => event.orderId === 1 });
        expect((await prepareEmail(email, new TestEvent(ctx, 3), options)).status).toBe('filtered');
    });
});

describe('email extensions', () => {
    it('store their data with the email under their name', async () => {
        const job = await prepared(testEmail, new TestEvent(ctx, 1), { extensions: [purchaseOrder] });
        expect(job.templateVars.emailExtensions).toEqual({
            'purchase-order': { purchaseOrderNumber: 'PO-4711', lineComments: { '11': 'Gift wrap' } },
        });
        expect(emailExtensionData(job.templateVars, purchaseOrder)?.purchaseOrderNumber).toBe('PO-4711');
    });

    it('add nothing when there is no extension data, so emails stay unchanged', async () => {
        const without = await prepared(testEmail, new TestEvent(ctx, 1));
        const noData = await prepared(testEmail, new TestEvent(ctx, 2), { extensions: [purchaseOrder] });
        expect(without.templateVars).not.toHaveProperty('emailExtensions');
        expect(noData.templateVars).not.toHaveProperty('emailExtensions');
    });

    it('use the sample data only in previews', async () => {
        const preview = await prepared(testEmail, new TestEvent(ctx, 2), {
            extensions: [purchaseOrder],
            preview: true,
        });
        expect(emailExtensionData(preview.templateVars, purchaseOrder)).toEqual({
            purchaseOrderNumber: 'PO-SAMPLE',
        });
    });

    it('only apply to the emails they name', async () => {
        const job = await prepared({ ...testEmail, type: 'other' }, new TestEvent(ctx, 1), {
            extensions: [purchaseOrder],
        });
        expect(job.templateVars).not.toHaveProperty('emailExtensions');
    });

    it('can stop an email with their filter', async () => {
        const seen: string[] = [];
        const noPickups = defineEmailExtension({
            name: 'no-pickups',
            filter: ({ event, definition }) => {
                seen.push(definition.type);
                return Promise.resolve((event as TestEvent).orderId !== 5);
            },
        });
        const result = await prepareEmail(testEmail, new TestEvent(ctx, 5), {
            ...options,
            extensions: [noPickups],
        });
        expect(result).toEqual({ status: 'filtered' });
        expect(seen).toEqual(['test']);
    });

    it('report the extension stage and name when they throw', async () => {
        const failing = defineEmailExtension({
            name: 'broken',
            data: (): object => {
                throw new Error('boom');
            },
        });
        const result = await prepareEmail(testEmail, new TestEvent(ctx, 1), {
            ...options,
            extensions: [failing],
        });
        expect(result).toMatchObject({ status: 'failed', stage: 'extensions' });
        expect(String((result as any).error.message)).toContain('"broken"');
    });

    it('may not reuse a name, or a slot or variable name of the email', () => {
        expect(() => validateEmailExtensions([purchaseOrder, purchaseOrder], [])).toThrow(
            'Two email extensions',
        );
        const clash = defineEmailExtension({
            name: 'clash',
            emails: ['order-confirmation'],
            data: () => ({}),
            variables: { orderCode: { label: 'Order', value: () => 'x' } },
        });
        expect(() => validateEmailExtensions([clash], defaultEmails)).toThrow(
            'adds the variable "orderCode" to the "order-confirmation" email',
        );
        const rowClash = defineEmailExtension({
            name: 'row-clash',
            emails: [orderConfirmationEmail],
            data: () => ({}),
            rows: { details: { orderCode: { label: 'Order', value: () => 'x' } } },
        });
        expect(() => validateEmailExtensions([rowClash], defaultEmails)).toThrow(
            'adds the variable "orderCode" to the "order-confirmation" email',
        );
        expect(() => validateEmailExtensions([purchaseOrder], [...defaultEmails, testEmail])).not.toThrow();
    });

    it('may not override a built-in variable', () => {
        const shopName = defineEmailExtension({
            name: 'shop-name',
            variables: { shopName: { label: 'Shop', value: () => 'x' } },
        });
        expect(() => validateEmailExtensions([shopName], defaultEmails)).toThrow(
            'but the built-in variables already has one',
        );
    });

    it('may not use one row key in two extension points', () => {
        const both = defineEmailExtension({
            name: 'both',
            emails: [orderConfirmationEmail],
            rows: {
                details: { comment: { label: 'Comment', value: () => 'x' } },
                lineDetails: { comment: { label: 'Line comment', value: () => 'y' } },
            },
        });
        expect(() => validateEmailExtensions([both], defaultEmails)).toThrow(
            'adds the content slot "commentLabel" to the "order-confirmation" email, but the extension "both" already has one',
        );
    });

    it('may only fill extension points that every targeted email declares', () => {
        // A type cast, `any` or a project's own definition can get past the types.
        const lines = defineEmailExtension({
            name: 'lines',
            emails: [orderConfirmationEmail],
            rows: { lineDetails: { lineNote: { label: 'Note', value: () => 'x' } } },
        });
        expect(() => validateEmailExtensions([lines], defaultEmails)).not.toThrow();
        const projectOrderConfirmation = defineEmail({
            ...orderConfirmationEmail,
            extensionPoints: { details: emailDetails },
        });
        expect(() => validateEmailExtensions([lines], [projectOrderConfirmation])).toThrow(
            'The email extension "lines" adds rows to the extension point "lineDetails", which the ' +
                '"order-confirmation" email does not declare. It declares: details.',
        );
        const refunded = { ...lines, name: 'refunded', emails: [orderRefundedEmail] } as any;
        expect(() => validateEmailExtensions([refunded], defaultEmails)).toThrow(
            'which the "order-refunded" email does not declare',
        );
        const register = { ...lines, name: 'register', emails: [emailVerificationEmail] } as any;
        expect(() => validateEmailExtensions([register], defaultEmails)).toThrow(
            'which the "email-verification" email does not declare. It declares: none.',
        );
    });

    it('must name their emails to have rows', () => {
        const everyEmail = { name: 'every-email', rows: { details: {} } } as any;
        expect(() => validateEmailExtensions([everyEmail], defaultEmails)).toThrow(
            'The email extension "every-email" has rows, so it must name its emails',
        );
    });

    it('may only name configured emails', () => {
        const typo = defineEmailExtension({ name: 'typo', emails: ['order-confirmaton'] });
        expect(() => validateEmailExtensions([typo], defaultEmails)).toThrow(
            'names emails that are not configured: order-confirmaton',
        );
    });

    it('may skip the emails they name that are not configured, when they say so', () => {
        const orderEmails = defineEmailExtension({
            name: 'order-emails',
            emails: [orderConfirmationEmail, orderCancelledEmail],
            skipUnconfiguredEmails: true,
            rows: { details: { orderNote: { label: 'Note', value: () => 'x' } } },
        });
        expect(() => validateEmailExtensions([orderEmails], [orderConfirmationEmail])).not.toThrow();
        expect(() => validateEmailExtensions([orderEmails], [emailVerificationEmail])).not.toThrow();
        // The configured emails must still declare the points that the rows fill.
        const projectOrderConfirmation = defineEmail({ ...orderConfirmationEmail, extensionPoints: {} });
        expect(() => validateEmailExtensions([orderEmails], [projectOrderConfirmation])).toThrow(
            'which the "order-confirmation" email does not declare',
        );
        const strict = { ...orderEmails, skipUnconfiguredEmails: false } as typeof orderEmails;
        expect(() => validateEmailExtensions([strict], [orderConfirmationEmail])).toThrow(
            'names emails that are not configured: order-cancelled',
        );
    });

    it('name the extension when its filter throws', async () => {
        const failing = defineEmailExtension({
            name: 'broken-filter',
            filter: () => {
                throw new Error('boom');
            },
        });
        const result = await prepareEmail(testEmail, new TestEvent(ctx, 1), {
            ...options,
            extensions: [failing],
        });
        expect(result).toMatchObject({ status: 'failed', stage: 'filter' });
        expect(String((result as any).error.message)).toContain('"broken-filter"');
    });
});

function moduleRef() {
    return { get: () => ({ entityOptions: { moneyStrategy: {} } }) } as any;
}

function renderService(emails = defaultEmails, extensions: any[] = []) {
    return new EmailRenderService(
        { emails, extensions, templateLoaders: [], defaultFrom: '' } as any,
        moduleRef(),
    );
}

async function renderOrderConfirmation(service: EmailRenderService, emailExtensions?: Record<string, any>) {
    return service.render(RequestContext.empty(), {
        type: 'order-confirmation',
        from: 'x',
        templateVars: new Job({
            queueName: 'send-email',
            data: { order, shippingLines: [], ...(emailExtensions ? { emailExtensions } : {}) },
        }).data,
        languageCode: LanguageCode.en,
        storeCode: 'default',
    });
}

describe('rendering the rows of email extensions', () => {
    const data = {
        'purchase-order': { purchaseOrderNumber: 'PO-4711', lineComments: { '11': 'Gift wrap' } },
    };

    it('shows the rows of both points in the default order emails', async () => {
        const result = await renderOrderConfirmation(renderService(defaultEmails, [purchaseOrder]), data);
        expect(result.text).toContain('PO number');
        expect(result.text).toContain('PO-4711');
        expect(result.text).toContain('Comment: Gift wrap');
        expect(result.text.match(/Comment:/g)).toHaveLength(1);
        expect(result.warnings).toEqual([]);
    });

    it('reports an extension point with rows that the template does not render', async () => {
        const projectEmail = defineEmail({
            ...orderConfirmationEmail,
            template: defineEmailTemplate<any>({
                subject: 'Order',
                body: () => <EmailExtensionRows extensionPoint={emailDetails} />,
            }),
        });
        const result = await renderOrderConfirmation(
            renderService([projectEmail], [purchaseOrder]),
            // Reported without data too: the template never asks for the rows of the point.
            undefined,
        );
        expect(result.warnings).toEqual([
            expect.stringContaining(
                'The template of the "order-confirmation" email does not render the extension point "lineDetails" ' +
                    '(Order line), so the rows of the email extensions "purchase-order" are missing.',
            ),
        ]);
        const plain = await renderOrderConfirmation(renderService([projectEmail]));
        expect(plain.warnings).toEqual([]);
    });

    it('names the extension when a value() throws while rendering', async () => {
        const failing = defineEmailExtension({
            name: 'broken-value',
            emails: [orderConfirmationEmail],
            rows: {
                details: {
                    broken: {
                        label: 'Broken',
                        value: () => {
                            throw new Error('boom');
                        },
                    },
                },
            },
        });
        await expect(
            renderOrderConfirmation(renderService(defaultEmails, [failing]), { 'broken-value': {} }),
        ).rejects.toThrow('The email extension "broken-value" threw: boom');
    });

    it('renders the same HTML as before without extension data', async () => {
        const plain = await renderOrderConfirmation(renderService());
        const withExtension = await renderOrderConfirmation(renderService(defaultEmails, [purchaseOrder]));
        expect(withExtension.html).toBe(plain.html);
    });

    it('makes the labels editable content and the details variables of the email', async () => {
        const service = renderService(defaultEmails, [purchaseOrder]);
        const { template } = await service.resolveTemplate(RequestContext.empty(), {
            type: 'order-confirmation',
            languageCode: LanguageCode.en,
        });
        expect(template.content?.purchaseOrderNumberLabel).toEqual({
            label: 'Details: PO number',
            default: 'PO number',
        });
        expect(template.content?.lineCommentLabel).toEqual({
            label: 'Order line: Comment',
            default: 'Comment',
        });
        // A row of a per-item point is not a variable: it has a value for each item.
        expect(listEmailVariables(template).map(v => v.name)).not.toContain('lineComment');
        expect(listEmailVariables(template).map(v => v.name)).toContain('purchaseOrderNumber');
        const { template: other } = await service.resolveTemplate(RequestContext.empty(), {
            type: 'order-cancelled',
            languageCode: LanguageCode.en,
        });
        expect(other.content).not.toHaveProperty('purchaseOrderNumberLabel');
    });

    it('adds variables, but no label fields, to an email without extension points', async () => {
        const loyalty = defineEmailExtension({
            name: 'loyalty',
            emails: ['email-verification'],
            data: () => ({ points: 120 }),
            variables: { loyaltyPoints: { label: 'Loyalty points', value: d => d.points } },
        });
        const service = renderService(defaultEmails, [loyalty]);
        const { template } = await service.resolveTemplate(RequestContext.empty(), {
            type: 'email-verification',
            languageCode: LanguageCode.en,
        });
        expect(listEmailVariables(template).map(v => v.name)).toContain('loyaltyPoints');
        expect(Object.keys(template.content ?? {}).filter(name => name.startsWith('loyalty'))).toEqual([]);
    });

    it('uses the stored text of a label and fills in the variable', async () => {
        const service = new EmailRenderService(
            {
                emails: defaultEmails,
                extensions: [purchaseOrder],
                templateLoaders: [],
                defaultFrom: '',
            } as any,
            moduleRef(),
            {
                getOverrides: () =>
                    Promise.resolve({
                        allStores: {
                            purchaseOrderNumberLabel: 'Bestellnummer',
                            intro: 'Your order {{ purchaseOrderNumber }} is confirmed.',
                        },
                    }),
            } as any,
        );
        const result = await renderOrderConfirmation(service, data);
        expect(result.text).toContain('Bestellnummer');
        expect(result.text).toContain('Your order PO-4711 is confirmed.');
    });
});

describe('an email that is not about an order', () => {
    interface QuoteLine {
        id: string;
        sku: string;
    }
    const quoteLineDetails = defineEmailExtensionPoint<QuoteLine>({ label: 'Quote line', perItem: true });

    function QuoteLineCell({ line }: Readonly<{ line: QuoteLine }>) {
        const rows = useEmailExtensionRows(quoteLineDetails, line);
        return (
            <EmailText>
                {line.sku}
                {rows.map(row => ` [${row.key}=${row.value}]`).join('')}
            </EmailText>
        );
    }

    const quoteEmail = defineEmail({
        type: 'quote-sent',
        event: TestEvent,
        extensionPoints: { details: emailDetails, quoteLineDetails },
        data: () => ({ quote: { code: 'Q-1', lines: [{ id: 'a', sku: 'SKU-A' }] } }),
        recipient: () => 'a@test.com',
        template: defineEmailTemplate<any>({
            subject: 'Your quote',
            body: props => (
                <>
                    {props.quote.lines.map((line: QuoteLine) => (
                        <QuoteLineCell key={line.id} line={line} />
                    ))}
                    <EmailExtensionRows extensionPoint={emailDetails} />
                </>
            ),
        }),
    });

    const quoteExtension = defineEmailExtension({
        name: 'quote-extras',
        emails: [quoteEmail, orderConfirmationEmail],
        data: ({ data }) => ('quote' in data ? { reference: `REF-${data.quote.code}` } : undefined),
        rows: { details: { quoteReference: { label: 'Reference', value: d => d.reference } } },
    });
    const quoteLineExtension = defineEmailExtension({
        name: 'quote-lines',
        emails: [quoteEmail],
        data: () => ({ discounted: { a: '10%' } as Record<string, string> }),
        rows: {
            quoteLineDetails: { discount: { label: 'Discount', value: (d, line) => d.discounted[line.id] } },
        },
    });

    it('gets the rows of a shared point and of its own point', async () => {
        const extensions = [quoteExtension, quoteLineExtension];
        expect(() => validateEmailExtensions(extensions, [quoteEmail, orderConfirmationEmail])).not.toThrow();
        const job = await prepared(quoteEmail as any, new TestEvent(ctx, 1), { extensions });
        const service = renderService([quoteEmail, orderConfirmationEmail], extensions);
        const result = await service.render(RequestContext.empty(), {
            type: 'quote-sent',
            from: 'x',
            templateVars: job.templateVars,
            languageCode: LanguageCode.en,
        });
        expect(result.text).toContain('SKU-A [discount=10%]');
        expect(result.text).toContain('Reference');
        expect(result.text).toContain('REF-Q-1');
        expect(result.warnings).toEqual([]);
        const { template } = await service.resolveTemplate(RequestContext.empty(), {
            type: 'quote-sent',
            languageCode: LanguageCode.en,
        });
        expect(template.content?.discountLabel).toEqual({
            label: 'Quote line: Discount',
            default: 'Discount',
        });
    });
});

describe("the rows of one item of a plugin's per-item point", () => {
    interface ReturnLine {
        id: string;
        name: string;
    }
    const returnLineDetails = defineEmailExtensionPoint<ReturnLine>({ label: 'Return line', perItem: true });

    const returnEmail = defineEmail({
        type: 'return-requested',
        event: TestEvent,
        extensionPoints: { returnLineDetails },
        data: () => ({ lines: [{ id: 'a', name: 'Laptop' }] as ReturnLine[] }),
        recipient: () => 'a@test.com',
        template: defineEmailTemplate<any>({
            subject: 'Your return',
            body: props =>
                props.lines.map((line: ReturnLine) => (
                    <EmailText key={line.id}>
                        {line.name}
                        <EmailExtensionItemRows extensionPoint={returnLineDetails} item={line} />
                    </EmailText>
                )),
        }),
    });
    const returnReasons = defineEmailExtension({
        name: 'return-reasons',
        emails: [returnEmail],
        data: () => ({ reasons: { a: 'Damaged' } as Record<string, string> }),
        rows: {
            returnLineDetails: { returnReason: { label: 'Reason', value: (d, line) => d.reasons[line.id] } },
        },
    });

    async function renderReturn(overrides?: Record<string, string>) {
        const extensions = [returnReasons];
        const job = await prepared(returnEmail as any, new TestEvent(ctx, 1), { extensions });
        const service = new EmailRenderService(
            { emails: [returnEmail], extensions, templateLoaders: [], defaultFrom: '' } as any,
            moduleRef(),
            overrides
                ? ({ getOverrides: () => Promise.resolve({ allStores: overrides }) } as any)
                : undefined,
        );
        return service.render(RequestContext.empty(), {
            type: 'return-requested',
            from: 'x',
            templateVars: job.templateVars,
            languageCode: LanguageCode.en,
            storeCode: 'default',
        });
    }

    it('are shown with their label, without the template naming the label slot', async () => {
        const result = await renderReturn();
        expect(result.text).toContain('Reason: Damaged');
        expect(result.warnings).toEqual([]);
    });

    it('use the label that admins edited', async () => {
        const result = await renderReturn({ [rowLabelSlot('returnReason')]: 'Grund' });
        expect(result.text).toContain('Grund: Damaged');
    });
});

describe('a per-item point with no items', () => {
    interface QuoteLine {
        id: string;
    }
    const quoteLineDetails = defineEmailExtensionPoint<QuoteLine>({ label: 'Quote line', perItem: true });

    function QuoteLines({
        lines,
        declareRendered,
    }: Readonly<{ lines: QuoteLine[]; declareRendered: boolean }>) {
        // A hook can not be called conditionally, so a component per case.
        return declareRendered ? <DeclaredLines lines={lines} /> : <Lines lines={lines} />;
    }
    function Lines({ lines }: Readonly<{ lines: QuoteLine[] }>) {
        return lines.map(line => <LineRows key={line.id} line={line} />);
    }
    function DeclaredLines({ lines }: Readonly<{ lines: QuoteLine[] }>) {
        useEmailExtensionPointRendered(quoteLineDetails);
        return <Lines lines={lines} />;
    }
    function LineRows({ line }: Readonly<{ line: QuoteLine }>) {
        const rows = useEmailExtensionRows(quoteLineDetails, line);
        return <EmailText>{rows.map(row => row.value).join(',')}</EmailText>;
    }

    const emailOf = (type: string, declareRendered: boolean) =>
        defineEmail({
            type,
            event: TestEvent,
            extensionPoints: { quoteLineDetails },
            data: () => ({ lines: [] as QuoteLine[] }),
            recipient: () => 'a@test.com',
            template: defineEmailTemplate<any>({
                subject: 'Your quote',
                body: props => <QuoteLines lines={props.lines} declareRendered={declareRendered} />,
            }),
        });
    const declaring = emailOf('quote-declared', true);
    const silent = emailOf('quote-silent', false);
    const extension = defineEmailExtension({
        name: 'quote-lines',
        emails: [declaring, silent],
        data: () => ({ discounted: {} as Record<string, string> }),
        rows: {
            quoteLineDetails: { discount: { label: 'Discount', value: (d, line) => d.discounted[line.id] } },
        },
    });

    async function renderQuote(email: typeof declaring) {
        const extensions = [extension];
        const job = await prepared(email as any, new TestEvent(ctx, 1), { extensions });
        return renderService([declaring, silent], extensions).render(RequestContext.empty(), {
            type: email.type,
            from: 'x',
            templateVars: job.templateVars,
            languageCode: LanguageCode.en,
        });
    }

    it('is not reported when the template declares that it renders the point', async () => {
        expect((await renderQuote(declaring)).warnings).toEqual([]);
    });

    it('is reported when the template does not declare it', async () => {
        const { warnings } = await renderQuote(silent);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('Quote line');
    });
});

describe('templates shipped by a plugin', () => {
    it('are reported with the package as their origin', async () => {
        const PluginTemplate = defineEmailTemplate<any>({ subject: 'Plugin', body: () => <p>plugin</p> });
        const [pluginEmail] = definePluginEmails('@acme/quotes', [
            defineEmail({ ...orderCancelledEmail, type: 'quote-sent', template: PluginTemplate }),
        ]);
        const service = renderService([pluginEmail, orderConfirmationEmail]);
        const result = await service.render(RequestContext.empty(), {
            type: 'quote-sent',
            from: 'x',
            templateVars: {},
            languageCode: LanguageCode.en,
        });
        expect(result.templateOrigin).toBe('plugin:@acme/quotes');
        // Marking a plugin's emails does not change the templates of @vendure/email.
        definePluginEmails('@acme/quotes', [orderConfirmationEmail]);
        const own = await renderOrderConfirmation(service);
        expect(own.templateOrigin).toBe('package-default');
    });

    it('can be ejected from a package that declares its email templates', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-email-eject-plugin-'));
        const pkgDir = path.join(dir, 'node_modules/@acme/quotes');
        fs.mkdirSync(path.join(pkgDir, 'src/emails/quote-sent'), { recursive: true });
        fs.writeFileSync(
            path.join(dir, 'package.json'),
            JSON.stringify({ dependencies: { '@acme/quotes': '1.0.0', 'left-pad': '1.0.0' } }),
        );
        fs.writeFileSync(
            path.join(pkgDir, 'package.json'),
            JSON.stringify({
                name: '@acme/quotes',
                vendure: { emails: { source: 'src/emails', import: '@acme/quotes/emails' } },
            }),
        );
        fs.writeFileSync(
            path.join(pkgDir, 'src/emails/quote-sent/template.tsx'),
            [
                "import { defineEmailTemplate, EmailLayout } from '@vendure/email';",
                '',
                "import { QuoteEmailProps } from '../quote-email-helpers';",
                '',
                'export const QuoteSentTemplate = defineEmailTemplate<QuoteEmailProps>({',
                "    subject: 'Your quote',",
                '    body: () => null,',
                '});',
                '',
            ].join('\n'),
        );
        fs.writeFileSync(
            path.join(pkgDir, 'src/emails/quote-sent/definition.ts'),
            'export const quoteSentEmail = defineEmail({});\n',
        );
        const result = await ejectTemplate('quote-sent', 'src/email', false, dir);
        expect(result).toMatchObject({ source: '@acme/quotes', definitionExport: 'quoteSentEmail' });
        const template = fs.readFileSync(path.join(dir, 'src/email/quote-sent/template.tsx'), 'utf-8');
        expect(template).toContain("import { QuoteEmailProps } from '@acme/quotes/emails';");
        expect(template).toContain("import { defineEmailTemplate, EmailLayout } from '@vendure/email';");
        expect(template).not.toContain("'../");
        const definition = fs.readFileSync(path.join(dir, 'src/email/quote-sent/definition.ts'), 'utf-8');
        expect(definition).toContain("import { defineEmail } from '@vendure/email';");
        expect(definition).toContain(
            "import { quoteSentEmail as packageDefault } from '@acme/quotes/emails';",
        );
        await expect(ejectTemplate('nope', 'src/email', false, dir)).rejects.toThrow(
            '@acme/quotes: quote-sent',
        );
    });
});

describe('ejecting a plugin email that is built with a helper function', () => {
    /** A project with an installed plugin package that ships the email sources in `src/emails`. */
    function projectWithPlugin(files: Record<string, string>, packageJson: Record<string, unknown> = {}) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-email-eject-helper-'));
        const pkgDir = path.join(dir, 'node_modules/@acme/budgets');
        fs.writeFileSync(
            path.join(dir, 'package.json'),
            JSON.stringify({ dependencies: { '@acme/budgets': '1' } }),
        );
        for (const [file, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(pkgDir, file)), { recursive: true });
            fs.writeFileSync(path.join(pkgDir, file), content);
        }
        fs.writeFileSync(
            path.join(pkgDir, 'package.json'),
            JSON.stringify({
                name: '@acme/budgets',
                vendure: { emails: { source: 'src/emails', import: '@acme/budgets/emails' } },
                ...packageJson,
            }),
        );
        return dir;
    }

    const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, 'src/email', file), 'utf-8');

    it('finds the exports in the source when the package module is not built', async () => {
        // The template and the definition are built with helpers of the package, as in
        // `export const X = defineBudgetAlertTemplate({ ... })`.
        const dir = projectWithPlugin({
            'src/emails/budget-exceeded/template.tsx': [
                "import { defineBudgetAlertTemplate } from '../budget-alert-template';",
                '',
                'export const BudgetExceededTemplate = defineBudgetAlertTemplate({',
                "    subject: 'Budget exceeded',",
                '});',
                '',
            ].join('\n'),
            'src/emails/budget-exceeded/definition.ts': [
                "import { defineBudgetEmail } from '../budget-email-helpers';",
                "import { BudgetExceededTemplate } from './template';",
                '',
                "export const budgetExceededEmail = defineBudgetEmail('budget-exceeded', BudgetExceededTemplate);",
                '',
            ].join('\n'),
        });
        const result = await ejectTemplate('budget-exceeded', 'src/email', false, dir);
        expect(result).toMatchObject({ source: '@acme/budgets', definitionExport: 'budgetExceededEmail' });
        expect(read(dir, 'budget-exceeded/template.tsx')).toContain(
            "import { defineBudgetAlertTemplate } from '@acme/budgets/emails';",
        );
        const definition = read(dir, 'budget-exceeded/definition.ts');
        expect(definition).toContain(
            "import { budgetExceededEmail as packageDefault } from '@acme/budgets/emails';",
        );
        expect(definition).toContain("import { BudgetExceededTemplate } from './template';");
        expect(definition).toContain('    template: BudgetExceededTemplate,');
    });

    it('reads the exports from the package module, which the source alone does not settle', async () => {
        // Two exports in each file, and the type is not written in the definition file, so only
        // the module that the package exports its emails from tells which export is which.
        const dir = projectWithPlugin(
            {
                'src/emails/recurring-order-placed/template.tsx': [
                    "import { runEmailTemplate } from '../run-template';",
                    '',
                    "export const placedTemplateText = { subject: 'Your recurring order was placed' };",
                    'export const RecurringOrderPlacedTemplate = runEmailTemplate(placedTemplateText);',
                    '',
                ].join('\n'),
                'src/emails/recurring-order-placed/definition.ts': [
                    "import { RUN_EMAIL_TYPES, runEmail } from '../run-email';",
                    "import { RecurringOrderPlacedTemplate as Template } from './template';",
                    '',
                    'export const recurringOrderPlacedEmail = runEmail(RUN_EMAIL_TYPES.placed, Template);',
                    'export const recurringOrderPlacedLabel = RUN_EMAIL_TYPES.placed;',
                    '',
                ].join('\n'),
                'dist/emails.mjs': [
                    "const template = { subject: 'Your recurring order was placed' };",
                    "export const placedTemplateText = { subject: 'Your recurring order was placed' };",
                    'export const RecurringOrderPlacedTemplate = template;',
                    "export const recurringOrderPlacedEmail = { type: 'recurring-order-placed', template };",
                    "export const recurringOrderPlacedLabel = 'recurring-order-placed';",
                    '',
                ].join('\n'),
            },
            // Node.js reads the conditions in their order, so `default` applies before `import`.
            {
                exports: {
                    './*': { types: './dist/*.d.ts', default: './dist/*.mjs', import: './dist/missing.mjs' },
                },
            },
        );
        const result = await ejectTemplate('recurring-order-placed', 'src/email', false, dir);
        expect(result.definitionExport).toBe('recurringOrderPlacedEmail');
        const definition = read(dir, 'recurring-order-placed/definition.ts');
        expect(definition).toContain("import { RecurringOrderPlacedTemplate } from './template';");
        expect(definition).toContain('export const recurringOrderPlacedEmail = defineEmail({');
    });

    it('names the files and the reason when it can not find the exports', async () => {
        const dir = projectWithPlugin({
            'src/emails/budget-threshold/template.tsx':
                'export const a = make();\nexport const b = make();\n',
            // A class counts as an export too, so the definition is not "the only export".
            'src/emails/budget-threshold/definition.ts':
                'export const budgetThresholdEmail = build(TYPE);\nexport class BudgetEmailBuilder {}\n',
        });
        const error = await ejectTemplate('budget-threshold', 'src/email', false, dir).catch(e => e);
        expect(error.message).toContain(
            'Could not find the exports of the "budget-threshold" email of @acme/budgets',
        );
        expect(error.message).toContain('@acme/budgets/emails could not be loaded');
        expect(error.message).toContain(path.join('budget-threshold', 'definition.ts'));
        expect(error.message).toContain(path.join('budget-threshold', 'template.tsx'));
    });
});

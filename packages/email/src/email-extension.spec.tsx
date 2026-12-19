import { LanguageCode } from '@vendure/common/lib/generated-types';
import { Job, RequestContext, VendureEvent } from '@vendure/core';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';

import { ejectTemplate } from './cli/eject';
import { defineEmail, definePluginEmails, prepareEmail } from './define-email';
import { defineEmailExtension, emailExtensionData, validateEmailExtensions } from './email-extension';
import { EmailRenderService } from './email-render.service';
import { defaultEmails, orderCancelledEmail, orderConfirmationEmail } from './emails';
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
    data: ({ event }) => ({ order: { ...order, id: event.orderId } }),
    recipient: () => 'a@test.com',
    template: defineEmailTemplate<any>({ subject: 'Hi', body: () => null }),
});

const purchaseOrder = defineEmailExtension<{
    purchaseOrderNumber: string;
    lineComments?: Record<string, string>;
}>({
    name: 'purchase-order',
    emails: ['test', 'order-confirmation'],
    data: ({ data }) =>
        data.order.id === 1
            ? { purchaseOrderNumber: 'PO-4711', lineComments: { '11': 'Gift wrap' } }
            : undefined,
    sample: () => ({ purchaseOrderNumber: 'PO-SAMPLE' }),
    details: { purchaseOrderNumber: { label: 'PO number', value: d => d.purchaseOrderNumber } },
    lineDetails: { lineComment: { label: 'Comment', value: (d, line) => d.lineComments?.[String(line.id)] } },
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
            data: () => {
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
            details: { orderCode: { label: 'Order', value: () => 'x' } },
        });
        expect(() => validateEmailExtensions([clash], defaultEmails)).toThrow(
            'adds the variable "orderCode" to the "order-confirmation" email',
        );
        expect(() => validateEmailExtensions([purchaseOrder], [...defaultEmails, testEmail])).not.toThrow();
    });

    it('may not override a built-in variable', () => {
        const shopName = defineEmailExtension({
            name: 'shop-name',
            details: { shopName: { label: 'Shop', value: () => 'x' } },
        });
        expect(() => validateEmailExtensions([shopName], defaultEmails)).toThrow(
            'but the built-in variables already has one',
        );
    });

    it('may not use one key in both details and lineDetails', () => {
        const both = defineEmailExtension({
            name: 'both',
            details: { comment: { label: 'Comment', value: () => 'x' } },
            lineDetails: { comment: { label: 'Line comment', value: () => 'y' } },
        });
        expect(() => validateEmailExtensions([both], defaultEmails)).toThrow(
            'uses the keys comment in both `details` and `lineDetails`',
        );
    });

    it('may only name configured emails', () => {
        const typo = defineEmailExtension({ name: 'typo', emails: ['order-confirmaton'] });
        expect(() => validateEmailExtensions([typo], defaultEmails)).toThrow(
            'names emails that are not configured: order-confirmaton',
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

    it('shows the details and the line details in the default order emails', async () => {
        const result = await renderOrderConfirmation(renderService(defaultEmails, [purchaseOrder]), data);
        expect(result.text).toContain('PO number');
        expect(result.text).toContain('PO-4711');
        expect(result.text).toContain('Comment: Gift wrap');
        expect(result.text.match(/Comment:/g)).toHaveLength(1);
    });

    it('names the extension when a value() throws while rendering', async () => {
        const failing = defineEmailExtension({
            name: 'broken-value',
            emails: ['order-confirmation'],
            details: {
                broken: {
                    label: 'Broken',
                    value: () => {
                        throw new Error('boom');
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
            label: 'Label: PO number',
            default: 'PO number',
        });
        expect(template.content?.lineCommentLabel?.default).toBe('Comment');
        expect(listEmailVariables(template).map(v => v.name)).toContain('purchaseOrderNumber');
        const { template: other } = await service.resolveTemplate(RequestContext.empty(), {
            type: 'order-cancelled',
            languageCode: LanguageCode.en,
        });
        expect(other.content).not.toHaveProperty('purchaseOrderNumberLabel');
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

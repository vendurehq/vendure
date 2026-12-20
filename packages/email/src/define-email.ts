import { LanguageCode } from '@vendure/common/lib/generated-types';
import { Type } from '@vendure/common/lib/shared-types';
import { Injector, Order, RequestContext } from '@vendure/core';

import { serializeAttachments } from './attachment-utils';
import {
    EMAIL_EXTENSIONS_KEY,
    EmailExtension,
    EmailExtensionPoints,
    loadEmailExtensionData,
    NoEmailExtensionPoints,
    runEmailExtensionFilters,
} from './email-extension';
import { EmailTemplate, markPluginTemplate } from './template/email-template';
import { EmailAttachment, EmailJobData, EmailMetadata, EventWithContext, GlobalTemplateVars } from './types';

/**
 * @description
 * The input of the functions of an {@link EmailDefinition} that run after `data()`.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmail
 * @since 4.0.0
 */
export interface EmailFnInput<Event, Data> {
    event: Event;
    data: Data;
    ctx: RequestContext;
    injector: Injector;
}

/**
 * @description
 * The recipient fields of an email. `recipient` may return a plain address instead.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmail
 * @since 4.0.0
 */
export interface EmailAddresses {
    to: string;
    cc?: string;
    bcc?: string;
    replyTo?: string;
}

/**
 * @description
 * One thing an email can be about for a given order: the order itself, one fulfillment, one payment
 * or one refund. The dashboard lists these on the order detail page.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmail
 * @since 4.0.0
 */
export interface OrderEmailTarget {
    /** Identifies the target within the order, e.g. the fulfillment ID. */
    id: string;
    /** Shown in the dashboard, e.g. "Fulfillment #3 (DHL 1Z999)". */
    label: string;
    /** Whether the email can be sent for this target, given its current state. */
    eligible: boolean;
    /** Why the email cannot be sent, when `eligible` is false. */
    reason?: string;
}

/**
 * @description
 * Lets an email be sent by hand from the order detail page. `targets()` lists what the email can be
 * about and whether the current state allows it. `createEvent()` builds the event the email would
 * have received, which then goes through the same pipeline as an automatic send.
 *
 * The order passed in has `customer`, `payments`, `payments.refunds` and `fulfillments` loaded.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmail
 * @since 4.0.0
 */
export interface OrderEmailSend<Event> {
    targets: (input: {
        ctx: RequestContext;
        injector: Injector;
        order: Order;
    }) => OrderEmailTarget[] | Promise<OrderEmailTarget[]>;
    createEvent: (input: {
        ctx: RequestContext;
        injector: Injector;
        order: Order;
        targetId: string;
    }) => Event | Promise<Event>;
}

/**
 * @description
 * Builds an event from database data, for previews and the `vendure email` CLI. `args` come from
 * `--arg key=value`. Return `undefined` when there is no suitable data.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmail
 * @since 4.0.0
 */
export type SampleEventFn<Event> = (input: {
    ctx: RequestContext;
    injector: Injector;
    args: Record<string, string>;
}) => Event | undefined | Promise<Event | undefined>;

/**
 * @description
 * An email: which event sends it, who receives it, what data the template gets, and the template.
 * Create one with {@link defineEmail}. A definition is a plain object, so customise a default
 * email by spreading it:
 *
 * ```ts
 * const orderConfirmation = defineEmail({ ...orderConfirmationEmail, template: MyTemplate });
 * ```
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmail
 * @since 4.0.0
 */
export interface EmailDefinition<
    Event extends EventWithContext = EventWithContext,
    Data extends object = any,
    Points extends EmailExtensionPoints = NoEmailExtensionPoints,
> {
    /** Unique name of the email, e.g. `'order-confirmation'`. */
    type: string;
    /** Human-readable name for the dashboard and CLI, e.g. "Order confirmation". */
    label?: string;
    /** The event that sends the email. */
    event: Type<Event>;
    /**
     * Return false to not send the email for this event. May be async, and may use the injector to
     * read data that the event does not carry, e.g. whether an order is collected in a store.
     */
    filter?: (event: Event, input: { injector: Injector }) => boolean | Promise<boolean>;
    /**
     * The RequestContext the email is prepared, rendered and sent in. Defaults to the context of
     * the event, which is the context of whoever caused it: an administrator's UI language, and no
     * Store in a global context. The default order emails use {@link orderEmailContext}, so they
     * are sent in the order's Store and Market, in the Market's default language, as from the
     * order page. `languageCode` is the language chosen for a send from the order page or for a
     * preview.
     */
    context?: (input: {
        event: Event;
        injector: Injector;
        languageCode?: LanguageCode;
    }) => RequestContext | undefined | Promise<RequestContext | undefined>;
    /**
     * The template's data. Runs in the server process, before the email is queued. The template
     * receives the result merged with the global template variables, after JSON serialisation.
     */
    data?: (input: { event: Event; ctx: RequestContext; injector: Injector }) => Data | Promise<Data>;
    recipient: (
        input: EmailFnInput<Event, Data>,
    ) => string | EmailAddresses | Promise<string | EmailAddresses>;
    /** The language of the email. Defaults to the language of the event's RequestContext. */
    languageCode?: (input: EmailFnInput<Event, Data>) => LanguageCode | undefined;
    /** Overrides the plugin's `defaultFrom`. May contain `{{ path }}` placeholders. */
    from?: string;
    attachments?: (input: EmailFnInput<Event, Data>) => EmailAttachment[] | Promise<EmailAttachment[]>;
    metadata?: (input: EmailFnInput<Event, Data>) => EmailMetadata | Promise<EmailMetadata>;
    template: EmailTemplate<Data & GlobalTemplateVars>;
    sample?: SampleEventFn<Event>;
    orderSend?: OrderEmailSend<Event>;
    /**
     * The places in this email where {@link EmailExtension}s can add label and value rows, by key,
     * e.g. `{ details: emailDetails, quoteLineDetails }`. The template (or a component it uses,
     * such as {@link OrderSummary}) must render each of them with {@link useEmailExtensionRows};
     * `vendure email check` and the preview report an extension point with rows that was not rendered (for a
     * per-item extension point that can have no items, also call {@link useEmailExtensionPointRendered}). The
     * default order emails declare {@link orderEmailExtensionPoints}; the other default emails
     * declare none. See {@link defineEmailExtensionPoint}.
     */
    extensionPoints?: Points;
}

/**
 * @description
 * Defines an email. See {@link EmailDefinition}.
 *
 * @example
 * ```ts
 * export const welcomeEmail = defineEmail({
 *     type: 'welcome',
 *     label: 'Welcome',
 *     event: AccountVerifiedEvent,
 *     data: ({ event }) => ({ firstName: event.customer.firstName }),
 *     recipient: ({ event }) => event.customer.emailAddress,
 *     template: WelcomeTemplate,
 * });
 * ```
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmail
 * @since 4.0.0
 */
export function defineEmail<
    Event extends EventWithContext,
    Data extends object = Record<string, never>,
    Points extends EmailExtensionPoints = NoEmailExtensionPoints,
>(definition: EmailDefinition<Event, Data, Points>): EmailDefinition<Event, Data, Points> {
    return definition;
}

/**
 * @description
 * Marks the emails that a plugin package ships, and returns them. Tooling then reports their
 * templates as `plugin:<packageName>`: the Dashboard's Emails page shows the package, `vendure email
 * check` and `render` report it as the template origin, and `vendure email eject` copies the
 * template from the package (see the `vendure.emails` field of its package.json in the guide). A
 * project that spreads one of these definitions with its own template gets `project` again.
 *
 * @example
 * ```ts
 * export const quoteEmails = definePluginEmails('@acme/quotes', [
 *     quoteSentToCustomerEmail,
 *     quoteAcceptedEmail,
 * ]);
 * ```
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmail
 * @since 4.0.0
 */
export function definePluginEmails<T extends Array<EmailDefinition<any, any, any>>>(
    packageName: string,
    emails: T,
): T {
    for (const email of emails) {
        markPluginTemplate(email.template, packageName);
    }
    return emails;
}

/**
 * @description
 * The data type of an email definition, e.g. `EmailData<typeof orderConfirmationEmail>`. Use it to
 * type a custom template from the definition it belongs to.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmail
 * @since 4.0.0
 */
export type EmailData<D> =
    D extends EmailDefinition<any, infer Data, any> ? Data & GlobalTemplateVars : never;

export type PrepareEmailResult =
    | { status: 'ready'; job: EmailJobData }
    | { status: 'filtered' }
    | { status: 'failed'; stage: PrepareEmailStage; error: unknown };

/**
 * The function of an email definition that threw while preparing an email.
 */
export type PrepareEmailStage =
    | 'filter'
    | 'context'
    | 'data'
    | 'extensions'
    | 'recipient'
    | 'languageCode'
    | 'attachments'
    | 'metadata';

/**
 * Runs an email definition for one event and returns the job to queue. Shared by automatic sends,
 * sends from the dashboard and the dev tooling, so they all behave the same.
 */
export async function prepareEmail(
    definition: EmailDefinition<any, any, any>,
    event: EventWithContext,
    options: {
        injector: Injector;
        /** The global template variables, or a function that resolves them for the email's context. */
        globals: GlobalTemplateVars | ((ctx: RequestContext) => Promise<GlobalTemplateVars>);
        defaultFrom: string;
        /** The language chosen for a send from the order page or a preview. */
        languageCode?: LanguageCode;
        /** The configured email extensions. */
        extensions?: Array<EmailExtension<any, any>>;
        /** True for a preview, so that the extensions' `sample` functions fill in missing data. */
        preview?: boolean;
    },
): Promise<PrepareEmailResult> {
    const { injector } = options;
    const extensions = options.extensions ?? [];
    try {
        if (definition.filter && !(await definition.filter(event, { injector }))) {
            return { status: 'filtered' };
        }
        if (!(await runEmailExtensionFilters(extensions, { event, injector, definition }))) {
            return { status: 'filtered' };
        }
    } catch (error) {
        return { status: 'failed', stage: 'filter', error };
    }
    let ctx: RequestContext;
    let globals: GlobalTemplateVars;
    try {
        ctx =
            (await definition.context?.({ event, injector, languageCode: options.languageCode })) ??
            event.ctx;
        globals = typeof options.globals === 'function' ? await options.globals(ctx) : options.globals;
    } catch (error) {
        return { status: 'failed', stage: 'context', error };
    }
    let data: any;
    try {
        data = definition.data ? await definition.data({ event, ctx, injector }) : {};
    } catch (error) {
        return { status: 'failed', stage: 'data', error };
    }
    let extensionData: Record<string, object>;
    try {
        extensionData = await loadEmailExtensionData(
            extensions,
            { event, data, ctx, injector, definition },
            !!options.preview,
        );
    } catch (error) {
        return { status: 'failed', stage: 'extensions', error };
    }
    const input = { event, data, ctx, injector };
    let addresses: EmailAddresses;
    try {
        const recipient = await definition.recipient(input);
        addresses = typeof recipient === 'string' ? { to: recipient } : recipient;
        if (!addresses?.to) {
            throw new Error(`The recipient function of the "${definition.type}" email returned no address`);
        }
    } catch (error) {
        return { status: 'failed', stage: 'recipient', error };
    }
    let languageCode: string;
    let attachments: Awaited<ReturnType<typeof serializeAttachments>>;
    let metadata: Record<string, any>;
    try {
        languageCode = definition.languageCode?.(input) ?? ctx.languageCode;
    } catch (error) {
        return { status: 'failed', stage: 'languageCode', error };
    }
    try {
        attachments = await serializeAttachments((await definition.attachments?.(input)) ?? []);
    } catch (error) {
        return { status: 'failed', stage: 'attachments', error };
    }
    try {
        metadata = (await definition.metadata?.(input)) ?? {};
    } catch (error) {
        return { status: 'failed', stage: 'metadata', error };
    }
    return {
        status: 'ready',
        job: {
            ctx: ctx.serialize(),
            type: definition.type,
            from: definition.from ?? options.defaultFrom,
            recipient: addresses.to,
            cc: addresses.cc,
            bcc: addresses.bcc,
            replyTo: addresses.replyTo,
            templateVars: {
                ...globals,
                ...data,
                // Only set when an extension added data, so that emails without extensions are unchanged.
                ...(Object.keys(extensionData).length ? { [EMAIL_EXTENSIONS_KEY]: extensionData } : {}),
            },
            languageCode,
            storeCode: ctx.store?.code,
            attachments,
            metadata,
        },
    };
}

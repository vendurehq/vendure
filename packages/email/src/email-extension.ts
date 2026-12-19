import { Injector, RequestContext } from '@vendure/core';
import { createContext, useContext } from 'react';

import type { EmailDefinition } from './define-email';
import { builtInEmailVariables } from './template/email-content';
import {
    EmailContentSlot,
    EmailTemplate,
    EmailVariable,
    EmailVariableContext,
} from './template/email-template';
import { EventWithContext } from './types';

/**
 * The key of the template props under which the data of the email extensions is stored, by
 * extension name.
 */
export const EMAIL_EXTENSIONS_KEY = 'emailExtensions';

/**
 * @description
 * A labelled value that an {@link EmailExtension} adds to an email, e.g. "PO number: 4711".
 * `label` is the English default of the label. Admins can change it in the Dashboard, per language
 * and Store, like any other text of the email.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export interface EmailExtensionDetail<Extra> {
    label: string;
    /** The text to show. Nothing is shown when it is `null`, `undefined` or empty. */
    value(data: Extra, context: EmailVariableContext): string | number | null | undefined;
}

/**
 * @description
 * A labelled value that an {@link EmailExtension} adds to one order line, e.g. the buyer's comment
 * on the line. `line` is the order line as the template received it.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export interface EmailExtensionLineDetail<Extra> {
    label: string;
    /** The text to show for the line. Nothing is shown when it is `null`, `undefined` or empty. */
    value(
        data: Extra,
        line: { id?: string | number | null },
        context: EmailVariableContext,
    ): string | number | null | undefined;
}

/**
 * @description
 * The input of the `data` and `sample` functions of an {@link EmailExtension}.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export interface EmailExtensionInput<Event, Data> {
    event: Event;
    /** The return value of the definition's `data()` function, before JSON serialisation. */
    data: Data;
    /** The context the email is prepared in: see the `context` of {@link EmailDefinition}. */
    ctx: RequestContext;
    injector: Injector;
    /** The email being prepared. */
    definition: EmailDefinition<any, any>;
}

/**
 * @description
 * Adds data, labelled values and a filter to emails that are defined elsewhere, such as the default
 * order emails. This lets a plugin or a project show its own order data, such as a PO number or a
 * buyer's comment, in the order emails without replacing their definitions or templates.
 * Create one with {@link defineEmailExtension} and add it to the `extensions` of the
 * {@link EmailPlugin}.
 *
 * - `data` runs after the definition's `data()`. Its result is stored with the email, under the
 *   extension's `name`. A template reads it with {@link emailExtensionData}.
 * - `details` are label and value rows. The default order emails show them under the order
 *   summary, and a template places them with {@link EmailExtensionDetails}. Each key is also a
 *   `{{ variable }}` that the email's text can use.
 * - `lineDetails` are label and value rows for each order line. {@link OrderSummary} and
 *   {@link FulfillmentSummary} show them under the line's name.
 * - The label of each row is a content slot named `<key>Label`, so admins can change and
 *   translate it in the Dashboard.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export interface EmailExtension<
    Extra extends object = any,
    Data = any,
    Event extends EventWithContext = EventWithContext,
> {
    /** Unique name. The data of the extension is stored under it. */
    name: string;
    /**
     * The types of the emails the extension applies to, e.g. `['order-confirmation']`. Without it,
     * the extension applies to every email, and `data` returns `undefined` for the emails it has
     * nothing for.
     */
    emails?: string[];
    /**
     * Return false to not send the email. Runs after the definition's `filter`, so that a plugin
     * can stop an email of another package, e.g. the default `order-delivered` email for an order
     * that is collected in a store.
     */
    filter?: (input: {
        event: Event;
        injector: Injector;
        definition: EmailDefinition<any, any>;
    }) => boolean | Promise<boolean>;
    /**
     * The extension's data for this email. Runs in the server process, in the context of the email,
     * after the definition's `data()`. Return `undefined` to add nothing. The template receives the
     * data after JSON serialisation. Not needed for an extension that only filters.
     */
    data?: (input: EmailExtensionInput<Event, Data>) => Extra | undefined | Promise<Extra | undefined>;
    /**
     * Data for previews (the Dashboard's Emails page, test emails and the `vendure email` CLI)
     * when `data` returns `undefined` for the sample, so that the preview shows the extension's
     * rows. Not used when sending.
     */
    sample?: (input: EmailExtensionInput<Event, Data>) => Extra | undefined | Promise<Extra | undefined>;
    /** Label and value rows for the email. Each key is also a variable of the email's text. */
    details?: Record<string, EmailExtensionDetail<Extra>>;
    /** Label and value rows for each order line. */
    lineDetails?: Record<string, EmailExtensionLineDetail<Extra>>;
}

/**
 * @description
 * Defines an {@link EmailExtension}.
 *
 * @example
 * ```ts
 * export const purchaseOrderEmailExtension = defineEmailExtension({
 *     name: 'purchase-order',
 *     emails: ['order-confirmation'],
 *     data: ({ data }) => {
 *         const purchaseOrderNumber = data.order?.customFields?.purchaseOrderNumber;
 *         return purchaseOrderNumber ? { purchaseOrderNumber } : undefined;
 *     },
 *     sample: () => ({ purchaseOrderNumber: 'PO-4711' }),
 *     details: {
 *         purchaseOrderNumber: { label: 'PO number', value: data => data.purchaseOrderNumber },
 *     },
 * });
 *
 * EmailPlugin.init({
 *     emails: defaultEmails,
 *     extensions: [purchaseOrderEmailExtension],
 *     // ...
 * });
 * ```
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export function defineEmailExtension<
    Extra extends object,
    Data = any,
    Event extends EventWithContext = EventWithContext,
>(extension: EmailExtension<Extra, Data, Event>): EmailExtension<Extra, Data, Event> {
    return extension;
}

/**
 * @description
 * The data that an {@link EmailExtension} stored for the email being rendered, read from the
 * template's props. `undefined` when the extension added nothing.
 *
 * @example
 * ```tsx
 * body: props => {
 *     const purchaseOrder = emailExtensionData(props, purchaseOrderEmailExtension);
 *     return <EmailText>{purchaseOrder?.purchaseOrderNumber}</EmailText>;
 * },
 * ```
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export function emailExtensionData<Extra extends object>(
    props: object,
    extension: EmailExtension<Extra, any, any>,
): Extra | undefined {
    return (props as Record<string, any> | undefined)?.[EMAIL_EXTENSIONS_KEY]?.[extension.name];
}

/** Whether the extension applies to the email of the given type. */
export function extensionAppliesTo(extension: EmailExtension<any, any, any>, type: string): boolean {
    return !extension.emails || extension.emails.includes(type);
}

/** The name of the content slot of the label of a detail. */
export function detailLabelSlot(key: string): string {
    return `${key}Label`;
}

/**
 * The content slots and variables that the extensions add to the email of the given type.
 */
export function extensionContent(
    extensions: Array<EmailExtension<any, any, any>>,
    type: string,
): { content: Record<string, EmailContentSlot>; variables: Record<string, EmailVariable> } {
    const content: Record<string, EmailContentSlot> = {};
    const variables: Record<string, EmailVariable> = {};
    for (const extension of extensions) {
        if (!extensionAppliesTo(extension, type)) {
            continue;
        }
        for (const [key, detail] of Object.entries(extension.details ?? {})) {
            content[detailLabelSlot(key)] = { label: `Label: ${detail.label}`, default: detail.label };
            variables[key] = {
                label: detail.label,
                value: (props, context) => {
                    const data = emailExtensionData(props, extension);
                    return data ? detail.value(data, context) : undefined;
                },
            };
        }
        for (const [key, detail] of Object.entries(extension.lineDetails ?? {})) {
            content[detailLabelSlot(key)] = { label: `Label: ${detail.label}`, default: detail.label };
        }
    }
    return { content, variables };
}

/**
 * The template with the content slots and variables of the extensions that apply to the email.
 * Returns the template itself when they add none.
 */
export function withExtensionContent(
    template: EmailTemplate,
    extensions: Array<EmailExtension<any, any, any>>,
    type: string,
): EmailTemplate {
    const added = extensionContent(extensions, type);
    if (!Object.keys(added.content).length && !Object.keys(added.variables).length) {
        return template;
    }
    return {
        ...template,
        content: { ...template.content, ...added.content },
        variables: { ...template.variables, ...added.variables },
    };
}

/**
 * Checks that the extensions have unique names, that the emails they name are configured, and that
 * the slots and variables they add to an email do not clash with those of its template, the
 * built-in variables, each other or another extension. Throws on the first problem.
 */
export function validateEmailExtensions(
    extensions: Array<EmailExtension<any, any, any>>,
    emails: Array<EmailDefinition<any, any>>,
): void {
    const names = new Set<string>();
    for (const extension of extensions) {
        if (names.has(extension.name)) {
            throw new Error(`Two email extensions have the name "${extension.name}". Names must be unique.`);
        }
        names.add(extension.name);
    }
    for (const extension of extensions) {
        const unknown = (extension.emails ?? []).filter(type => !emails.some(e => e.type === type));
        if (unknown.length) {
            throw new Error(
                `The email extension "${extension.name}" names emails that are not configured: ` +
                    `${unknown.join(', ')}. Configured: ${emails.map(e => e.type).join(', ')}`,
            );
        }
        const shared = Object.keys(extension.details ?? {}).filter(
            key => key in (extension.lineDetails ?? {}),
        );
        if (shared.length) {
            throw new Error(
                `The email extension "${extension.name}" uses the keys ${shared.join(', ')} in both ` +
                    '`details` and `lineDetails`, so their labels would share one content slot. Rename one of them.',
            );
        }
    }
    for (const email of emails) {
        const owners = new Map<string, string>();
        for (const name of Object.keys(builtInEmailVariables)) {
            owners.set(`variable "${name}"`, 'the built-in variables');
        }
        for (const name of Object.keys(email.template.content ?? {})) {
            owners.set(`content slot "${name}"`, 'its template');
        }
        for (const name of Object.keys(email.template.variables ?? {})) {
            owners.set(`variable "${name}"`, 'its template');
        }
        for (const extension of extensions) {
            const added = extensionContent([extension], email.type);
            const keys = [
                ...Object.keys(added.content).map(name => `content slot "${name}"`),
                ...Object.keys(added.variables).map(name => `variable "${name}"`),
            ];
            for (const key of keys) {
                const owner = owners.get(key);
                if (owner) {
                    throw new Error(
                        `The email extension "${extension.name}" adds the ${key} to the "${email.type}" email, ` +
                            `but ${owner} already has one with that name. Rename the key in the extension.`,
                    );
                }
                owners.set(key, `the extension "${extension.name}"`);
            }
        }
    }
}

/**
 * Runs the filters of the extensions that apply to the email. False when one of them returns false.
 */
export async function runEmailExtensionFilters(
    extensions: Array<EmailExtension<any, any, any>>,
    input: { event: EventWithContext; injector: Injector; definition: EmailDefinition<any, any> },
): Promise<boolean> {
    for (const extension of extensions) {
        if (extension.filter && extensionAppliesTo(extension, input.definition.type)) {
            let passes: boolean;
            try {
                passes = await extension.filter(input);
            } catch (error) {
                throw new EmailExtensionError(extension.name, error);
            }
            if (!passes) {
                return false;
            }
        }
    }
    return true;
}

/**
 * The data of the extensions that apply to the email, by extension name. In a preview, an
 * extension's `sample` fills in for a `data` that returns nothing.
 */
export async function loadEmailExtensionData(
    extensions: Array<EmailExtension<any, any, any>>,
    input: EmailExtensionInput<EventWithContext, any>,
    preview: boolean,
): Promise<Record<string, object>> {
    const result: Record<string, object> = {};
    for (const extension of extensions) {
        if (!extensionAppliesTo(extension, input.definition.type)) {
            continue;
        }
        try {
            let data = (await extension.data?.(input)) ?? undefined;
            if (data === undefined && preview && extension.sample) {
                data = (await extension.sample(input)) ?? undefined;
            }
            if (data !== undefined) {
                result[extension.name] = data;
            }
        } catch (error) {
            throw new EmailExtensionError(extension.name, error);
        }
    }
    return result;
}

/**
 * @description
 * Thrown when a function of an {@link EmailExtension} throws while an email is prepared. The
 * message names the extension.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export class EmailExtensionError extends Error {
    constructor(
        public readonly extensionName: string,
        public readonly cause: unknown,
    ) {
        super(
            `The email extension "${extensionName}" threw: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
    }
}

/**
 * A row that the extensions add to an email: the key of the detail (its label is the content slot
 * `<key>Label`) and the text of the value.
 */
export interface EmailExtensionRow {
    key: string;
    value: string;
}

/** The rows of the extensions for the email being rendered. */
export interface EmailExtensionRows {
    details: EmailExtensionRow[];
    lineDetails: (line: { id?: string | number | null }) => EmailExtensionRow[];
}

/** @internal */
export const EmailExtensionReactContext = createContext<EmailExtensionRows | undefined>(undefined);

const noRows: EmailExtensionRows = { details: [], lineDetails: () => [] };

/**
 * @description
 * The rows that the {@link EmailExtension}s add to the email being rendered: `details` for the
 * email, and `lineDetails(line)` for an order line. Each row has the `key` of the detail and the
 * text of its `value`; the label is the content slot `<key>Label`. {@link EmailExtensionDetails}
 * and the order components use it. Empty outside an email that the plugin renders.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export function useEmailExtensionRows(): EmailExtensionRows {
    return useContext(EmailExtensionReactContext) ?? noRows;
}

function toText(value: string | number | null | undefined): string {
    return value == null ? '' : String(value);
}

/**
 * Computes the rows of the extensions that apply to the email from the data stored in its props.
 * Rows without text are left out.
 */
export function buildEmailExtensionRows(
    extensions: Array<EmailExtension<any, any, any>>,
    type: string,
    props: Record<string, any>,
    context: EmailVariableContext,
): EmailExtensionRows {
    const applicable = extensions
        .filter(extension => extensionAppliesTo(extension, type))
        .map(extension => ({ extension, data: emailExtensionData(props, extension) }))
        .filter((entry): entry is { extension: EmailExtension; data: object } => entry.data !== undefined);
    if (!applicable.length) {
        return noRows;
    }
    // A value() that throws fails the render, with the name of the extension in the error.
    const valueOf = (extension: EmailExtension, compute: () => string | number | null | undefined) => {
        try {
            return toText(compute());
        } catch (error) {
            throw new EmailExtensionError(extension.name, error);
        }
    };
    const details = applicable.flatMap(({ extension, data }) =>
        Object.entries(extension.details ?? {})
            .map(([key, detail]) => ({ key, value: valueOf(extension, () => detail.value(data, context)) }))
            .filter(row => row.value !== ''),
    );
    const lineDetails = (line: { id?: string | number | null }) =>
        applicable.flatMap(({ extension, data }) =>
            Object.entries(extension.lineDetails ?? {})
                .map(([key, detail]) => ({
                    key,
                    value: valueOf(extension, () => detail.value(data, line, context)),
                }))
                .filter(row => row.value !== ''),
        );
    return { details, lineDetails };
}

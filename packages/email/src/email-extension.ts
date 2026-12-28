import { Injector, RequestContext } from '@vendure/core';
import { createContext, useContext } from 'react';

import type { EmailDefinition } from './define-email';
import { builtInEmailVariables, useEmailContent } from './template/email-content';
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

type RowValue = string | number | null | undefined;
type AnyEmailDefinition = EmailDefinition<any, any, any>;

// ---------------------------------------------------------------------------------------------
// Extension points: places in an email that its definition declares, and extensions fill
// ---------------------------------------------------------------------------------------------

/**
 * @description
 * A place in an email where {@link EmailExtension}s add label and value rows, such as the box of
 * details under the order summary, or the rows under each order line. An email definition declares
 * the points its template renders in `extensionPoints`, and an extension fills them in `rows`.
 * Create one with {@link defineEmailExtensionPoint}.
 *
 * `Item` is what a row is about: `void` for a row about the email as a whole, or, for example, an
 * order line for a row that is shown with each line.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export interface EmailExtensionPoint<Item = void> {
    /** Shown in the Dashboard before the label of each row, e.g. "Order line". */
    label: string;
    description?: string;
    /** True when the rows are shown once for each item, e.g. each order line. */
    perItem: boolean;
    /**
     * @internal
     * Type only: carries `Item`.
     */
    readonly __item?: (item: Item) => void;
}

/**
 * @description
 * The extension points of an email definition, by key. See {@link EmailExtensionPoint}.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export type EmailExtensionPoints = Record<string, EmailExtensionPoint<any>>;

/**
 * @description
 * The extension points of an email that declares none.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export type NoEmailExtensionPoints = Record<never, never>;

/**
 * @description
 * Defines an {@link EmailExtensionPoint}. For a point with rows for each item, give the item type
 * and `perItem: true`:
 *
 * @example
 * ```ts
 * export const quoteLineDetails = defineEmailExtensionPoint<EmailQuoteLine>({
 *     label: 'Quote line',
 *     perItem: true,
 * });
 *
 * export const quoteSentEmail = defineEmail({
 *     type: 'quote-sent',
 *     extensionPoints: { details: emailDetails, quoteLineDetails },
 *     // ...
 * });
 * ```
 *
 * The template then renders the rows of the extension point for each item with {@link EmailExtensionItemRows},
 * for example `<EmailExtensionItemRows extensionPoint={quoteLineDetails} item={line} />` in the cell of each
 * quote line, or reads them with {@link useEmailExtensionRows} for a layout of its own.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export function defineEmailExtensionPoint<Item = void>(
    options: { label: string; description?: string } & ([Item] extends [void]
        ? { perItem?: false }
        : { perItem: true }),
): EmailExtensionPoint<Item> {
    return { label: options.label, description: options.description, perItem: options.perItem === true };
}

/**
 * @description
 * The item of the {@link orderLineDetails} extension point: the order line as the template
 * received it.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export interface EmailLineRef {
    id?: string | number | null;
}

/**
 * @description
 * The extension point for label and value rows about the email as a whole, such as a PO number.
 * {@link EmailExtensionRows} renders them in a box. The default order emails declare it as
 * `details`.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export const emailDetails = defineEmailExtensionPoint({
    label: 'Details',
    description: 'Label and value rows about the email, shown in a box.',
});

/**
 * @description
 * The extension point for label and value rows of each order line, such as the buyer's comment
 * on the line. {@link OrderSummary} and {@link FulfillmentSummary} render them under the name of
 * each line. The default order emails that show order lines declare it as `lineDetails`.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export const orderLineDetails = defineEmailExtensionPoint<EmailLineRef>({
    label: 'Order line',
    description: 'Label and value rows under the name of each order line.',
    perItem: true,
});

/**
 * @description
 * The extension points of the default order emails that show order lines: `details`
 * ({@link emailDetails}) and `lineDetails` ({@link orderLineDetails}). Declare them on your own
 * order email to let the extensions of the default order emails target it too.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export const orderEmailExtensionPoints = { details: emailDetails, lineDetails: orderLineDetails };

// ---------------------------------------------------------------------------------------------
// Extensions: a generic top level, and `rows` typed by the targeted definitions
// ---------------------------------------------------------------------------------------------

/**
 * @description
 * An email an {@link EmailExtension} applies to: its definition, which types the extension's
 * functions and offers the definition's extension points in `rows`, or its type string, which
 * leaves them untyped and offers no extension points.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export type EmailExtensionTarget = AnyEmailDefinition | string;

// Each of these is a union over the targeted definitions. `never` means that no `emails` were given.
type TargetEvent<T> = [T] extends [never]
    ? EventWithContext
    : T extends EmailDefinition<infer E, any, any>
      ? E
      : EventWithContext;
type TargetData<T> = [T] extends [never] ? any : T extends EmailDefinition<any, infer D, any> ? D : any;
type TargetPoints<T> = [T] extends [never]
    ? NoEmailExtensionPoints
    : T extends EmailDefinition<any, any, infer P>
      ? P
      : NoEmailExtensionPoints;
type ItemOf<P> = P extends EmailExtensionPoint<infer Item> ? Item : never;

/**
 * @description
 * The arguments of a row's `value()` after the data: `(data, context)` for a row about the email,
 * `(data, item, context)` for a row about an item of a per-item extension point.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export type EmailExtensionRowArgs<Item> = [Item] extends [void]
    ? [context: EmailVariableContext]
    : [item: Item, context: EmailVariableContext];

/**
 * @description
 * A label and value row that an {@link EmailExtension} adds to an extension point, e.g.
 * "PO number: 4711". `label` is the English default of the label. Admins can change it in the
 * Dashboard, per language and Store, like any other text of the email.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export interface EmailExtensionRow<Extra, Item = void> {
    label: string;
    /** The text to show. Nothing is shown when it is `null`, `undefined` or empty. */
    value(data: Extra, ...args: EmailExtensionRowArgs<Item>): RowValue;
}

/**
 * @description
 * A `{{ name }}` value that an {@link EmailExtension} adds to the editable text of the emails it
 * applies to.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export interface EmailExtensionVariable<Extra> {
    /** Shown in the Dashboard. */
    label: string;
    /** The text of the variable. Empty when it is `null` or `undefined`. */
    value(data: Extra, context: EmailVariableContext): RowValue;
}

/** `never` when the targeted emails share no extension point, so that `rows` is then rejected. */
type RequirePoints<Points> = [keyof Points] extends [never] ? never : unknown;

/**
 * @description
 * The `rows` of an {@link EmailExtension}, by extension point. The keys are the points that every
 * targeted email declares.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export type EmailExtensionRowsConfig<Extra, Points> = {
    // Typing note: the conditional types of `rows` must not mention the data type (`Extra`). One
    // that does makes TypeScript fix `Extra` before it reads `data()`, and the rows then get `object`.
    // `& string` keeps this mapped type from distributing over a union of extension point maps
    [K in keyof Points & string]?: Record<string, EmailExtensionRow<Extra, ItemOf<Points[K]>>>;
} & RequirePoints<Points>;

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
    /**
     * The return value of the definition's `data()` function, before JSON serialisation. A union
     * when the extension targets several emails.
     */
    data: Data;
    /** The context the email is prepared in: see the `context` of {@link EmailDefinition}. */
    ctx: RequestContext;
    injector: Injector;
    /** The email being prepared. */
    definition: AnyEmailDefinition;
}

/**
 * @description
 * Adds data, `{{ variables }}`, label and value rows and a filter to emails that are defined
 * elsewhere, such as the default order emails. This lets a plugin or a project show its own data,
 * such as a PO number or a buyer's comment, in emails without replacing their definitions or
 * templates. Create one with {@link defineEmailExtension} and add it to the `extensions` of the
 * {@link EmailPlugin}.
 *
 * The top-level keys work for every email:
 *
 * - `filter` runs after the definition's filter and can stop the email.
 * - `data` runs after the definition's `data()`. Its result is stored with the email, under the
 *   extension's `name`. A template reads it with {@link emailExtensionData}.
 * - `variables` are `{{ name }}` values for the email's editable text.
 *
 * `rows` fills the extension points that the targeted emails declare in `extensionPoints`, such
 * as `details` (rows about the email) and `lineDetails` (rows for each order line) of the default
 * order emails. The label of each row is a content slot named `<key>Label`, so admins can change
 * and translate it in the Dashboard. A row of an extension point that is not per item is also a variable.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export interface EmailExtension<
    Extra extends object = any,
    Target extends EmailExtensionTarget = EmailExtensionTarget,
> {
    /** Unique name. The data of the extension is stored under it. */
    name: string;
    /**
     * The emails the extension applies to: their definitions, e.g. `[orderConfirmationEmail]`, or
     * their type strings, e.g. `['order-confirmation']`. With definitions, the event and data of
     * the functions are typed, and `rows` offers the extension points they share. Without it, the
     * extension applies to every email, and `data` returns `undefined` for the emails it has
     * nothing for.
     *
     * At run time an extension applies to the configured email with the same `type`, so a
     * project's own version of a default email (`{ ...orderConfirmationEmail, template }`) is
     * extended too.
     */
    emails?: Target[];
    /**
     * When true, the emails in `emails` that the project does not configure are skipped. By
     * default the plugin refuses to start when the extension names an email that is not
     * configured, so that a mistake shows at once.
     *
     * Set it on an extension that a plugin ships for several emails, such as the default order
     * emails, so that it works in a project that configures only some of them. The typing of
     * `rows` does not change: it still offers only the extension points that every listed email
     * declares.
     *
     * @default false
     */
    skipUnconfiguredEmails?: boolean;
    /**
     * Return false to not send the email. Runs after the definition's `filter`, so that a plugin
     * can stop an email of another package, e.g. the default `order-delivered` email for an order
     * that is collected in a store.
     */
    filter?: (input: {
        event: TargetEvent<Target>;
        injector: Injector;
        definition: AnyEmailDefinition;
    }) => boolean | Promise<boolean>;
    /**
     * The extension's data for this email. Runs in the server process, in the context of the email,
     * after the definition's `data()`. Return `undefined` to add nothing. The template receives the
     * data after JSON serialisation. Not needed for an extension that only filters.
     */
    data?: (
        input: EmailExtensionInput<TargetEvent<Target>, TargetData<Target>>,
    ) => Extra | undefined | Promise<Extra | undefined>;
    /**
     * Data for previews (the Dashboard's Emails page, test emails and the `vendure email` CLI)
     * when `data` returns `undefined` for the sample, so that the preview shows the extension's
     * rows. Not used when sending.
     */
    sample?: (
        input: EmailExtensionInput<TargetEvent<Target>, TargetData<Target>>,
    ) => Extra | undefined | Promise<Extra | undefined>;
    /**
     * `{{ name }}` values for the editable text of the emails. They need nothing from the
     * template, so they work in every email.
     */
    variables?: Record<string, EmailExtensionVariable<Extra>>;
    /**
     * Label and value rows, by extension point: `{ details: { ... }, lineDetails: { ... } }`.
     * Only the points that EVERY email in `emails` declares in its `extensionPoints` are offered,
     * and only when `emails` lists definitions (a type string carries no extension points). When the
     * targets share no extension point, the compiler reports `rows` as "not assignable to type 'undefined'":
     * split the extension, or target only the emails that declare the extension point. The plugin also
     * refuses to start when a configured email does not declare an extension point that the rows fill.
     */
    rows?: EmailExtensionRowsConfig<Extra, TargetPoints<Target>>;
}

/**
 * @description
 * Defines an {@link EmailExtension}. Leave out the type arguments: they are inferred from
 * `emails` and `data`.
 *
 * @example
 * ```ts
 * export const purchaseOrderEmailExtension = defineEmailExtension({
 *     name: 'purchase-order',
 *     emails: [orderConfirmationEmail, orderShippedEmail],
 *     data: ({ data }) => {
 *         const purchaseOrderNumber = data.order.customFields.purchaseOrderNumber;
 *         return purchaseOrderNumber ? { purchaseOrderNumber } : undefined;
 *     },
 *     sample: () => ({ purchaseOrderNumber: 'PO-4711' }),
 *     rows: {
 *         details: {
 *             purchaseOrderNumber: { label: 'PO number', value: data => data.purchaseOrderNumber },
 *         },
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
export function defineEmailExtension<Extra extends object, Target extends EmailExtensionTarget = never>(
    extension: EmailExtension<Extra, Target>,
): EmailExtension<Extra, Target> {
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
    extension: EmailExtension<Extra, any>,
): Extra | undefined {
    return (props as Record<string, any> | undefined)?.[EMAIL_EXTENSIONS_KEY]?.[extension.name];
}

// ---------------------------------------------------------------------------------------------
// Run time: everything is derived per email from the extension points its definition declares
// ---------------------------------------------------------------------------------------------

/** An extension as the plugin holds it: the types of its functions are no longer known. */
type RegisteredExtension = EmailExtension<any, any>;
type RegisteredRows = Record<string, Record<string, { label: string; value: (...args: any[]) => RowValue }>>;
/** What the run time needs of a definition. A template rendered without a definition has no extension points. */
type ExtendedEmail = Pick<AnyEmailDefinition, 'type' | 'extensionPoints'>;

function targetType(target: EmailExtensionTarget): string {
    return typeof target === 'string' ? target : target.type;
}

function rowsOf(extension: RegisteredExtension): RegisteredRows {
    return extension.rows ?? {};
}

/** Whether the extension applies to the email of the given type. */
export function extensionAppliesTo(extension: RegisteredExtension, type: string): boolean {
    return !extension.emails || extension.emails.some(target => targetType(target) === type);
}

/**
 * @description
 * The name of the content slot that holds the label of an extension row with the given key: the
 * key followed by `Label`, e.g. `purchaseOrderNumberLabel`. Admins edit the label in the Dashboard
 * under this name. Templates do not need it to show a row: {@link useEmailExtensionRows} returns the
 * label of each row.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export function rowLabelSlot(key: string): string {
    return `${key}Label`;
}

interface ExtensionContentEntry {
    kind: 'content slot' | 'variable';
    name: string;
    slot?: EmailContentSlot;
    variable?: EmailVariable;
}

/**
 * The content slots and variables that one extension adds to an email, as a list, so that a name
 * used twice by the extension shows. A row only adds a label slot to an email whose definition
 * declares the row's extension point.
 */
function extensionContentEntries(
    extension: RegisteredExtension,
    email: ExtendedEmail,
): ExtensionContentEntry[] {
    if (!extensionAppliesTo(extension, email.type)) {
        return [];
    }
    const entries: ExtensionContentEntry[] = [];
    const valueOf =
        (compute: (data: object, context: EmailVariableContext) => RowValue): EmailVariable['value'] =>
        (props, context) => {
            const data = emailExtensionData(props, extension);
            return data ? compute(data, context) : undefined;
        };
    for (const [name, variable] of Object.entries(extension.variables ?? {})) {
        entries.push({
            kind: 'variable',
            name,
            variable: { label: variable.label, value: valueOf((data, c) => variable.value(data, c)) },
        });
    }
    const extensionPoints: EmailExtensionPoints = email.extensionPoints ?? {};
    for (const [extensionPointKey, rows] of Object.entries(rowsOf(extension))) {
        const extensionPoint = extensionPoints[extensionPointKey];
        if (!extensionPoint) {
            // Rejected by validateEmailExtensions() at start-up.
            continue;
        }
        for (const [key, row] of Object.entries(rows)) {
            entries.push({
                kind: 'content slot',
                name: rowLabelSlot(key),
                slot: { label: `${extensionPoint.label}: ${row.label}`, default: row.label },
            });
            if (!extensionPoint.perItem) {
                // A row about the email as a whole is also a variable of its text.
                entries.push({
                    kind: 'variable',
                    name: key,
                    variable: { label: row.label, value: valueOf((data, c) => row.value(data, c)) },
                });
            }
        }
    }
    return entries;
}

/**
 * The content slots and variables that the extensions add to the email.
 */
export function extensionContent(
    extensions: RegisteredExtension[],
    email: ExtendedEmail,
): { content: Record<string, EmailContentSlot>; variables: Record<string, EmailVariable> } {
    const content: Record<string, EmailContentSlot> = {};
    const variables: Record<string, EmailVariable> = {};
    for (const entry of extensions.flatMap(extension => extensionContentEntries(extension, email))) {
        if (entry.slot) {
            content[entry.name] = entry.slot;
        }
        if (entry.variable) {
            variables[entry.name] = entry.variable;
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
    extensions: RegisteredExtension[],
    email: ExtendedEmail,
): EmailTemplate {
    const added = extensionContent(extensions, email);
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
 * Checks, at start-up, what the types cannot (a type string, `any` or a project's replacement
 * definition bypasses them). Returns the emails that extensions with `skipUnconfiguredEmails` skip.
 * Throws on the first problem:
 *
 * - the extensions have unique names;
 * - the emails they name are configured, unless they set `skipUnconfiguredEmails`;
 * - an extension with `rows` names its emails, and each configured email it names declares every
 *   extension point that the rows fill;
 * - the slots and variables they add to an email do not clash with those of its template, the
 *   built-in variables, another extension or another row of the same extension.
 */
export function validateEmailExtensions(
    extensions: RegisteredExtension[],
    emails: AnyEmailDefinition[],
): Array<{ extension: string; skipped: string[] }> {
    const skipped: Array<{ extension: string; skipped: string[] }> = [];
    const names = new Set<string>();
    for (const extension of extensions) {
        if (names.has(extension.name)) {
            throw new Error(`Two email extensions have the name "${extension.name}". Names must be unique.`);
        }
        names.add(extension.name);
    }
    for (const extension of extensions) {
        const targets = (extension.emails ?? []).map(targetType);
        const unknown = targets.filter(type => !emails.some(e => e.type === type));
        if (unknown.length && extension.skipUnconfiguredEmails) {
            skipped.push({ extension: extension.name, skipped: unknown });
        } else if (unknown.length) {
            throw new Error(
                `The email extension "${extension.name}" names emails that are not configured: ` +
                    `${unknown.join(', ')}. Configured: ${emails.map(e => e.type).join(', ')}. ` +
                    'Set `skipUnconfiguredEmails: true` on the extension if it should only apply to the ' +
                    'configured ones.',
            );
        }
        const pointKeys = Object.keys(rowsOf(extension));
        if (pointKeys.length && !extension.emails) {
            throw new Error(
                `The email extension "${extension.name}" has rows, so it must name its emails in \`emails\`: ` +
                    'rows need an extension point that each of the emails declares.',
            );
        }
        for (const email of emails.filter(e => targets.includes(e.type))) {
            const declared: EmailExtensionPoints = email.extensionPoints ?? {};
            const missing = pointKeys.find(key => !declared[key]);
            if (missing) {
                throw new Error(
                    `The email extension "${extension.name}" adds rows to the extension point "${missing}", ` +
                        `which the "${email.type}" email does not declare. It declares: ` +
                        `${Object.keys(declared).join(', ') || 'none'}. Remove the email from the ` +
                        "extension's `emails`, or move these rows to an extension for the emails that declare the extension point.",
                );
            }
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
            for (const entry of extensionContentEntries(extension, email)) {
                const key = `${entry.kind} "${entry.name}"`;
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
    return skipped;
}

/**
 * Runs the filters of the extensions that apply to the email. False when one of them returns false.
 */
export async function runEmailExtensionFilters(
    extensions: RegisteredExtension[],
    input: { event: EventWithContext; injector: Injector; definition: AnyEmailDefinition },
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
    extensions: RegisteredExtension[],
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

// ---------------------------------------------------------------------------------------------
// Rendering: templates read the rows of an extension point through one hook
// ---------------------------------------------------------------------------------------------

/**
 * @description
 * A row that the extensions add to an extension point of the email being rendered: the `key` of
 * the row, its label in the language of the email, and the text of its value.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export interface RenderedEmailExtensionRow {
    key: string;
    /**
     * The text of the row's label: the content slot {@link rowLabelSlot}(key), as edited in the
     * Dashboard, or the `label` of the row. The key when the template renders outside an email.
     */
    label: string;
    value: string;
}

/**
 * The rows of the extensions for the email being rendered, and which extension points the template
 * read them for.
 */
export interface EmailExtensionRowSource {
    rows(
        extensionPoint: EmailExtensionPoint<any>,
        item?: unknown,
    ): Array<Omit<RenderedEmailExtensionRow, 'label'>>;
    /** Marks an extension point as rendered without reading rows, for a per-item extension point with no items. */
    markRendered(extensionPoint: EmailExtensionPoint<any>): void;
    /**
     * The extension points that extensions fill with rows, but that the template did not read
     * while it rendered, so that the rows are missing from the email. Call after rendering.
     */
    unrenderedExtensionPoints(): Array<{ extensionPoint: string; label: string; extensions: string[] }>;
}

/** @internal */
export const EmailExtensionReactContext = createContext<EmailExtensionRowSource | undefined>(undefined);

/**
 * @description
 * The rows that the {@link EmailExtension}s add to an extension point of the email being
 * rendered. Pass the item for a per-item extension point, e.g. `useEmailExtensionRows(orderLineDetails, line)`.
 * Each row has its `key`, its `label` (the editable content slot {@link rowLabelSlot}(key)) and
 * the text of its value. {@link EmailExtensionRows} and {@link EmailExtensionItemRows} render
 * them. Empty outside an email that the plugin renders, and for an extension point that the email's
 * definition does not declare.
 *
 * A template must render every extension point that its definition declares: `vendure email
 * check` and the preview report an extension point that has rows but was not read. A per-item extension point is read
 * once per item, so when the list can be empty, also call {@link useEmailExtensionPointRendered}.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export function useEmailExtensionRows(extensionPoint: EmailExtensionPoint<void>): RenderedEmailExtensionRow[];
export function useEmailExtensionRows<Item>(
    extensionPoint: EmailExtensionPoint<Item>,
    item: Item,
): RenderedEmailExtensionRow[];
export function useEmailExtensionRows(
    extensionPoint: EmailExtensionPoint<any>,
    item?: unknown,
): RenderedEmailExtensionRow[] {
    const content = useEmailContent();
    const rows = useContext(EmailExtensionReactContext)?.rows(extensionPoint, item) ?? [];
    return rows.map(row => ({ ...row, label: content[rowLabelSlot(row.key)] ?? row.key }));
}

/**
 * @description
 * Tells the plugin that the template renders an extension point, without reading its rows. Use it
 * for a per-item extension point whose list can be empty (such as the lines of a quote with no lines):
 * the rows are read once per item, so with no items the extension point would be reported as not rendered.
 * Call it once in the component that renders the list, e.g.
 * `useEmailExtensionPointRendered(quoteLineDetails)`.
 *
 * @docsCategory core plugins/Email
 * @docsPage defineEmailExtension
 * @since 4.0.0
 */
export function useEmailExtensionPointRendered(extensionPoint: EmailExtensionPoint<any>): void {
    useContext(EmailExtensionReactContext)?.markRendered(extensionPoint);
}

function toText(value: RowValue): string {
    return value == null ? '' : String(value);
}

/**
 * The rows of the extensions that apply to the email, computed from the data stored in its props.
 * Rows without text are left out.
 */
export function buildEmailExtensionRows(
    extensions: RegisteredExtension[],
    email: ExtendedEmail,
    props: Record<string, any>,
    context: EmailVariableContext,
): EmailExtensionRowSource | undefined {
    const declared: EmailExtensionPoints = email.extensionPoints ?? {};
    const applicable = extensions.filter(
        extension =>
            extensionAppliesTo(extension, email.type) &&
            Object.keys(rowsOf(extension)).some(key => declared[key]),
    );
    if (!applicable.length) {
        return undefined;
    }
    const read = new Set<string>();
    // A value() that throws fails the render, with the name of the extension in the error.
    const valueOf = (extension: RegisteredExtension, compute: () => RowValue) => {
        try {
            return toText(compute());
        } catch (error) {
            throw new EmailExtensionError(extension.name, error);
        }
    };
    const keysOf = (extensionPoint: EmailExtensionPoint<any>) =>
        Object.keys(declared).filter(key => declared[key] === extensionPoint);
    return {
        markRendered(extensionPoint) {
            keysOf(extensionPoint).forEach(key => read.add(key));
        },
        rows(extensionPoint, item) {
            const keys = keysOf(extensionPoint);
            keys.forEach(key => read.add(key));
            return keys.flatMap(extensionPointKey =>
                applicable.flatMap(extension => {
                    const data = emailExtensionData(props, extension);
                    if (data === undefined) {
                        return [];
                    }
                    return Object.entries(rowsOf(extension)[extensionPointKey] ?? {})
                        .map(([key, row]) => ({
                            key,
                            value: valueOf(extension, () =>
                                extensionPoint.perItem
                                    ? row.value(data, item, context)
                                    : row.value(data, context),
                            ),
                        }))
                        .filter(row => row.value !== '');
                }),
            );
        },
        unrenderedExtensionPoints() {
            return Object.keys(declared)
                .filter(key => !read.has(key))
                .map(key => ({
                    extensionPoint: key,
                    label: declared[key].label,
                    extensions: applicable
                        .filter(extension => Object.keys(rowsOf(extension)[key] ?? {}).length)
                        .map(extension => extension.name),
                }))
                .filter(entry => entry.extensions.length);
        },
    };
}

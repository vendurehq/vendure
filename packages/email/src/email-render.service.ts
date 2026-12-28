import { Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { render, toPlainText } from '@react-email/render';
import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ConfigService, getMoneyPrecision, Injector, RequestContext } from '@vendure/core';
import { createElement } from 'react';

import { EMAIL_DATA_TABLE_CLASS } from './components/order-blocks';
import { EMAIL_OPTIONS } from './constants';
import { EmailDefinition } from './define-email';
import { EmailContentScope, EmailContentService } from './email-content.service';
import { buildEmailExtensionRows, EmailExtensionReactContext, withExtensionContent } from './email-extension';
import { editableSlotToken, markEditableContent } from './template/editable-content';
import { EmailContentOrigin, EmailContentReactContext, resolveEmailContent } from './template/email-content';
import { EmailRenderReactContext } from './template/email-context';
import { EmailTemplate, getTemplateOrigin } from './template/email-template';
import { interpolateTemplateString } from './template/interpolate';
import { InitializedEmailPluginOptions } from './types';

/**
 * @description
 * Where the template of a rendered email came from:
 *
 * - `override`: passed to `render()` directly, e.g. an unsaved editor draft
 * - `loader:<name>`: a configured {@link EmailTemplateLoader}, e.g. a stored override
 * - `project`: the template set on the project's email definition
 * - `plugin:<package>`: a template shipped by a plugin package, see {@link definePluginEmails}
 * - `package-default`: the default template shipped with `@vendure/email`
 *
 * @docsCategory core plugins/Email
 * @docsPage EmailRenderService
 * @since 4.0.0
 */
export type EmailTemplateOrigin =
    | 'override'
    | `loader:${string}`
    | 'project'
    | `plugin:${string}`
    | 'package-default';

/**
 * @docsCategory core plugins/Email
 * @docsPage EmailRenderService
 * @since 4.0.0
 */
export interface RenderEmailInput {
    type: string;
    from: string;
    templateVars: Record<string, any>;
    languageCode?: LanguageCode | string;
    storeCode?: string;
    /** Render this template instead of resolving one. */
    template?: EmailTemplate;
    /** Unsaved text for content slots, e.g. from the Dashboard editor. Beats stored overrides. */
    contentDraft?: Record<string, string>;
    /**
     * Marks the content slots in the HTML and shows their text with `{{ variables }}`, so the
     * Dashboard can edit the text inside the preview. Not for sending.
     */
    editable?: boolean;
    /**
     * The stored text to use: `all-stores` leaves out the text of the Store, as the Dashboard
     * editor shows it while it edits the text for all Stores.
     *
     * @default 'store'
     */
    contentScope?: EmailContentScope;
}

/**
 * @docsCategory core plugins/Email
 * @docsPage EmailRenderService
 * @since 4.0.0
 */
export interface RenderedEmail {
    from: string;
    subject: string;
    html: string;
    text: string;
    templateOrigin: EmailTemplateOrigin;
    /** Where the text of each content slot came from. */
    contentOrigins: Record<string, EmailContentOrigin>;
    /**
     * Problems that did not stop the render, e.g. an extension point that extensions fill with
     * rows but that the template did not render, so that the rows are missing.
     */
    warnings: string[];
}

/**
 * @description
 * Renders an email without sending it. Used for sending, previews, the dashboard and the CLI.
 *
 * @docsCategory core plugins/Email
 * @docsPage EmailRenderService
 * @since 4.0.0
 */
@Injectable()
export class EmailRenderService {
    constructor(
        @Inject(EMAIL_OPTIONS) private readonly options: InitializedEmailPluginOptions,
        private readonly moduleRef: ModuleRef,
        @Optional() private readonly contentService?: EmailContentService,
    ) {}

    async render(ctx: RequestContext, input: RenderEmailInput): Promise<RenderedEmail> {
        const languageCode = (input.languageCode ?? ctx.languageCode) as LanguageCode;
        const storeCode = input.storeCode ?? ctx.store?.code;
        const moneyPrecision = getMoneyPrecision(
            this.moduleRef.get(ConfigService, { strict: false }).entityOptions.moneyStrategy,
        );
        const { template, origin } = input.template
            ? {
                  template: withExtensionContent(input.template, this.extensions, this.email(input.type)),
                  origin: 'override' as const,
              }
            : await this.resolveTemplate(ctx, { type: input.type, languageCode, storeCode });
        const vars = input.templateVars;
        const variableContext = { languageCode, storeCode, moneyPrecision };
        const stored = template.content
            ? await this.contentService?.getOverrides(ctx, input.type, languageCode)
            : undefined;
        const overrides = input.contentScope === 'all-stores' ? { allStores: stored?.allStores } : stored;
        const content = resolveEmailContent(template, vars, variableContext, overrides, input.contentDraft);
        const extensionRows = buildEmailExtensionRows(
            this.extensions,
            this.email(input.type),
            vars,
            variableContext,
        );
        const element = createElement(
            EmailRenderReactContext.Provider,
            { value: { type: input.type, ...variableContext } },
            createElement(
                EmailContentReactContext.Provider,
                { value: input.editable ? editableTokens(content.raw) : content.values },
                createElement(
                    EmailExtensionReactContext.Provider,
                    { value: extensionRows },
                    createElement(template.body, vars),
                ),
            ),
        );
        const rendered = await render(element);
        const multiline = new Set(
            Object.entries(template.content ?? {})
                .filter(([, slot]) => slot.multiline)
                .map(([name]) => name),
        );
        const html = input.editable ? markEditableContent(rendered, content.raw, multiline) : rendered;
        const subject = this.resolveSubject(template, vars, content.values);
        const text = template.text
            ? template.text(vars)
            : toPlainText(html, {
                  selectors: [
                      {
                          selector: `table.${EMAIL_DATA_TABLE_CLASS}`,
                          format: 'dataTable',
                          options: { maxColumnWidth: 60 },
                      },
                  ],
              });
        return {
            from: interpolateTemplateString(input.from, vars),
            subject,
            html,
            text,
            templateOrigin: origin,
            contentOrigins: content.origins,
            warnings: (extensionRows?.unrenderedExtensionPoints() ?? []).map(
                ({ extensionPoint, label, extensions }) =>
                    `The template of the "${input.type}" email does not render the extension point "${extensionPoint}" ` +
                    `(${label}), so the rows of the email extensions ${extensions.map(n => `"${n}"`).join(', ')} ` +
                    'are missing. Render it with <EmailExtensionRows /> (an extension point about the email), ' +
                    '<EmailExtensionItemRows /> for each item (a per-item extension point), useEmailExtensionRows(), or a ' +
                    'component that does, such as OrderSummary.',
            ),
        };
    }

    private resolveSubject(
        template: EmailTemplate,
        vars: Record<string, any>,
        content: Record<string, string>,
    ) {
        if (template.content?.subject) {
            return content.subject;
        }
        if (typeof template.subject === 'function') {
            return template.subject(vars);
        }
        return interpolateTemplateString(template.subject ?? '', vars);
    }

    async resolveTemplate(
        ctx: RequestContext,
        input: { type: string; languageCode: LanguageCode; storeCode?: string },
    ): Promise<{ template: EmailTemplate; origin: EmailTemplateOrigin }> {
        const injector = new Injector(this.moduleRef);
        for (const loader of this.options.templateLoaders) {
            const loaded = await loader.load(injector, ctx, input);
            if (loaded) {
                return {
                    template: withExtensionContent(loaded, this.extensions, this.email(input.type)),
                    origin: `loader:${loader.name ?? loader.constructor.name}`,
                };
            }
        }
        const definition = this.options.emails.find(e => e.type === input.type);
        if (!definition) {
            throw new Error(`No email of type "${input.type}" is configured`);
        }
        return {
            template: withExtensionContent(definition.template, this.extensions, definition),
            origin: getTemplateOrigin(definition.template),
        };
    }

    private get extensions() {
        return this.options.extensions ?? [];
    }

    /** The configured definition of the type, or only the type when there is none. */
    private email(type: string): Pick<EmailDefinition<any, any, any>, 'type' | 'extensionPoints'> {
        return this.options.emails.find(e => e.type === type) ?? { type };
    }
}

function editableTokens(raw: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.keys(raw).map(name => [name, editableSlotToken(name)]));
}

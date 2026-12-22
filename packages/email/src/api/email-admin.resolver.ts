import { Inject } from '@nestjs/common';
import { Args, Context, Mutation, Query, Resolver } from '@nestjs/graphql';
import { LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    Allow,
    Ctx,
    ForbiddenError,
    isEmailAddressLike,
    RequestContext,
    Transaction,
    UserInputError,
} from '@vendure/core';
import { Request } from 'express';
import { gql } from 'graphql-tag';

import { isDevModeOptions } from '../common';
import { EMAIL_OPTIONS } from '../constants';
import { DevOutbox, getDevOutboxDir } from '../dev/dev-outbox';
import { EmailContentScope, EmailContentService } from '../email-content.service';
import { EmailPreviewError, EmailPreviewService } from '../email-preview.service';
import { EmailRenderService } from '../email-render.service';
import { previewEmailPermission } from '../permissions';
import { listEmailVariables } from '../template/email-content';
import { InitializedEmailPluginOptions } from '../types';

export const emailAdminApiExtensions = gql`
    type EmailInfo {
        type: String!
        label: String!
        event: String!
        hasSample: Boolean!
        canSendFromOrder: Boolean!
        "Where the email definition's template comes from: package-default (built in), plugin:<package> or project. A template loader is not taken into account, unlike the templateOrigin of a preview"
        templateOrigin: String!
    }

    type EmailOverview {
        "True when the EmailPlugin runs in dev mode, so emails are written to the outbox instead of sent"
        devMode: Boolean!
        emails: [EmailInfo!]!
    }

    input EmailPreviewInput {
        type: String!
        languageCode: LanguageCode
        storeCode: String
        "Passed to the email's sample() function, e.g. { order: 'ABC123' }"
        sampleArgs: JSON
        "Unsaved text for content slots, by slot name. Shown instead of the stored text"
        content: JSON
        "Marks the editable text in the HTML and shows it with its {{ variables }}, for editing in the preview"
        editable: Boolean
        "The text to show: ALL_STORES leaves out the text of the Store. Defaults to STORE"
        scope: EmailContentScope
    }

    type EmailPreview {
        type: String!
        languageCode: String!
        "Not set in a global context of an installation with several Stores"
        storeCode: String
        recipient: String!
        from: String!
        subject: String!
        html: String!
        text: String!
        templateOrigin: String!
        "Where the text of each content slot came from: draft, store, all-stores or default"
        contentOrigins: JSON!
        "Problems that did not stop the render, e.g. an extension point with rows that the template does not render"
        warnings: [String!]!
    }

    enum EmailContentScope {
        "Text for the active Store only"
        STORE
        "Text for all Stores. A Store's own text takes precedence"
        ALL_STORES
    }

    type EmailContentField {
        name: String!
        label: String!
        multiline: Boolean!
        "The template's default text"
        defaultValue: String!
        "The text stored for this scope, or null when the slot falls back"
        value: String
        "The text used when this scope has none: the all-stores text, or the default"
        fallbackValue: String!
    }

    type EmailContentVariable {
        name: String!
        label: String!
    }

    type EmailContent {
        type: String!
        languageCode: LanguageCode!
        scope: EmailContentScope!
        fields: [EmailContentField!]!
        variables: [EmailContentVariable!]!
    }

    input UpdateEmailContentInput {
        type: String!
        languageCode: LanguageCode!
        scope: EmailContentScope!
        "Text by slot name. An empty string removes the stored text, so the slot falls back"
        content: JSON!
    }

    input SendTestEmailInput {
        type: String!
        languageCode: LanguageCode
        storeCode: String
        "Passed to the email's sample() function, e.g. { order: 'ABC123' }"
        sampleArgs: JSON
        "Unsaved text for content slots, by slot name. Sent instead of the stored text"
        content: JSON
        "The text to send: ALL_STORES leaves out the text of the Store. Defaults to STORE"
        scope: EmailContentScope
        "The only address the test email goes to"
        to: String!
    }

    type SendTestEmailResult {
        recipient: String!
    }

    type EmailOutboxEntry {
        id: String!
        sentAt: DateTime!
        status: String!
        type: String!
        recipient: String
        subject: String
        languageCode: String
        templateOrigin: String
        error: String
        html: String
        text: String
    }

    extend type Query {
        emailOverview: EmailOverview!
        "Renders an email from database data, without sending it. Needs the PreviewEmail permission"
        previewEmail(input: EmailPreviewInput!): EmailPreview!
        "Emails sent in dev mode, newest first. Empty when not in dev mode"
        emailOutbox(type: String, limit: Int): [EmailOutboxEntry!]!
        "The editable text of an email in one language, for the active Store or all Stores"
        emailContent(type: String!, languageCode: LanguageCode!, scope: EmailContentScope!): EmailContent!
    }

    extend type Mutation {
        updateEmailContent(input: UpdateEmailContentInput!): EmailContent!
        "Sends an email built from sample data, with unsaved text, to one address through the configured transport. Needs the PreviewEmail and UpdateSettings permissions"
        sendTestEmail(input: SendTestEmailInput!): SendTestEmailResult!
    }
`;

/**
 * The longest address that SMTP allows. Checked before `isEmailAddressLike()`, which throws for
 * very long input.
 */
const MAX_EMAIL_ADDRESS_LENGTH = 320;

/** The fields that `EmailPreviewInput` and `SendTestEmailInput` share. */
interface EmailPreviewArgs {
    type: string;
    languageCode?: string;
    storeCode?: string;
    sampleArgs?: Record<string, any>;
    content?: Record<string, any>;
    scope?: 'STORE' | 'ALL_STORES';
}

@Resolver()
export class EmailAdminResolver {
    private readonly outbox: DevOutbox | undefined;

    constructor(
        @Inject(EMAIL_OPTIONS) private readonly options: InitializedEmailPluginOptions,
        private readonly previewService: EmailPreviewService,
        private readonly contentService: EmailContentService,
        private readonly renderService: EmailRenderService,
    ) {
        if (isDevModeOptions(options)) {
            this.outbox = new DevOutbox(getDevOutboxDir(options.outputPath));
        }
    }

    @Query()
    @Allow(Permission.ReadSettings)
    emailOverview() {
        return { devMode: isDevModeOptions(this.options), emails: this.previewService.listEmails() };
    }

    @Query()
    @Allow(previewEmailPermission.Permission)
    async previewEmail(
        @Ctx() ctx: RequestContext,
        @Context('req') req: Request,
        @Args()
        args: { input: EmailPreviewArgs & { editable?: boolean } },
    ) {
        const { type, languageCode, storeCode, sampleArgs, content, editable, scope } = args.input;
        try {
            const result = await this.previewService.render(
                {
                    type,
                    languageCode,
                    storeCode,
                    args: toStringRecord(sampleArgs),
                    contentDraft: toStringRecord(content),
                    editable: !!editable,
                    contentScope: scope ? toScope(scope) : undefined,
                },
                req,
                ctx,
            );
            return {
                type: result.type,
                languageCode: result.languageCode,
                storeCode: result.storeCode,
                ...result.email,
            };
        } catch (e: any) {
            if (e instanceof EmailPreviewError) {
                // The stage tells the admin (or agent) where to look.
                throw new UserInputError(`[${e.stage}] ${e.message}`);
            }
            throw e;
        }
    }

    @Query()
    @Allow(Permission.ReadSettings)
    async emailOutbox(@Args() args: { type?: string; limit?: number }) {
        if (!this.outbox) {
            return [];
        }
        const entries = await this.outbox.list({ type: args.type ?? undefined, limit: args.limit ?? 50 });
        return entries.map(e => ({ ...e, error: e.error?.message }));
    }

    @Query()
    @Allow(Permission.ReadSettings)
    emailContent(
        @Ctx() ctx: RequestContext,
        @Args() args: { type: string; languageCode: LanguageCode; scope: 'STORE' | 'ALL_STORES' },
    ) {
        return this.getContent(ctx, args.type, args.languageCode, toScope(args.scope));
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateSettings)
    async updateEmailContent(
        @Ctx() ctx: RequestContext,
        @Args()
        args: {
            input: {
                type: string;
                languageCode: LanguageCode;
                scope: 'STORE' | 'ALL_STORES';
                content: Record<string, any>;
            };
        },
    ) {
        const { type, languageCode, content } = args.input;
        const scope = toScope(args.input.scope);
        // Every Store reads the text for all Stores, so only a global role may change it.
        if (
            scope === 'all-stores' &&
            !ctx.userHasPermissions([Permission.UpdateSettings], { kind: 'global' })
        ) {
            throw new ForbiddenError();
        }
        const template = await this.getTemplate(ctx, type, languageCode);
        const text: Record<string, string> = {};
        for (const [name, value] of Object.entries(content ?? {})) {
            text[name] = value == null ? '' : String(value);
        }
        await this.contentService.update(ctx, { type, languageCode, scope, content: text, template });
        return this.getContent(ctx, type, languageCode, scope);
    }

    @Mutation()
    @Allow(previewEmailPermission.Permission)
    async sendTestEmail(
        @Ctx() ctx: RequestContext,
        @Context('req') req: Request,
        @Args()
        args: { input: EmailPreviewArgs & { to: string } },
    ) {
        // @Allow() passes with any one of its permissions, so UpdateSettings is checked here, and
        // both are checked again in the Store of the email.
        if (!ctx.userHasPermissions([Permission.UpdateSettings])) {
            throw new ForbiddenError();
        }
        const { type, languageCode, storeCode, sampleArgs, content, scope } = args.input;
        const to = args.input.to?.trim() ?? '';
        if (to.length > MAX_EMAIL_ADDRESS_LENGTH || !isEmailAddressLike(to)) {
            throw new UserInputError(`"${to.slice(0, MAX_EMAIL_ADDRESS_LENGTH)}" is not an email address`);
        }
        try {
            return await this.previewService.sendTest(
                {
                    type,
                    languageCode,
                    storeCode,
                    args: toStringRecord(sampleArgs),
                    contentDraft: toStringRecord(content),
                    contentScope: scope ? toScope(scope) : undefined,
                    to,
                },
                req,
                ctx,
            );
        } catch (e: any) {
            if (e instanceof EmailPreviewError) {
                throw new UserInputError(`[${e.stage}] ${e.message}`);
            }
            throw e;
        }
    }

    private async getContent(
        ctx: RequestContext,
        type: string,
        languageCode: LanguageCode,
        scope: EmailContentScope,
    ) {
        const template = await this.getTemplate(ctx, type, languageCode);
        const stored = await this.contentService.getStored(ctx, type, languageCode, scope);
        const allStores =
            scope === 'store'
                ? await this.contentService.getStored(ctx, type, languageCode, 'all-stores')
                : {};
        return {
            type,
            languageCode,
            scope: scope === 'store' ? 'STORE' : 'ALL_STORES',
            fields: Object.entries(template.content ?? {}).map(([name, slot]) => ({
                name,
                label: slot.label,
                multiline: !!slot.multiline,
                defaultValue: slot.default,
                value: stored[name] ?? null,
                fallbackValue: allStores[name] ?? slot.default,
            })),
            variables: listEmailVariables(template),
        };
    }

    private async getTemplate(ctx: RequestContext, type: string, languageCode: LanguageCode) {
        try {
            const { template } = await this.renderService.resolveTemplate(ctx, {
                type,
                languageCode,
                storeCode: ctx.store?.code,
            });
            return template;
        } catch (e: any) {
            throw new UserInputError(String(e?.message ?? e));
        }
    }
}

function toScope(scope: 'STORE' | 'ALL_STORES'): EmailContentScope {
    return scope === 'STORE' ? 'store' : 'all-stores';
}

function toStringRecord(value: Record<string, any> | undefined): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, v] of Object.entries(value ?? {})) {
        if (v != null && v !== '') {
            result[key] = String(v);
        }
    }
    return result;
}

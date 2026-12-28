import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    ForbiddenError,
    Injector,
    RequestContext,
    RequestContextService,
    Store,
    TransactionalConnection,
} from '@vendure/core';
import { Request } from 'express';

import { EmailDefinition } from './define-email';
import { EmailContentScope } from './email-content.service';
import { EmailRenderService } from './email-render.service';
import { EmailService } from './email.service';
import { previewEmailPermission } from './permissions';
import { getTemplateOrigin } from './template/email-template';
import { EmailJobData, EventWithContext } from './types';

/**
 * @description
 * The stage at which previewing an email failed, so that the caller (often an agent) knows where to
 * look: `lookup` (unknown type), `context` (no such Store, or no Store chosen), `sample` (no sample
 * data), `filter` (the definition's or an extension's filter rejected the sample, or threw), `data`,
 * `extensions` (an {@link EmailExtension} threw), `recipient`,
 * `languageCode`, `attachments` or `metadata` (that definition function threw), `render` (the
 * template threw) or `queue`.
 *
 * @docsCategory core plugins/Email
 * @docsPage EmailPreviewService
 * @since 4.0.0
 */
export type EmailPreviewStage =
    | 'lookup'
    | 'context'
    | 'sample'
    | 'filter'
    | 'data'
    | 'extensions'
    | 'recipient'
    | 'languageCode'
    | 'attachments'
    | 'metadata'
    | 'render'
    | 'queue';

/**
 * @docsCategory core plugins/Email
 * @docsPage EmailPreviewService
 * @since 4.0.0
 */
export class EmailPreviewError extends Error {
    constructor(
        public readonly stage: EmailPreviewStage,
        message: string,
        public readonly statusCode = 422,
        public readonly cause?: unknown,
    ) {
        super(message);
    }
}

/**
 * @docsCategory core plugins/Email
 * @docsPage EmailPreviewService
 * @since 4.0.0
 */
export interface EmailPreviewInput {
    type: string;
    languageCode?: string;
    storeCode?: string;
    /** Passed to the definition's `sample()` function, e.g. `{ order: 'ABC123' }`. */
    args?: Record<string, string>;
    /** Unsaved text for content slots, shown instead of the stored text. */
    contentDraft?: Record<string, string>;
    /** Renders the email for editing in the Dashboard preview. See `RenderEmailInput.editable`. */
    editable?: boolean;
    /** The stored text to show. See `RenderEmailInput.contentScope`. */
    contentScope?: EmailContentScope;
}

/**
 * @description
 * Renders an email from database data, without sending it, using the definition's `sample()`
 * function. Used by the Dashboard's Emails page, the dev API and the `vendure email` CLI.
 *
 * @docsCategory core plugins/Email
 * @docsPage EmailPreviewService
 * @since 4.0.0
 */
@Injectable()
export class EmailPreviewService {
    constructor(
        private readonly moduleRef: ModuleRef,
        private readonly emailService: EmailService,
        private readonly renderService: EmailRenderService,
    ) {}

    listEmails() {
        return this.emailService.emails.map(e => ({
            type: e.type,
            label: e.label ?? e.type,
            event: e.event?.name,
            hasSample: !!e.sample,
            canSendFromOrder: !!e.orderSend,
            // The origin of the definition's template: a template loader is only known when rendering
            templateOrigin: getTemplateOrigin(e.template),
        }));
    }

    /**
     * @description
     * Builds the sample event, runs the definition and returns the queued job, without rendering.
     * The `req` makes asset URLs in the email absolute.
     *
     * `caller` is the context of the administrator who asks for the preview. With it, the preview
     * uses the caller's Store, and a `storeCode` must name a Store in which the caller may preview
     * emails. Without it (the dev API and the CLI) any Store can be chosen.
     */
    async prepare(input: EmailPreviewInput, req?: Request, caller?: RequestContext) {
        const definition = this.emailService.getDefinition(input.type);
        if (!definition) {
            const types = this.emailService.emails.map(e => e.type).join(', ');
            throw new EmailPreviewError(
                'lookup',
                `No email type "${input.type}". Available types: ${types}`,
                404,
            );
        }
        const args = input.args ?? {};
        const ctx = await this.runStage('context', () => this.createContext(input, req, caller));
        const event = await this.runStage('sample', () => this.buildSampleEvent(definition, ctx, args));
        const prepared = await this.emailService.prepare(definition, event, {
            languageCode: (input.languageCode as LanguageCode | undefined) || undefined,
            preview: true,
        });
        if (prepared.status === 'filtered') {
            throw new EmailPreviewError(
                'filter',
                `The filter of the "${definition.type}" email rejected the sample event, so this email would not be sent for it. Try other data with --arg.`,
            );
        }
        if (prepared.status === 'failed') {
            const message =
                prepared.stage === 'extensions'
                    ? `${errorMessage(prepared.error)} (in the "${definition.type}" email)`
                    : `The ${prepared.stage}() function of the "${definition.type}" email threw: ${errorMessage(prepared.error)}`;
            throw new EmailPreviewError(prepared.stage, message, 422, prepared.error);
        }
        return { definition, ctx, job: prepared.job, sampleArgs: args };
    }

    async render(input: EmailPreviewInput, req?: Request, caller?: RequestContext) {
        const { definition, ctx, job, sampleArgs } = await this.prepare(input, req, caller);
        const rendered = await this.runStage('render', () =>
            this.renderService.render(ctx, {
                type: job.type,
                from: job.from,
                templateVars: job.templateVars,
                languageCode: job.languageCode,
                storeCode: job.storeCode,
                contentDraft: input.contentDraft,
                editable: input.editable,
                contentScope: input.contentScope,
            }),
        );
        return {
            ok: true as const,
            type: definition.type,
            label: definition.label ?? definition.type,
            languageCode: job.languageCode,
            storeCode: job.storeCode,
            sampleArgs,
            email: {
                recipient: job.recipient,
                from: rendered.from,
                subject: rendered.subject,
                cc: job.cc,
                bcc: job.bcc,
                replyTo: job.replyTo,
                html: rendered.html,
                text: rendered.text,
                attachments: job.attachments.map(a => ({ filename: a.filename ?? undefined })),
                templateOrigin: rendered.templateOrigin,
                contentOrigins: rendered.contentOrigins,
                warnings: rendered.warnings,
            },
            templateVars: job.templateVars,
        };
    }

    /**
     * @description
     * Sends the email built from sample data to `to` only, through the job queue and the configured
     * transport, so that it can be checked in real email clients. It is rendered with the unsaved
     * text and the content scope of the input, exactly as the preview shows it. A test email has
     * "[Test]" in the subject, has no cc or bcc, adds no note to the order history, and has
     * `test: true` in its metadata, which the `EmailSendEvent` and the dev outbox entry carry.
     *
     * With a `caller`, the caller needs `UpdateSettings` in the Store of the email as well as
     * `PreviewEmail`, because a test email sends real customer and order data to any address.
     */
    async sendTest(
        input: EmailPreviewInput & { to: string },
        req?: Request,
        caller?: RequestContext,
    ): Promise<{ recipient: string }> {
        // The Store, and so the permission check in it, is only known once prepare() has built the
        // context. The preview runs the same definition functions for a caller with PreviewEmail.
        const { ctx, job } = await this.prepare(input, req, caller);
        if (
            caller &&
            !caller.userHasAllPermissions([Permission.UpdateSettings, previewEmailPermission.Permission], {
                kind: 'store',
                storeId: ctx.storeId,
            })
        ) {
            throw new ForbiddenError();
        }
        const testJob: EmailJobData = {
            ...job,
            recipient: input.to,
            cc: undefined,
            bcc: undefined,
            // Tells EmailSendEvent subscribers and the dev outbox that this is not a real send.
            metadata: { ...job.metadata, test: true },
            test: { contentDraft: input.contentDraft, contentScope: input.contentScope },
        };
        await this.runStage('queue', () => this.emailService.enqueue(testJob));
        return { recipient: input.to };
    }

    /**
     * @description
     * Renders every email (or the given types) in each language. Missing sample data, or a sample the
     * filter rejects, is reported as skipped rather than failed. The `warnings` of a rendered email,
     * such as an extension point that the template does not render, are reported without failing.
     */
    async check(input: { languageCodes?: string[]; storeCode?: string; types?: string[] }, req?: Request) {
        const languageCodes = input.languageCodes?.length ? input.languageCodes : [undefined];
        const results: any[] = [];
        for (const definition of this.emailService.emails) {
            if (input.types?.length && !input.types.includes(definition.type)) {
                continue;
            }
            for (const languageCode of languageCodes) {
                try {
                    const result = await this.render(
                        { type: definition.type, languageCode, storeCode: input.storeCode },
                        req,
                    );
                    results.push({
                        type: definition.type,
                        languageCode: result.languageCode,
                        ok: true,
                        subject: result.email.subject,
                        templateOrigin: result.email.templateOrigin,
                        ...(result.email.warnings.length ? { warnings: result.email.warnings } : {}),
                    });
                } catch (e: any) {
                    const error = toPreviewErrorBody(e);
                    // A sample() function that throws is a failure; no data is not.
                    const skipped =
                        e instanceof EmailPreviewError &&
                        !e.cause &&
                        (error.stage === 'filter' || error.stage === 'sample');
                    const { ok: _ok, ...errorFields } = error;
                    results.push({
                        type: definition.type,
                        languageCode,
                        ok: skipped,
                        skipped,
                        ...errorFields,
                    });
                }
            }
        }
        return { ok: results.every(r => r.ok), results };
    }

    private async buildSampleEvent(
        definition: EmailDefinition<any, any, any>,
        ctx: RequestContext,
        args: Record<string, string>,
    ): Promise<EventWithContext> {
        if (!definition.sample) {
            throw new EmailPreviewError(
                'sample',
                `The "${definition.type}" email has no sample() function, so it cannot be previewed.`,
            );
        }
        const event = await definition.sample({ ctx, injector: new Injector(this.moduleRef), args });
        if (!event) {
            const withArgs = Object.keys(args).length ? ' with args ' + JSON.stringify(args) : '';
            throw new EmailPreviewError(
                'sample',
                `No sample data found for "${definition.type}"${withArgs}. ` +
                    'Create matching data (e.g. place, ship or refund an order) or try other sample arguments.',
            );
        }
        return event;
    }

    private async createContext(
        input: EmailPreviewInput,
        req?: Request,
        caller?: RequestContext,
    ): Promise<RequestContext> {
        const injector = new Injector(this.moduleRef);
        // Without a language, the context has the default language of the Store's default Market.
        const languageCode = (input.languageCode as LanguageCode | undefined) || undefined;
        let storeId = caller?.store?.id;
        if (input.storeCode) {
            const store = await injector
                .get(TransactionalConnection)
                .rawConnection.getRepository(Store)
                .findOne({ where: { code: input.storeCode }, select: { id: true } });
            // The same answer for a Store that does not exist and one the caller may not see.
            const forbidden =
                caller &&
                store &&
                !caller.userHasPermissions([previewEmailPermission.Permission], {
                    kind: 'store',
                    storeId: store.id,
                });
            if (!store || forbidden) {
                throw new EmailPreviewError('context', `No Store with code "${input.storeCode}"`, 404);
            }
            storeId = store.id;
        }
        if (storeId != null) {
            return injector
                .get(RequestContextService)
                .create({ req, apiType: 'admin', store: storeId, languageCode });
        }
        // A global context has the Store when there is only one.
        const ctx = await injector.get(RequestContextService).create({ req, apiType: 'admin', languageCode });
        if (!ctx.store) {
            throw new EmailPreviewError(
                'context',
                'There are several Stores, so choose the Store to preview the email in (`--store <code>`).',
            );
        }
        return ctx;
    }

    private async runStage<T>(stage: EmailPreviewStage, fn: () => Promise<T>): Promise<T> {
        try {
            return await fn();
        } catch (e: any) {
            if (e instanceof EmailPreviewError) {
                throw e;
            }
            throw new EmailPreviewError(stage, errorMessage(e), 422, e);
        }
    }
}

export function toPreviewErrorBody(e: any) {
    const cause = e?.cause;
    return {
        ok: false as const,
        stage: e instanceof EmailPreviewError ? e.stage : 'unknown',
        error: e?.message ?? String(e),
        stack: cause?.stack ?? (e instanceof EmailPreviewError ? undefined : e?.stack),
    };
}

function errorMessage(e: unknown) {
    return e instanceof Error ? e.message : String(e);
}

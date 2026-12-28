import { z } from 'zod';

/*
 * The input and output schemas of the `vendure email` commands. The outputs are the dev API's
 * responses, so they list the fields a caller uses and keep the rest.
 */

const url = z
    .string()
    .optional()
    .describe(
        'URL of the dev mailbox (the EmailPlugin devMode `route`). Defaults to $VENDURE_MAILBOX_URL or http://localhost:3000/mailbox',
    );
const type = z.string().describe('The email type, e.g. order-confirmation');
const language = z.string().optional().describe('Language code of the email, e.g. de');
const store = z.string().optional().describe('Store code. Required when there are several Stores');
const arg = z
    .array(z.string())
    .optional()
    .describe('Arguments for the sample event, e.g. --arg order=ABC123 or --arg email=jo@example.com');

const contentOrigins = z
    .record(z.string(), z.string())
    .optional()
    .describe('Where the text of each content slot comes from: draft, store, all-stores or default');

const warnings = z
    .array(z.string())
    .optional()
    .describe(
        'Problems that did not stop the render, e.g. an extension point with rows that the template did not render',
    );

const renderedEmail = z.looseObject({
    subject: z.string(),
    from: z.string(),
    recipient: z.string(),
    templateOrigin: z.string().optional(),
    contentOrigins,
    warnings,
    htmlPath: z.string().describe('The file the HTML was written to'),
    textPath: z.string().describe('The file the plain text was written to'),
});

const outboxEntry = z.looseObject({
    id: z.string(),
    type: z.string(),
    status: z.enum(['sent', 'failed']),
    recipient: z.string(),
    subject: z.string().optional(),
    sentAt: z.string(),
});

export const list = {
    input: z.object({ url }),
    output: z.looseObject({
        emails: z.array(
            z.looseObject({
                type: z.string(),
                label: z.string(),
                event: z.string(),
                hasSample: z.boolean().describe('False when the email has no sample data to render from'),
                canSendFromOrder: z.boolean().describe('True when the Dashboard order page can send it'),
            }),
        ),
    }),
};

export const render = {
    input: z.object({
        type,
        url,
        language,
        store,
        arg,
        out: z
            .string()
            .optional()
            .describe('Directory to write the .html and .txt files to. Defaults to <tmp>/vendure-emails'),
        vars: z.boolean().default(false).describe('Include the template variables in the output'),
        preview: z
            .boolean()
            .default(false)
            .describe(
                'Return a URL that serves the rendered email from live data, and open it in the browser ' +
                    'when run in a terminal. Screenshot it at 600px and 375px wide to check the layout',
            ),
    }),
    output: z.object({
        type: z.string(),
        languageCode: z.string(),
        storeCode: z.string().nullable().optional(),
        sampleArgs: z.unknown().optional(),
        email: renderedEmail,
        previewUrl: z.string().optional(),
        templateVars: z.unknown().optional(),
    }),
};

export const send = {
    input: z.object({
        type,
        url,
        language,
        store,
        arg,
        to: z.string().optional().describe('Send to this address instead of the sample recipient'),
        wait: z
            .number()
            .min(0)
            .default(15)
            .describe('Seconds to wait for the email to reach the outbox. 0 to not wait'),
    }),
    output: z.looseObject({
        correlationId: z.string().optional(),
        entry: outboxEntry.optional().describe('The outbox entry, when the email arrived in time'),
    }),
};

export const outbox = {
    input: z.object({
        url,
        since: z.string().optional().describe('Only emails since an ISO date or a duration ago, e.g. 5m'),
        to: z.string().optional().describe('Only emails to, cc or bcc this address'),
        type: z.string().optional().describe('Only emails of this type'),
        status: z.enum(['sent', 'failed']).optional().describe('Only sent or failed emails'),
        wait: z
            .number()
            .min(0)
            .optional()
            .describe('Wait up to this many seconds for a matching email to appear'),
        limit: z.number().int().min(1).default(20).describe('Maximum number of emails'),
        id: z.string().optional().describe('Show one email, including its HTML and text'),
    }),
    output: z.looseObject({
        entries: z.array(outboxEntry).optional(),
        entry: outboxEntry.optional().describe('The email of --id, with its HTML and text'),
    }),
};

export const check = {
    input: z.object({
        url,
        language: z.string().optional().describe('Comma-separated language codes, e.g. en,de'),
        store,
        type: z.string().optional().describe('Comma-separated email types to check'),
    }),
    output: z.looseObject({
        ok: z.boolean().describe('False when any email failed to render'),
        results: z.array(
            z.looseObject({
                type: z.string(),
                languageCode: z.string().nullable().optional(),
                ok: z.boolean(),
                skipped: z.boolean().optional(),
                subject: z.string().optional(),
                stage: z.string().optional(),
                error: z.string().optional(),
                warnings,
            }),
        ),
    }),
};

export const eject = {
    input: z.object({
        type: z.string().describe('The email type, e.g. order-shipped'),
        dir: z.string().default('src/email').describe('Directory to write to'),
        force: z.boolean().default(false).describe('Overwrite existing files'),
    }),
    output: z.object({
        type: z.string(),
        source: z.string().describe('The package the email was copied from'),
        files: z.array(z.string()).describe('The files written, relative to the working directory'),
        definitionExport: z.string(),
        importPath: z.string().describe('The import path of the new definition, relative to src'),
    }),
};

export type ListOutput = z.infer<typeof list.output>;
export type RenderInput = z.infer<typeof render.input>;
export type RenderOutput = z.infer<typeof render.output>;
export type SendInput = z.infer<typeof send.input>;
export type SendOutput = z.infer<typeof send.output>;
export type OutboxInput = z.infer<typeof outbox.input>;
export type OutboxOutput = z.infer<typeof outbox.output>;
export type CheckInput = z.infer<typeof check.input>;
export type CheckOutput = z.infer<typeof check.output>;
export type EjectInput = z.infer<typeof eject.input>;
export type EjectOutput = z.infer<typeof eject.output>;

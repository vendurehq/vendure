import { CommandContext, ErrorResult, fail, failed, isErrorResult } from '@vendure/common/lib/command';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ejectTemplate } from './eject';
import { emailCliErrors } from './errors';
import type {
    CheckInput,
    CheckOutput,
    EjectInput,
    ListOutput,
    OutboxInput,
    OutboxOutput,
    RenderInput,
    RenderOutput,
    SendInput,
    SendOutput,
} from './schemas';

/*
 * The `vendure email` commands are a thin client of the EmailPlugin's dev mode API, which the
 * running Vendure server mounts at `<dev mailbox route>/api`, so they use the project's real
 * configuration, plugins and database.
 */

/** Every dev API response has a boolean `ok`. A failed one says at which stage it failed. */
type DevApiResponse = { ok: boolean; stage?: string; error?: string; stack?: string } & Record<string, any>;

export async function list(input: { url?: string }, ctx: CommandContext) {
    const result = await devApi(input, ctx, '/emails');
    return isErrorResult(result) ? result : ({ emails: result.emails } as ListOutput);
}

export async function render(input: RenderInput, ctx: CommandContext) {
    const request = toEmailRequest(input);
    const result = await devApi(input, ctx, '/render', request);
    if (isErrorResult(result)) {
        return result;
    }
    if (!result.ok) {
        return emailFailure(result);
    }
    const outDir = path.resolve(ctx.cwd, input.out ?? path.join(os.tmpdir(), 'vendure-emails'));
    await fs.mkdir(outDir, { recursive: true });
    const baseName = `${String(result.type)}.${String(result.languageCode)}`;
    const htmlPath = path.join(outDir, `${baseName}.html`);
    const textPath = path.join(outDir, `${baseName}.txt`);
    await fs.writeFile(htmlPath, result.email.html);
    await fs.writeFile(textPath, result.email.text ?? '');
    const { html: _html, ...email } = result.email;
    const previewUrl = input.preview ? previewUrlFor(input, result.languageCode, request.args) : undefined;
    // Agents get the URL in the output; a person in a terminal wants to see the email.
    if (previewUrl && ctx.ask) {
        openInBrowser(previewUrl);
    }
    const output: RenderOutput = {
        type: result.type,
        languageCode: result.languageCode,
        storeCode: result.storeCode,
        sampleArgs: result.sampleArgs,
        email: { ...email, htmlPath, textPath },
        ...(previewUrl ? { previewUrl } : {}),
        ...(input.vars ? { templateVars: result.templateVars } : {}),
    };
    return output;
}

export async function send(input: SendInput, ctx: CommandContext) {
    const result = await devApi(input, ctx, '/send', {
        ...toEmailRequest(input),
        to: input.to,
        waitMs: input.wait * 1000,
    });
    if (isErrorResult(result)) {
        return result;
    }
    if (!result.ok) {
        return emailFailure(result);
    }
    const { ok: _ok, ...output } = result;
    return output as SendOutput;
}

export async function outbox(input: OutboxInput, ctx: CommandContext) {
    if (input.id) {
        const single = await devApi(input, ctx, `/outbox/${encodeURIComponent(input.id)}`);
        if (isErrorResult(single)) {
            return single;
        }
        return single.ok ? ({ entry: single.entry } as OutboxOutput) : emailFailure(single);
    }
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries({
        since: input.since,
        to: input.to,
        type: input.type,
        status: input.status,
        limit: String(input.limit),
        waitMs: input.wait ? String(input.wait * 1000) : undefined,
    })) {
        if (value) {
            query.set(key, value);
        }
    }
    const result = await devApi(input, ctx, `/outbox?${query.toString()}`);
    if (isErrorResult(result)) {
        return result;
    }
    if (!result.ok) {
        return emailFailure(result);
    }
    // When waiting for an email, not finding one is a failure the caller should notice.
    if (input.wait && !result.entries.length) {
        return fail(emailCliErrors.notArrived, { seconds: input.wait });
    }
    return { entries: result.entries } as OutboxOutput;
}

export async function check(input: CheckInput, ctx: CommandContext) {
    const result = await devApi(input, ctx, '/check', {
        languageCodes: splitList(input.language),
        storeCode: input.store,
        types: splitList(input.type),
    });
    if (isErrorResult(result)) {
        return result;
    }
    const output = result as CheckOutput;
    return output.ok ? output : failed(output);
}

export async function eject(input: EjectInput, ctx: CommandContext) {
    try {
        return await ejectTemplate(input.type, input.dir, input.force, ctx.cwd);
    } catch (e: any) {
        return fail(emailCliErrors.ejectFailed, { error: String(e?.message ?? e) });
    }
}

function emailFailure(result: DevApiResponse): ErrorResult {
    return fail(emailCliErrors.failed, {
        stage: String(result.stage),
        error: String(result.error),
        ...(result.stack ? { stack: String(result.stack) } : {}),
    });
}

function toEmailRequest(input: { type: string; language?: string; store?: string; arg?: string[] }) {
    const args: Record<string, string> = {};
    for (const pair of input.arg ?? []) {
        const [key, ...rest] = pair.split('=');
        args[key] = rest.join('=');
    }
    return { type: input.type, languageCode: input.language, storeCode: input.store, args };
}

function mailboxUrl(input: { url?: string }) {
    return (input.url ?? process.env.VENDURE_MAILBOX_URL ?? 'http://localhost:3000/mailbox').replace(
        /\/$/,
        '',
    );
}

function previewUrlFor(input: RenderInput, languageCode: string, args: Record<string, string>) {
    const query = new URLSearchParams({ ...args, language: languageCode });
    if (input.store) {
        query.set('store', input.store);
    }
    return `${mailboxUrl(input)}/preview/${encodeURIComponent(input.type)}/html?${query.toString()}`;
}

/**
 * Calls the dev API: a GET without a body, else a POST of the body as JSON. Resolves to the
 * response, or to a coded error when the URL is not the dev API.
 */
export async function devApi(
    input: { url?: string },
    ctx: Pick<CommandContext, 'signal'>,
    pathname: string,
    body?: unknown,
): Promise<DevApiResponse | ErrorResult> {
    const baseUrl = `${mailboxUrl(input)}/api`;
    let response: Response;
    try {
        response = await fetch(baseUrl + pathname, {
            signal: ctx.signal,
            ...(body === undefined
                ? {}
                : {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify(body),
                  }),
        });
    } catch (e: any) {
        return fail(emailCliErrors.unreachable, {
            url: baseUrl,
            reason: String(e?.cause?.code ?? e?.message),
        });
    }
    const notDevApi = fail(emailCliErrors.notDevApi, { url: baseUrl + pathname, status: response.status });
    if (!(response.headers.get('content-type') ?? '').includes('application/json')) {
        return notDevApi;
    }
    const result = await response.json();
    // Anything without a boolean `ok`, such as the server's own 404 for a wrong route, means --url
    // doesn't point at the dev mailbox.
    return typeof result?.ok === 'boolean' ? (result as DevApiResponse) : notDevApi;
}

function splitList(value: string | undefined) {
    return value
        ? value
              .split(',')
              .map(v => v.trim())
              .filter(Boolean)
        : undefined;
}

function openInBrowser(url: string) {
    let command = 'xdg-open';
    let args = [url];
    if (process.platform === 'darwin') {
        command = 'open';
    } else if (process.platform === 'win32') {
        command = 'cmd';
        args = ['/c', 'start', '""', url];
    }
    try {
        const child = spawn(command, args, { detached: true, stdio: 'ignore' });
        // No browser to open, e.g. over SSH: the URL is in the output.
        child.on('error', () => undefined);
        child.unref();
    } catch {
        // Same as above.
    }
}

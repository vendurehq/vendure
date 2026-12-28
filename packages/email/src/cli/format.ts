import type { CheckOutput, EjectOutput, ListOutput, OutboxOutput, RenderOutput, SendOutput } from './schemas';

/*
 * How each `vendure email` command shows its output to a person. Under `--json` and over MCP the
 * host prints the output itself.
 */

/** One line per email for `vendure email list`. */
export function formatEmailList(emails: ListOutput['emails']): string {
    return emails
        .map(e => {
            const flags = [e.canSendFromOrder ? 'order page' : '', e.hasSample ? '' : '(no sample)'].filter(
                Boolean,
            );
            return `${e.type.padEnd(24)} ${e.label.padEnd(30)} ${e.event.padEnd(34)} ${flags.join(' ')}`.trimEnd();
        })
        .join('\n');
}

export function renderList(output: ListOutput): string {
    return formatEmailList(output.emails);
}

export function renderRender(output: RenderOutput): string {
    const { email, previewUrl } = output;
    return [
        `Subject:  ${email.subject}`,
        `From:     ${email.from}`,
        `To:       ${email.recipient}`,
        `Template: ${String(email.templateOrigin)}`,
        ...storedContentLine(email.contentOrigins),
        ...(email.warnings ?? []).map(warning => `Warning:  ${warning}`),
        `HTML:     ${email.htmlPath}`,
        `Text:     ${email.textPath}`,
        ...(previewUrl ? [`Preview:  ${previewUrl}`] : []),
    ].join('\n');
}

export function renderSend(output: SendOutput): string {
    return output.entry
        ? `Sent "${String(output.entry.subject)}" to ${output.entry.recipient} (outbox id ${output.entry.id})`
        : `Queued (correlation id ${String(output.correlationId)})`;
}

export function renderOutbox(output: OutboxOutput): string {
    if (output.entry) {
        return formatEntry(output.entry, true);
    }
    const entries = output.entries ?? [];
    return entries.length ? entries.map(e => formatEntry(e, false)).join('\n') : 'No matching emails';
}

export function renderCheck(output: CheckOutput): string {
    return output.results
        .map(r => {
            let status = 'FAIL';
            if (r.skipped) {
                status = 'SKIP';
            } else if (r.ok) {
                status = 'OK  ';
            }
            const detail = r.ok && !r.skipped ? String(r.subject) : `[${String(r.stage)}] ${String(r.error)}`;
            const warnings = (r.warnings ?? []).map(warning => `\n     Warning: ${warning}`).join('');
            return `${status} ${r.type} (${r.languageCode ?? 'default'}): ${detail}${warnings}`;
        })
        .join('\n');
}

export function renderEject(output: EjectOutput): string {
    return [
        `Wrote ${output.files.join(' and ')} (from ${output.source})`,
        '',
        `Next: in vendure-config.ts, replace ${output.definitionExport} in the EmailPlugin \`emails\` list with:`,
        `    import { ${output.definitionExport} } from '${output.importPath}';`,
    ].join('\n');
}

function storedContentLine(origins: Record<string, string> | undefined): string[] {
    const stored = Object.entries(origins ?? {}).filter(
        ([, origin]) => origin === 'store' || origin === 'all-stores',
    );
    if (!stored.length) {
        return [];
    }
    // Text stored in the Dashboard beats the template's default text, so editing the .tsx default has no effect on these.
    const slots = stored.map(([name, origin]) => `${name} (${origin})`).join(', ');
    return [`Edited:   in the Dashboard: ${slots}`];
}

type OutboxEntry = NonNullable<OutboxOutput['entry']>;

function formatEntry(entry: OutboxEntry, full: boolean) {
    const status = entry.status === 'sent' ? 'SENT  ' : 'FAILED';
    const error = entry.error ? ` (${String((entry.error as { message?: unknown }).message)})` : '';
    const head = `${entry.sentAt} ${status} ${entry.type} to ${entry.recipient}: ${entry.subject ?? ''}${error} [${entry.id}]`;
    return full && typeof entry.text === 'string' ? `${head}\n\n${entry.text}` : head;
}

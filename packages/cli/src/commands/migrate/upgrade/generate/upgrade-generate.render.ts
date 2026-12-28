import { log } from '@clack/prompts';

import type { Finding } from '../preflight.js';

import type { UpgradeGenerateOutput } from './upgrade-generate.schema.js';

/** The result of generate as lines: the files, then the findings and what to run next. */
export function formatUpgradeGenerate(output: UpgradeGenerateOutput): string[] {
    if (output.nothingToDo) {
        return ['The database has been upgraded already. Nothing to generate.'];
    }
    const lines: string[] = [];
    if (output.files.length) {
        lines.push(
            output.written
                ? `Wrote the upgrade migrations${output.rolling ? ' of a rolling deployment' : ''}:`
                : 'The upgrade migrations are in the folder already, so nothing was written:',
            ...output.files.map(file => `  ${file}`),
        );
    } else {
        lines.push('No migration was written: the checks found problems to fix first.');
    }
    lines.push(...output.findings.filter(f => f.severity !== 'info').flatMap(formatFinding));
    if (output.next) {
        lines.push(
            `Next: ${output.next.description}${output.next.path ? ` (vendure ${output.next.path.join(' ')})` : ''}`,
        );
    }
    return lines;
}

function formatFinding(finding: Finding): string[] {
    return [
        `  [${finding.severity}] ${finding.code}: ${finding.message}`,
        ...(finding.fix ? [`    Fix: ${finding.fix.description}`] : []),
    ];
}

export function render(output: UpgradeGenerateOutput): void {
    (output.files.length || output.nothingToDo ? log.info : log.warn)(
        formatUpgradeGenerate(output).join('\n'),
    );
}

/** An open decision stops the migrations being written: the findings say which. */
export const renderIncomplete = render;

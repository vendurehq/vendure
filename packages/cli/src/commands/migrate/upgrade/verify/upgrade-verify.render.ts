import { log } from '@clack/prompts';

import type { Finding } from '../preflight.js';

import type { UpgradeVerifyOutput } from './upgrade-verify.schema.js';

const PHASES: Record<UpgradeVerifyOutput['phase'], string> = {
    'in-progress': 'The upgrade has started. Part of it has not run yet.',
    'finish-pending': 'The upgrade has run. The v3 tables are left until every v3 server has stopped.',
    migrated: 'The upgrade has run.',
};

/** The verification as lines: the phase, the counts, then the findings. */
export function formatUpgradeVerify(output: UpgradeVerifyOutput): string[] {
    const db = output.database;
    const lines = [
        `Database: ${[db.type, db.host, db.database, db.schema && `schema ${db.schema}`].filter(Boolean).join(', ')}`,
        PHASES[output.phase],
    ];
    if (output.counts) {
        lines.push('Counts:', ...Object.entries(output.counts).map(([name, n]) => `  ${name}: ${n}`));
    }
    if (output.comparison) {
        lines.push(
            output.comparison.matches
                ? `The counts match the preview of ${output.comparison.file}.`
                : `The counts differ from the preview of ${output.comparison.file}.`,
        );
    }
    const blocking = output.findings.filter(f => f.severity === 'blocker');
    lines.push(
        blocking.length
            ? `${blocking.length} problem${blocking.length === 1 ? '' : 's'} to fix:`
            : 'Nothing blocks the upgrade.',
        ...output.findings.flatMap(formatFinding),
    );
    return lines;
}

function formatFinding(finding: Finding): string[] {
    return [
        `  [${finding.severity}] ${finding.code}: ${finding.message}`,
        ...(finding.fix ? [`    Fix: ${finding.fix.description}`] : []),
        ...(finding.docs ? [`    See ${finding.docs}`] : []),
    ];
}

export function render(output: UpgradeVerifyOutput): void {
    const blocked = output.findings.some(f => f.severity === 'blocker');
    (blocked ? log.warn : log.info)(formatUpgradeVerify(output).join('\n'));
}

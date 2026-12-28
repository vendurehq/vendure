import { log } from '@clack/prompts';

import type { UpgradeFinishOutput } from './upgrade-finish.schema.js';

/** The result of finish as lines: what ran, what the removal did not apply, then the findings. */
export function formatUpgradeFinish(output: UpgradeFinishOutput): string[] {
    if (output.nothingToDo) {
        return ['The v3 tables have been removed already. Nothing to do.'];
    }
    const lines: string[] = [];
    if (output.migrationsRan.length) {
        lines.push(
            `Ran ${output.migrationsRan.join(', ')}${output.migrationFile ? ` (${output.migrationFile})` : ''}.`,
        );
    } else {
        lines.push('Nothing ran: the checks found problems to fix first.');
    }
    if (output.notApplied.length) {
        lines.push('Not applied and kept:', ...output.notApplied.map(w => `  ${w.replace(/\n/g, '\n  ')}`));
    }
    if (output.legacyTables.length) {
        lines.push(`v3 tables left: ${output.legacyTables.join(', ')}`);
    }
    lines.push(
        ...output.findings.flatMap(f => [
            `  [${f.severity}] ${f.code}: ${f.message}`,
            ...(f.fix ? [`    Fix: ${f.fix.description}`] : []),
        ]),
    );
    return lines;
}

export function render(output: UpgradeFinishOutput): void {
    const ok =
        output.nothingToDo ||
        (output.phase === 'migrated' && !output.findings.some(f => f.severity === 'blocker'));
    (ok ? log.info : log.warn)(formatUpgradeFinish(output).join('\n'));
}

import { log } from '@clack/prompts';

import type { UpgradeRunOutput } from './upgrade-run.schema.js';

/** The result of run as lines: what was written and ran, then what to run next. */
export function formatUpgradeRun(output: UpgradeRunOutput): string[] {
    const lines: string[] = [];
    if (output.nothingToDo) {
        lines.push('No upgrade migration is left to run. Nothing to do.');
    }
    if (output.generated.length) {
        lines.push('Wrote the upgrade migrations:', ...output.generated.map(file => `  ${file}`));
    }
    if (output.regenerated) {
        lines.push(
            `Wrote ${output.regenerated.file} again from the database, with the ${output.regenerated.statements} ` +
                `statements that had not run. The earlier file is ${output.regenerated.original}.`,
        );
    }
    if (output.migrationsRan.length) {
        lines.push('Ran:', ...output.migrationsRan.map(name => `  ${name}`));
    }
    const warnings = output.log.filter(line => line.level === 'warn');
    if (warnings.length) {
        lines.push('Warnings:', ...warnings.map(w => `  ${w.message.replace(/\n/g, '\n  ')}`));
    }
    lines.push(
        ...output.findings
            .filter(f => f.severity !== 'info')
            .flatMap(f => [
                `  [${f.severity}] ${f.code}: ${f.message}`,
                ...(f.fix ? [`    Fix: ${f.fix.description}`] : []),
            ]),
    );
    if (
        !output.nothingToDo &&
        !output.migrationsRan.length &&
        output.findings.some(f => f.severity === 'blocker')
    ) {
        lines.push('Nothing ran: the checks found problems to fix first.');
    }
    lines.push(
        ...output.next.map(
            fix => `Next: ${fix.description}${fix.path ? ` (vendure ${fix.path.join(' ')})` : ''}`,
        ),
    );
    return lines;
}

export function render(output: UpgradeRunOutput): void {
    const blocked = output.findings.some(f => f.severity === 'blocker');
    (blocked ? log.warn : log.info)(formatUpgradeRun(output).join('\n'));
}

/** An open decision, or the consent to write the schema migration again, stops the run. */
export const renderIncomplete = render;

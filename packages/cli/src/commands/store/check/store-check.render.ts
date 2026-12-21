import pc from 'picocolors';

import { StoreCheckFinding, StoreCheckOutput } from './store-check.schema.js';

/**
 * One block per finding: its severity, code and message, then each fix with the admin tool call
 * that makes it, when one does.
 */
export function render(report: StoreCheckOutput): string {
    const errors = report.findings.filter(f => f.severity === 'ERROR').length;
    const warnings = report.findings.length - errors;
    const summary = report.ready
        ? pc.green(`The store can take orders.${warnings ? ` ${count(warnings, 'warning')}.` : ''}`)
        : pc.red(
              `The store cannot take orders: ${count(errors, 'error')}` +
                  `${warnings ? `, ${count(warnings, 'warning')}` : ''}.`,
          );
    const blocks = report.findings.map(renderFinding);
    return [...blocks, summary].join('\n\n');
}

function renderFinding(finding: StoreCheckFinding): string {
    const label = finding.severity === 'ERROR' ? pc.red('error') : pc.yellow('warning');
    const lines = [`${label} ${pc.dim(finding.code)}`, `  ${finding.message}`];
    for (const fix of finding.fixes) {
        lines.push(`  ${pc.cyan('fix')} ${fix.description}`);
        lines.push(`      ${(fix.path ?? [fix.id]).join(' ')} ${JSON.stringify(fix.input)}`);
    }
    return lines.join('\n');
}

function count(n: number, noun: string): string {
    return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

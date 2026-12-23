import { log } from '@clack/prompts';

import { formatDetachedRows } from '../preview/upgrade-preview.render.js';
import { formatUpgradeVerify } from '../verify/upgrade-verify.render.js';

import type { UpgradeRehearseOutput } from './upgrade-rehearse.schema.js';

/** The lines that say how long the order pricing backfill takes, estimated and measured. */
function formatOrderPricing(orderPricing: NonNullable<UpgradeRehearseOutput['orderPricing']>): string[] {
    const { orders, estimate, measured } = orderPricing;
    const rows = formatDetachedRows(orderPricing);
    const detached = rows ? ` and the rows of no order (${rows})` : '';
    const per1000 = (value: { secondsPer1000Orders: number | null }) =>
        value.secondsPer1000Orders === null ? '' : `, ${value.secondsPer1000Orders} s per 1,000 orders`;
    return [
        `Order pricing backfill, ${orders} orders${detached}:`,
        estimate
            ? `  estimated: ${estimate.seconds} s${per1000(estimate)} (a sample of ${estimate.sampleOrders} orders, on ${estimate.workers} workers)`
            : '  estimated: not available',
        measured ? `  measured: ${measured.seconds} s${per1000(measured)}` : '  measured: it did not run',
    ];
}

/** The result of the rehearsal as lines: what ran, the backfill times, then what verify found. */
export function formatUpgradeRehearse(output: UpgradeRehearseOutput): string[] {
    const db = output.database;
    const lines = [
        `Rehearsed on the copy: ${[db.type, db.host, db.database, db.schema && `schema ${db.schema}`].filter(Boolean).join(', ')}`,
    ];
    if (output.generated.length) {
        lines.push('Wrote the upgrade migrations:', ...output.generated.map(file => `  ${file}`));
    }
    if (output.migrationSeconds.length) {
        lines.push('Ran:', ...output.migrationSeconds.map(m => `  ${m.migration}: ${m.seconds} s`));
    }
    if (output.finish?.migrationsRan.length) {
        lines.push(`Ran the removal of the v3 tables: ${output.finish.migrationsRan.join(', ')}`);
    }
    if (output.orderPricing) {
        lines.push(...formatOrderPricing(output.orderPricing));
    }
    const warnings = output.log.filter(line => line.level === 'warn');
    if (warnings.length) {
        lines.push('Warnings:', ...warnings.map(w => `  ${w.message.replace(/\n/g, '\n  ')}`));
    }
    if (output.verify) {
        lines.push(
            ...formatUpgradeVerify({
                ...output.verify,
                database: output.database,
                findings: output.findings,
            }),
        );
    } else {
        lines.push(
            ...output.findings
                .filter(f => f.severity !== 'info')
                .flatMap(f => [
                    `  [${f.severity}] ${f.code}: ${f.message}`,
                    ...(f.fix ? [`    Fix: ${f.fix.description}`] : []),
                ]),
        );
        if (!output.migrationsRan.length && output.findings.some(f => f.severity === 'blocker')) {
            lines.push('Nothing ran: the checks found problems to fix first.');
        }
    }
    return lines;
}

export function render(output: UpgradeRehearseOutput): void {
    const blocked = output.findings.some(f => f.severity === 'blocker');
    (blocked ? log.warn : log.info)(formatUpgradeRehearse(output).join('\n'));
}

/** An open decision stops the rehearsal before anything runs. */
export const renderIncomplete = render;

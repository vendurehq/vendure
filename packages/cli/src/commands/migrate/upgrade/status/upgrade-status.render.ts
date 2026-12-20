import { log } from '@clack/prompts';

import { formatPluginEntities } from '../plugin-entities.js';
import type { Finding } from '../preflight.js';

import type { UpgradeStatusOutput } from './upgrade-status.schema.js';

const PHASES: Record<UpgradeStatusOutput['phase'], string> = {
    empty: 'The database has no Vendure tables. There is nothing to upgrade.',
    v3: 'The database is on v3. The upgrade has not started.',
    prepared:
        'The database is on v3. The upgrade steps of the plugins that come before the schema have run. ' +
        'The other upgrade migrations are generated next.',
    'in-progress': 'The upgrade has started. Part of it has not run yet.',
    'finish-pending': 'The upgrade has run. The v3 tables are left until every v3 server has stopped.',
    migrated: 'The database is on v4. Nothing to do.',
};

const STATES = { done: 'done', pending: 'not run', 'not-applicable': 'not needed' } as const;

/** The status as lines: the phase, the steps, the findings, then what to run next. */
export function formatUpgradeStatus(output: UpgradeStatusOutput): string[] {
    const db = output.database;
    const lines = [
        `Database: ${[db.type, db.host, db.database, db.schema && `schema ${db.schema}`].filter(Boolean).join(', ')}`,
        PHASES[output.phase],
    ];
    if (output.steps.length) {
        lines.push('Steps:', ...output.steps.map(s => `  ${s.step}: ${STATES[s.state]}`));
    }
    if (output.upgradeSteps.length) {
        lines.push(
            'Upgrade steps of the plugins:',
            ...output.upgradeSteps.map(
                s => `  ${s.phase}: ${s.package} ${s.export}${s.description ? ` (${s.description})` : ''}`,
            ),
        );
    }
    lines.push(...formatPluginEntities(output.pluginEntities));
    if (output.pendingMigrations?.length) {
        lines.push('Migrations not run yet:', ...output.pendingMigrations.map(m => `  ${m}`));
    }
    if (output.findings.length) {
        lines.push('Checks:', ...output.findings.flatMap(formatFinding));
    }
    lines.push(
        output.decisions.exists
            ? `Decisions: ${output.decisions.file}`
            : `Decisions: none yet (${output.decisions.file} does not exist)`,
    );
    if (output.next) {
        const command = output.next.path ? ` ("vendure ${output.next.path.join(' ')}")` : '';
        lines.push(`Next: ${output.next.description}${command}`);
    }
    return lines;
}

function formatFinding(finding: Finding): string[] {
    return [
        `  [${finding.severity}] ${finding.code}: ${finding.message}`,
        ...(finding.fix ? [`    Fix: ${finding.fix.description}`] : []),
        ...(finding.docs ? [`    See ${finding.docs}`] : []),
    ];
}

export function render(output: UpgradeStatusOutput): void {
    const blocked = output.findings.some(f => f.severity === 'blocker');
    (blocked ? log.warn : log.info)(formatUpgradeStatus(output).join('\n'));
}

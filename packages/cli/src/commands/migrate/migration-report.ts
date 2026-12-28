import { MigrationDiagnostic } from '@vendure/core';

export interface MigrationReport {
    /** A one-line summary. */
    summary: string;
    /** The diagnostics, rendered. Empty when there are none. */
    details: string;
    /** True when a diagnostic was reported, so the caller can pick a warning channel. */
    hasWarnings: boolean;
}

/**
 * Builds what `vendure migrate run` prints for a person: a one-line summary, and the diagnostics.
 * A run whose migration patterns matched no file has already failed, so it never gets here.
 */
export function buildMigrationReport(
    migrationsRan: string[],
    diagnostics: MigrationDiagnostic[],
): MigrationReport {
    const summary = migrationsRan.length
        ? `Successfully ran ${migrationsRan.length} migration${migrationsRan.length === 1 ? '' : 's'}`
        : 'No pending migrations found';

    const details = diagnostics.map(render).join('\n\n');
    return {
        summary,
        details,
        hasWarnings: diagnostics.length > 0,
    };
}

/**
 * A schema drift list can be the entire schema, which is more than a terminal should be asked to
 * render. Callers of `runMigrations()` still receive every line on the diagnostic.
 */
const maxRenderedLines = 11;

function render(diagnostic: MigrationDiagnostic): string {
    const shown = diagnostic.lines.slice(0, maxRenderedLines);
    const remaining = diagnostic.lines.length - shown.length;
    return [...shown, ...(remaining ? [` ...and ${remaining} more`] : [])].join('\n');
}

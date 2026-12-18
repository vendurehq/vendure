import { MigrationDiagnostic } from '@vendure/core';
import { describe, expect, it } from 'vitest';

import { buildMigrationReport } from './migration-report.js';

const outOfSync: MigrationDiagnostic = {
    code: 'schema-out-of-sync',
    lines: [
        'Your database schema does not match your current configuration.',
        ' - ALTER TABLE `product` ADD `foo` varchar(255)',
    ],
};

describe('buildMigrationReport()', () => {
    it('reports the number of migrations that ran', () => {
        const report = buildMigrationReport(['1700000000000-first', '1700000000001-second'], []);

        expect(report.summary).toBe('Successfully ran 2 migrations');
        expect(report.details).toBe('');
        expect(report.hasWarnings).toBe(false);
    });

    it('reports no pending migrations when nothing ran and nothing was diagnosed', () => {
        const report = buildMigrationReport([], []);

        expect(report.summary).toBe('No pending migrations found');
        expect(report.hasWarnings).toBe(false);
    });

    it('appends the schema drift warning to the summary', () => {
        const report = buildMigrationReport(['1700000000000-first'], [outOfSync]);

        expect(report.summary).toBe('Successfully ran 1 migration');
        expect(report.details).toContain('does not match your current configuration');
        expect(report.details).toContain('ALTER TABLE `product` ADD `foo` varchar(255)');
        expect(report.hasWarnings).toBe(true);
    });

    // The drift list can be the whole schema, which is more than a terminal should render
    it('caps the rendered lines', () => {
        const lines = Array.from({ length: 25 }, (_, i) => ` - CREATE TABLE \`t${i}\` (id int)`);
        const report = buildMigrationReport([], [{ code: 'schema-out-of-sync', lines }]);

        expect(report.details).toContain('CREATE TABLE `t10` (id int)');
        expect(report.details).not.toContain('CREATE TABLE `t11` (id int)');
        expect(report.details).toContain('...and 14 more');
    });

    it('renders every diagnostic', () => {
        const otherDrift: MigrationDiagnostic = {
            code: 'schema-out-of-sync',
            lines: [' - DROP TABLE `bar`'],
        };
        const report = buildMigrationReport([], [outOfSync, otherDrift]);

        expect(report.details).toContain('does not match your current configuration');
        expect(report.details).toContain('DROP TABLE `bar`');
    });
});

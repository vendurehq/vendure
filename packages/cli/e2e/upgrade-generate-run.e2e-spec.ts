/* eslint-disable @typescript-eslint/no-non-null-assertion */
/**
 * E2E tests of `vendure migrate upgrade generate` and `run`, on databases that real Vendure 3
 * releases wrote (tools/e2e/v3-fixtures), of the database type of `DB`. The built CLI runs in a
 * process of its own, in a v4 project whose `@vendure/core` is the repository's, as a user runs
 * it. The full upgrade runs on each release of `FULL_UPGRADE_MINORS`. With
 * `UPGRADE_E2E_VARIANTS=true` (the v3 upgrade e2e workflow), it also runs on the variants of the
 * fixture shop: UUID ids, a Postgres schema other than `public`, and an `entityPrefix`. The other
 * tests of `generate` and `run` are in upgrade-rolling.e2e-spec.ts and upgrade-resume.e2e-spec.ts,
 * so that they run in parallel.
 */
import { V3_FIXTURE_BUILD_TIMEOUT_MS, v3FixtureVariantsOf } from '@tools/e2e/v3-fixtures';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    createUpgradeProject,
    DB,
    partsOf,
    RUN_TIMEOUT_MS,
    UPGRADE_PARTS,
    UpgradeProject,
} from './upgrade-project.js';
import { tablePath, TableSnapshot } from './upgrade-test-utils.js';

/**
 * The releases of the full upgrade: each one on SQLite and Postgres, and the releases with the
 * newest schema on MySQL and MariaDB, whose runs take longest.
 */
const FULL_UPGRADE_MINORS = DB === 'sqlite' || DB === 'postgres' ? ['3.7', '3.8', '3.9'] : ['3.8', '3.9'];
/**
 * The variants of the fixture shop whose full upgrade runs: only in the v3 upgrade e2e workflow
 * (`UPGRADE_E2E_VARIANTS=true`), which runs every database, so that a pull request's SQLite run
 * stays short.
 */
const VARIANTS = process.env.UPGRADE_E2E_VARIANTS === 'true' ? v3FixtureVariantsOf(DB) : [];

/**
 * Deletes every Order of the database, as a loss of rows in the upgrade would. Returns the number
 * of Orders deleted.
 */
function deleteOrders(project: UpgradeProject): Promise<number> {
    return project.query(async dataSource => {
        const table = tablePath(dataSource, 'order');
        const [{ n }] = await dataSource.query(
            `SELECT COUNT(*) AS ${dataSource.driver.escape('n')} FROM ${table}`,
        );
        const queryRunner = dataSource.createQueryRunner();
        try {
            if (DB === 'postgres') {
                await queryRunner.query(`TRUNCATE TABLE ${table} CASCADE`);
            } else if (DB === 'sqlite') {
                await queryRunner.query('PRAGMA foreign_keys = OFF');
                await queryRunner.query(`DELETE FROM ${table}`);
            } else {
                await queryRunner.query('SET FOREIGN_KEY_CHECKS = 0');
                await queryRunner.query(`DELETE FROM ${table}`);
                await queryRunner.query('SET FOREIGN_KEY_CHECKS = 1');
            }
        } finally {
            await queryRunner.release();
        }
        return Number(n);
    });
}

describe(`vendure migrate upgrade generate and run (${DB})`, () => {
    describe.each(FULL_UPGRADE_MINORS)('a full upgrade of a Vendure %s database', minor => {
        let project: UpgradeProject;
        let upgraded: TableSnapshot;

        beforeAll(async () => {
            project = await createUpgradeProject(`full-${minor}`, { minor });
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        }, RUN_TIMEOUT_MS);

        it(
            'generate writes the upgrade migrations, and lists them when run again',
            () => {
                const generated = project.cli(['migrate', 'upgrade', 'generate']);

                expect(generated.exitCode, generated.envelope.error?.message).toBe(0);
                expect(generated.envelope.output).toMatchObject({
                    phase: 'v3',
                    written: true,
                    rolling: false,
                });
                const files = generated.envelope.output.files.map((f: string) => path.basename(f));
                expect(files.map((f: string) => f.replace(/^\d+-v4-upgrade-|\.ts$/g, ''))).toEqual(
                    UPGRADE_PARTS,
                );

                const again = project.cli(['migrate', 'upgrade', 'generate']);

                expect(again.envelope.output).toMatchObject({
                    written: false,
                    files: generated.envelope.output.files,
                });
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run asks for the backup and run consents before it changes anything',
            async () => {
                const first = project.cli(['migrate', 'upgrade', 'run']);

                expect(first.envelope.status).toBe('incomplete');
                expect(first.envelope.needs?.map(need => need.consent)).toEqual(['backup', 'runUpgrade']);
                expect(await project.executedMigrations()).toEqual(project.fixture.manifest.migrations);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'preview saves the counts that the upgrade is expected to produce, and changes nothing',
            async () => {
                const before = await project.snapshot();
                const previewed = project.cli(['migrate', 'upgrade', 'preview', '--out', 'preview.json']);

                expect(previewed.exitCode, previewed.envelope.error?.message).toBe(0);
                expect(fs.existsSync(path.join(project.dir, 'preview.json'))).toBe(true);

                // The paths of --out are relative to where the CLI started, not to the project.
                const parent = path.dirname(project.dir);
                const name = path.basename(project.dir);
                const fromParent = project.cli(
                    ['migrate', 'upgrade', 'preview', '--project', name, '--out', `${name}/again.json`],
                    {},
                    parent,
                );
                expect(fromParent.exitCode, fromParent.envelope.error?.message).toBe(0);
                expect(fs.existsSync(path.join(project.dir, 'again.json'))).toBe(true);
                expect(fs.existsSync(path.join(project.dir, name))).toBe(false);
                expect(await project.snapshot()).toEqual(before);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run takes the database to v4, and reports each migration',
            () => {
                const ran = project.cliWithConsents(['migrate', 'upgrade', 'run']);

                expect(ran.exitCode, ran.envelope.error?.message).toBe(0);
                expect(ran.envelope.output).toMatchObject({
                    phase: 'migrated',
                    nothingToDo: false,
                    generated: [],
                });
                expect(partsOf(ran.envelope.output.migrationsRan)).toEqual(UPGRADE_PARTS);
                expect(ran.envelope.output.next.map((fix: { path: string[] }) => fix.path)).toEqual([
                    ['migrate', 'upgrade', 'verify'],
                ]);
                expect(ran.stderr).toContain('"type":"progress","message":"Ran V4Upgrade3Data');
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'verify finds the upgrade complete',
            () => {
                project.expectVerified('migrated');
            },
            RUN_TIMEOUT_MS,
        );

        // The path of --compare is relative to where the CLI started, not to the project.
        it(
            'verify --compare takes its path from the folder above the project',
            () => {
                const parent = path.dirname(project.dir);
                const name = path.basename(project.dir);

                const verified = project.cli(
                    ['migrate', 'upgrade', 'verify', '--project', name, '--compare', `${name}/preview.json`],
                    {},
                    parent,
                );
                expect(verified.exitCode, JSON.stringify(verified.envelope.output?.findings)).toBe(0);
                expect(verified.envelope.output.comparison).toMatchObject({ matches: true });
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'verify --compare passes on a correct upgrade',
            () => {
                const verified = project.cli(['migrate', 'upgrade', 'verify', '--compare', 'preview.json']);

                expect(verified.exitCode, JSON.stringify(verified.envelope.output?.findings)).toBe(0);
                expect(verified.envelope.output.comparison).toMatchObject({
                    matches: true,
                    differences: [],
                });
                const codes = verified.envelope.output.findings.map((f: { code: string }) => f.code);
                expect(codes).not.toContain('counts-differ');
                expect(codes).not.toContain('counts-lost');
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run and generate do nothing on the upgraded database',
            async () => {
                const files = project.files();
                upgraded = await project.snapshot();

                const ran = project.cli(['migrate', 'upgrade', 'run']);
                expect(ran.exitCode).toBe(0);
                expect(ran.envelope.needs).toBeUndefined();
                expect(ran.envelope.output).toMatchObject({ nothingToDo: true, migrationsRan: [] });

                const generated = project.cli(['migrate', 'upgrade', 'generate']);
                expect(generated.envelope.output).toMatchObject({ nothingToDo: true, files: [] });
                expect(project.files()).toEqual(files);
                expect(await project.snapshot()).toEqual(upgraded);
            },
            RUN_TIMEOUT_MS,
        );

        // The down() of each upgrade migration: the constraints of the order pricing columns are
        // reverted, the backfill only loses its record (it overwrote v3 values, so its down() does
        // nothing), and the files of the Channels refuse, as their data cannot be migrated back
        it(
            'migrate revert makes the order pricing columns nullable again, and removes the record of the backfill',
            async () => {
                for (const part of ['order-pricing-constraints', 'order-pricing-backfill']) {
                    const reverted = project.cliWithConsents(['migrate', 'revert']);

                    expect(reverted.exitCode, reverted.envelope.error?.message).toBe(0);
                    expect(reverted.envelope.output.reverted).toBe(true);
                    expect(partsOf([reverted.envelope.output.migration])).toEqual([part]);
                }
                // The order line columns that the constraints made NOT NULL are nullable again, and
                // on 3.9 the quote columns that they dropped come back, empty
                const before = upgraded.order_line.columns;
                const after = (await project.snapshot()).order_line.columns;
                const changed = after.filter(column => !before.includes(column));
                expect(changed.every(column => column.endsWith(' null'))).toBe(true);
                const madeNullable = changed.filter(column => before.includes(column.replace(/ null$/, '')));
                expect(madeNullable.length).toBeGreaterThan(0);
                expect(madeNullable.map(column => column.replace(/ null$/, ''))).toEqual(
                    before.filter(column => !after.includes(column)),
                );
                const restored = changed.filter(column => !madeNullable.includes(column));
                expect(restored.map(column => column.split(' ')[0])).toEqual(
                    minor === '3.9' ? ['quotedLinePrice', 'quotedQuantity'] : [],
                );
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'migrate revert refuses to revert the upgrade of the Channels',
            async () => {
                const refused = project.cliWithConsents(['migrate', 'revert']);

                expect(refused.exitCode).toBe(1);
                expect(refused.envelope.error).toMatchObject({ code: 'migrate.revert-failed' });
                expect(refused.envelope.error!.message).toContain('Restore the backup');
                expect(partsOf((await project.executedMigrations()).filter(n => n.startsWith('V4')))).toEqual(
                    UPGRADE_PARTS.slice(0, -2),
                );
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run applies the reverted migrations again',
            async () => {
                const ran = project.cliWithConsents(['migrate', 'upgrade', 'run']);

                expect(ran.exitCode, ran.envelope.error?.message).toBe(0);
                expect(partsOf(ran.envelope.output.migrationsRan)).toEqual(UPGRADE_PARTS.slice(-2));
                expect(await project.snapshot()).toEqual(upgraded);
                project.expectVerified('migrated');
                // The second backfill changed no count of the preview
                const compared = project.cli(['migrate', 'upgrade', 'verify', '--compare', 'preview.json']);
                expect(compared.exitCode, JSON.stringify(compared.envelope.output?.findings)).toBe(0);
                expect(compared.envelope.output.comparison).toMatchObject({ matches: true, differences: [] });
            },
            RUN_TIMEOUT_MS,
        );

        // Keep this test last: it deletes the Orders of the upgraded database
        it(
            'verify --compare fails when rows are missing',
            async () => {
                const orders = await deleteOrders(project);
                expect(orders).toBeGreaterThan(0);
                const lost = project.cli(['migrate', 'upgrade', 'verify', '--compare', 'preview.json']);

                expect(lost.exitCode).toBe(1);
                const finding = lost.envelope.output.findings.find(
                    (f: { code: string }) => f.code === 'counts-lost',
                );
                expect(finding).toMatchObject({ severity: 'blocker' });
                expect(finding.message).toMatch(
                    /channels\.after\.ordersByStore\.\S+ \d+ in the preview, none now/,
                );
            },
            RUN_TIMEOUT_MS,
        );
    });

    /**
     * A v3 shop with UUID ids, its tables in a Postgres schema other than `public`, or with an
     * `entityPrefix`: the upgrade must find and change its tables as it does those of the base
     * fixture.
     */
    describe.each(VARIANTS)('a full upgrade of the %s variant', variant => {
        let project: UpgradeProject;

        beforeAll(async () => {
            project = await createUpgradeProject(`variant-${variant}`, { variant });
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        }, RUN_TIMEOUT_MS);

        it(
            'generate and run take the database to v4',
            () => {
                const previewed = project.cli(['migrate', 'upgrade', 'preview', '--out', 'preview.json']);
                expect(previewed.exitCode, previewed.envelope.error?.message).toBe(0);

                const generated = project.cli(['migrate', 'upgrade', 'generate']);
                expect(generated.exitCode, generated.envelope.error?.message).toBe(0);
                // Each id column that the upgrade converts is matched, none is dropped and added again
                expect(generated.envelope.output.findings.map((f: { code: string }) => f.code)).not.toContain(
                    'id-column-recreated',
                );

                const ran = project.cliWithConsents(['migrate', 'upgrade', 'run']);
                expect(ran.exitCode, ran.envelope.error?.message).toBe(0);
                expect(ran.envelope.output.phase).toBe('migrated');
                expect(partsOf(ran.envelope.output.migrationsRan)).toEqual(UPGRADE_PARTS);
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'verify finds the upgrade complete, with the counts of the preview',
            () => {
                project.expectVerified('migrated');
                const compared = project.cli(['migrate', 'upgrade', 'verify', '--compare', 'preview.json']);
                expect(compared.exitCode, JSON.stringify(compared.envelope.output?.findings)).toBe(0);
                expect(compared.envelope.output.comparison).toMatchObject({ matches: true, differences: [] });
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'run and generate do nothing on the upgraded database',
            async () => {
                const files = project.files();
                const upgraded = await project.snapshot();

                const ran = project.cli(['migrate', 'upgrade', 'run']);
                expect(ran.exitCode, ran.envelope.error?.message).toBe(0);
                expect(ran.envelope.output).toMatchObject({ nothingToDo: true, migrationsRan: [] });

                const generated = project.cli(['migrate', 'upgrade', 'generate']);
                expect(generated.envelope.output).toMatchObject({ nothingToDo: true, files: [] });
                expect(project.files()).toEqual(files);
                expect(await project.snapshot()).toEqual(upgraded);
            },
            RUN_TIMEOUT_MS,
        );
    });
});

/**
 * E2E tests of an upgrade that stops part way and runs again, on databases that a real Vendure 3.8
 * release wrote (tools/e2e/v3-fixtures), of the database type of `DB`. The built CLI runs in a
 * process of its own. The tests kill that process inside and between the upgrade migrations with
 * the fault hook of `runMigrations()` (`VENDURE_UPGRADE_FAULT`), and run it again.
 */
import { V3_FIXTURE_BUILD_TIMEOUT_MS } from '@tools/e2e/v3-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    createUpgradeProject,
    DB,
    partsOf,
    RUN_TIMEOUT_MS,
    UPGRADE_PARTS,
    UpgradeProject,
} from './upgrade-project.js';
import { TableSnapshot } from './upgrade-test-utils.js';

const isServer = DB !== 'sqlite';

describe(`vendure migrate upgrade run, resumed after a failure (${DB})`, () => {
    /**
     * A kill inside each kind of upgrade migration, after some of its statements: the schema
     * migrations, the data migrations and the order pricing backfill, which runs without a
     * transaction. A kill after 0 statements stops the run between two migrations, and the
     * schema migration is also killed after its first statement. Running the upgrade again
     * finishes it, with the counts that the preview gave before the first run.
     */
    describe.each([
        ...(DB === 'postgres' ? [{ part: 'timestamptz', statements: 3 }] : []),
        { part: '1-prepare', statements: 5 },
        { part: '2-schema', statements: 1 },
        { part: '2-schema', statements: 10 },
        { part: '3-data', statements: 40 },
        { part: '4-deferred-schema', statements: 0 },
        { part: 'order-pricing-backfill', statements: 5 },
        { part: 'order-pricing-constraints', statements: 1 },
    ])('a run killed inside $part after $statements statements', ({ part, statements }) => {
        let project: UpgradeProject;

        beforeAll(async () => {
            project = await createUpgradeProject(`fault-${part}-${statements}`);
            const previewed = project.cli(['migrate', 'upgrade', 'preview', '--out', 'preview.json']);
            expect(previewed.exitCode, previewed.envelope.error?.message).toBe(0);
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        }, RUN_TIMEOUT_MS);

        it(
            'stops part way',
            async () => {
                const killed = project.cliWithConsents(['migrate', 'upgrade', 'run'], {
                    VENDURE_UPGRADE_FAULT: `${part}:${statements}`,
                });

                expect(killed.signal, killed.envelope.error?.message ?? killed.stderr.slice(-2000)).toBe(
                    'SIGKILL',
                );
                const executed = partsOf(
                    (await project.executedMigrations()).filter(name => name.startsWith('V4')),
                );
                expect(executed).toEqual(UPGRADE_PARTS.slice(0, UPGRADE_PARTS.indexOf(part)));
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'continues when run again',
            () => {
                const resumed = project.cliWithConsents(['migrate', 'upgrade', 'run']);

                expect(resumed.exitCode, resumed.envelope.error?.message).toBe(0);
                expect(resumed.envelope.output.generated).toEqual([]);
                expect(partsOf(resumed.envelope.output.migrationsRan)).toEqual(
                    UPGRADE_PARTS.slice(UPGRADE_PARTS.indexOf(part)),
                );
                // MySQL and MariaDB commit each schema statement: the schema migration is written again
                // with the statements that had not run
                if (part === '2-schema' && isServer && DB !== 'postgres') {
                    expect(resumed.envelope.output.regenerated).toMatchObject({
                        original: expect.stringMatching(/2-schema\.ts\.orig$/),
                    });
                } else {
                    expect(resumed.envelope.output.regenerated).toBeNull();
                }
                expect(resumed.envelope.output.phase).toBe('migrated');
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
    });

    // The down() of the timestamptz conversion, which runs before the migrations of the Channels:
    // a run stopped after it can be reverted
    describe.runIf(DB === 'postgres')('the timestamptz conversion reverted', () => {
        let project: UpgradeProject;
        let v3: TableSnapshot;

        beforeAll(async () => {
            project = await createUpgradeProject('revert-timestamptz');
            v3 = await project.snapshot();
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        }, RUN_TIMEOUT_MS);

        it(
            'migrate revert gives the date columns back their v3 type',
            async () => {
                const killed = project.cliWithConsents(['migrate', 'upgrade', 'run'], {
                    VENDURE_UPGRADE_FAULT: '1-prepare:0',
                });
                expect(killed.signal).toBe('SIGKILL');
                expect((await project.snapshot()).order).not.toEqual(v3.order);

                const reverted = project.cliWithConsents(['migrate', 'revert']);

                expect(reverted.exitCode, reverted.envelope.error?.message).toBe(0);
                expect(partsOf([reverted.envelope.output.migration])).toEqual(['timestamptz']);
                expect(await project.snapshot()).toEqual(v3);
            },
            RUN_TIMEOUT_MS,
        );
    });
});

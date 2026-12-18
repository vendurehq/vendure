import { z } from 'zod';

import { upgradeInputFields } from '../upgrade-input.js';
import { output as verifyOutput } from '../verify/upgrade-verify.schema.js';

export const input = z.object({
    ...upgradeInputFields,
    outputDir: z
        .string()
        .optional()
        .describe('The folder of the finish migration. Default: the folder of the migrations of the config'),
});

export type UpgradeFinishInput = z.infer<typeof input>;

export const output = z.object({
    database: verifyOutput.shape.database,
    nothingToDo: z
        .boolean()
        .describe('True when the v3 tables were removed already, so nothing was written or run'),
    migrationFile: z
        .string()
        .nullable()
        .describe(
            'The finish migration: written by this run, or one an earlier run wrote. Null when nothing was to do',
        ),
    migrationsRan: z.array(z.string()).describe('The migrations that ran'),
    notApplied: z
        .array(z.string())
        .describe(
            'The warnings of the removal: what v3 servers changed since the upgrade that it did not apply, ' +
                'and the v3 tables it kept',
        ),
    phase: verifyOutput.shape.phase.describe('The phase after the run'),
    findings: verifyOutput.shape.findings.describe(
        'The findings of verify: before the run when it refused, or else after it',
    ),
    legacyTables: verifyOutput.shape.legacyTables,
});

export type UpgradeFinishOutput = z.infer<typeof output>;

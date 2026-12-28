import { z } from 'zod';

import { generateInputFields } from '../generate/upgrade-generate.schema.js';
import { findingSchema } from '../preflight.js';
import { output as statusOutput } from '../status/upgrade-status.schema.js';
import { upgradeInputFields } from '../upgrade-input.js';

export const input = z.object({ ...upgradeInputFields, ...generateInputFields });

export type UpgradeRunInput = z.infer<typeof input>;

const fixSchema = statusOutput.shape.next.unwrap();

export const output = z.object({
    database: statusOutput.shape.database,
    nothingToDo: z
        .boolean()
        .describe('True when no upgrade migration was left to run, so nothing was written or run'),
    generated: z.array(z.string()).describe('The upgrade migrations this run wrote, before it ran them'),
    regenerated: z
        .object({
            file: z.string(),
            original: z.string().describe('Where the file of the earlier run was kept'),
            statements: z.number().describe('The statements of the migration written again'),
        })
        .nullable()
        .describe(
            'The schema migration written again from the database, after an earlier run of it stopped part ' +
                'way on MySQL or MariaDB. Null when it was not',
        ),
    migrationsRan: z.array(z.string()).describe('The migrations that ran, in order'),
    log: z
        .array(z.object({ level: z.enum(['info', 'warn']), message: z.string() }))
        .describe('What the data migrations of the upgrade logged'),
    phase: statusOutput.shape.phase.describe('The phase after the run'),
    steps: statusOutput.shape.steps,
    findings: z
        .array(findingSchema)
        .describe('The findings of the checks before the run. A blocker stops it before anything runs'),
    next: z
        .array(fixSchema)
        .describe(
            'What to run next: verify, and finish once every v3 server has stopped after a rolling deployment',
        ),
});

export type UpgradeRunOutput = z.infer<typeof output>;

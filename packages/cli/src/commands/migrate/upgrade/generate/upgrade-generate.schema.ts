import { z } from 'zod';

import { findingSchema } from '../preflight.js';
import { output as statusOutput } from '../status/upgrade-status.schema.js';
import { upgradeInputFields } from '../upgrade-input.js';

/** The input fields of generate, which run takes too. */
export const generateInputFields = {
    outputDir: z
        .string()
        .optional()
        .describe(
            'The folder of the upgrade migrations. Default: the folder of the migrations of the config',
        ),
    rolling: z
        .boolean()
        .optional()
        .describe(
            'Keep the v3 tables for a rolling deployment: until "vendure migrate upgrade finish", v3 ' +
                'servers serve anonymous catalog reads and search only, and writes by v3 servers are not ' +
                'supported. Stop every v3 worker before run. Rolling back means restoring the backup. ' +
                'Overrides "rolling" of the decisions file',
        ),
};

export const input = z.object({ ...upgradeInputFields, ...generateInputFields });

export type UpgradeGenerateInput = z.infer<typeof input>;

export const output = z.object({
    database: statusOutput.shape.database,
    phase: statusOutput.shape.phase,
    nothingToDo: z
        .boolean()
        .describe('True when the database has been upgraded already, so no migration was written'),
    written: z
        .boolean()
        .describe('True when this run wrote the migrations. False when they were in the folder already'),
    outputDir: z.string().nullable().describe('The folder of the upgrade migrations'),
    files: z
        .array(z.string())
        .describe('The upgrade migrations which the database has not applied, in the order they run'),
    rolling: z.boolean().describe('Whether the migrations keep the v3 tables for a rolling deployment'),
    findings: z
        .array(findingSchema)
        .describe(
            'The findings of the preflight and the previews. A blocker stops the migrations being written',
        ),
    next: statusOutput.shape.next,
});

export type UpgradeGenerateOutput = z.infer<typeof output>;

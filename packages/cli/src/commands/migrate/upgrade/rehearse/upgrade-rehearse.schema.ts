import { z } from 'zod';

import { generateInputFields } from '../generate/upgrade-generate.schema.js';
import { findingSchema } from '../preflight.js';
import { output as statusOutput } from '../status/upgrade-status.schema.js';
import { upgradeInputFields } from '../upgrade-input.js';
import { output as verifyOutput } from '../verify/upgrade-verify.schema.js';

export const input = z.object({
    ...upgradeInputFields,
    ...generateInputFields,
    dbUrl: z
        .string()
        .describe(
            'The copy of the database to rehearse the upgrade on, as a URL: postgres://, mysql://, mariadb:// or ' +
                'sqlite:<file>. The rehearsal upgrades it, so it must not be the database of the Vendure config: ' +
                'the command refuses that. The config is loaded, and its entityPrefix, migrations and Postgres ' +
                'schema are kept',
        ),
    sampleOrders: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
            'The orders that the estimate of the order pricing backfill writes and rolls back to measure ' +
                'its speed. Default: 20000, or all the orders when there are fewer',
        ),
});

export type UpgradeRehearseInput = z.infer<typeof input>;

const duration = z.object({
    seconds: z.number().describe('The time in seconds'),
    secondsPer1000Orders: z
        .number()
        .nullable()
        .describe('The time for 1,000 orders. Null when there are no orders to convert'),
});

export const output = z.object({
    database: statusOutput.shape.database.describe('The copy that was rehearsed on, without credentials'),
    nothingToDo: z
        .boolean()
        .describe('True when the copy had been upgraded already, so only the checks of verify ran on it'),
    rolling: z
        .boolean()
        .describe(
            'Whether the upgrade kept the v3 tables for a rolling deployment, so that the rehearsal ran finish to remove them as a last step',
        ),
    generated: z.array(z.string()).describe('The upgrade migrations this run wrote, before it ran them'),
    migrationsRan: z.array(z.string()).describe('The migrations that ran on the copy, in order'),
    migrationSeconds: z
        .array(z.object({ migration: z.string(), seconds: z.number() }))
        .describe('How long each migration took, in the order they ran'),
    finish: z
        .object({
            migrationFile: z.string().nullable(),
            migrationsRan: z.array(z.string()),
            notApplied: z.array(z.string()),
        })
        .nullable()
        .describe(
            'The removal of the v3 tables, which a rolling upgrade runs last. Null when it did not run',
        ),
    orderPricing: z
        .object({
            orders: z
                .number()
                .describe(
                    'The orders the backfill converts, as the estimate counted them before the backfill',
                ),
            detachedShippingLines: z
                .number()
                .describe(
                    'The shipping lines that belong to no order, which the backfill also fills, as the ' +
                        'estimate counted them before the backfill',
                ),
            detachedOrderLines: z.number().describe('The same, for the order lines that belong to no order'),
            detachedSurcharges: z.number().describe('The same, for the surcharges that belong to no order'),
            estimate: duration
                .extend({
                    sampleOrders: z.number().describe('The orders of the sample the estimate is measured on'),
                    workers: z.number(),
                })
                .nullable()
                .describe(
                    'The estimate of previewOrderPricingBackfill() of @vendure/core, taken after the schema ' +
                        'migration and before the backfill. Null when it could not be taken',
                ),
            measured: duration
                .nullable()
                .describe('The time the order pricing backfill migration took. Null when it did not run'),
        })
        .nullable()
        .describe('The order pricing backfill. Null when the copy has no orders to convert'),
    log: z
        .array(z.object({ level: z.enum(['info', 'warn']), message: z.string() }))
        .describe('What the data migrations of the upgrade logged'),
    verify: verifyOutput
        .omit({ database: true, findings: true })
        .nullable()
        .describe(
            'The checks of "vendure migrate upgrade verify" on the copy after the upgrade, with the counts ' +
                'compared with the preview of the copy before it. Null when the upgrade did not finish',
        ),
    findings: z
        .array(findingSchema)
        .describe(
            'The findings of the checks before the upgrade, of the rehearsal, and of verify afterwards. ' +
                'A blocker fails the run',
        ),
});

export type UpgradeRehearseOutput = z.infer<typeof output>;

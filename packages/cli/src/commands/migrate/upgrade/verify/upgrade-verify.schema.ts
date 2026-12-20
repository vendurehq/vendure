import { z } from 'zod';

import { UPGRADE_STEPS } from '../phase.js';
import { findingSchema } from '../preflight.js';
import { output as statusOutput } from '../status/upgrade-status.schema.js';
import { upgradeInputFields } from '../upgrade-input.js';

export const input = z.object({
    ...upgradeInputFields,
    compare: z
        .string()
        .optional()
        .describe(
            'A preview saved with "vendure migrate upgrade preview --output", whose predicted Stores, Markets, ' +
                'SalesChannels, Seller Listings and Orders of each Store are compared with the database. A count that ' +
                'is lower than predicted fails the run, and a higher one is a warning',
        ),
});

export type UpgradeVerifyInput = z.infer<typeof input>;

export const output = z.object({
    database: statusOutput.shape.database,
    phase: z
        .enum(['in-progress', 'finish-pending', 'migrated'])
        .describe(
            'in-progress: part of the upgrade has not run. finish-pending: only the removal of the v3 tables ' +
                'is left. migrated: the upgrade has run',
        ),
    steps: z
        .array(
            z.object({
                step: z.enum(UPGRADE_STEPS),
                state: z.enum(['done', 'pending', 'not-applicable']),
            }),
        )
        .describe('The parts of the upgrade, in the order they run, as the database shows them'),
    findings: z
        .array(findingSchema)
        .describe('What is wrong or left to do. A blocker fails the run, and makes finish refuse'),
    pendingMigrations: z
        .array(z.string())
        .nullable()
        .describe("The project's migrations that the database has not applied. Null when they were not read"),
    schemaChanges: z
        .array(z.string())
        .nullable()
        .describe(
            'The statements a migration generated now would hold. Null when the checks did not run, ' +
                'because migrations are pending',
        ),
    deferredSchemaChanges: z
        .array(z.string())
        .nullable()
        .describe(
            'While the v3 tables are kept: the statements on the v3 join tables that the finish migration runs. ' +
                'Null when the checks did not run',
        ),
    dataMigrations: z
        .array(
            z.object({
                check: z.string(),
                severity: z.enum(['refusal', 'warning']),
                message: z.string(),
            }),
        )
        .nullable()
        .describe('The checks with which Vendure v4 refuses to start or warns. Null when they did not run'),
    counts: z
        .record(z.string(), z.number())
        .nullable()
        .describe(
            'The Stores, Markets, SalesChannels, Seller Listings and Orders of each Store, as --compare names them',
        ),
    comparison: z
        .object({
            file: z.string(),
            matches: z.boolean().describe('True when counts were compared and none differs'),
            compared: z.number(),
            differences: z.array(
                z.object({
                    count: z.string(),
                    saved: z.number().nullable(),
                    current: z.number().nullable(),
                }),
            ),
            notCompared: z.array(z.string()),
        })
        .optional()
        .describe('The comparison with the preview of --compare'),
    skuConflicts: z
        .array(
            z.object({
                sku: z.string(),
                variantIds: z.array(z.string()),
                isGlobal: z.boolean(),
                ownerStoreId: z.string().nullable(),
                ownerStoreCode: z.string().nullable(),
                ownerSellerId: z.string().nullable(),
            }),
        )
        .nullable()
        .describe('The SKUs that more than one ProductVariant of the same owner uses'),
    legacyTables: z.array(z.string()).describe('The v3 tables of the Channels that are left'),
});

export type UpgradeVerifyOutput = z.infer<typeof output>;

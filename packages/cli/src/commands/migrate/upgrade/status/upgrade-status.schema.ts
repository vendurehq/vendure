import { z } from 'zod';

import { UPGRADE_STEPS } from '../phase.js';
import { findingSchema } from '../preflight.js';
import { upgradeInputFields } from '../upgrade-input.js';

export const input = z.object({ ...upgradeInputFields });

export const output = z.object({
    database: z
        .object({
            type: z.string(),
            host: z.string().optional(),
            port: z.number().optional(),
            database: z.string().optional(),
            schema: z.string().optional(),
        })
        .describe('The database that was read, without credentials'),
    phase: z
        .enum(['empty', 'v3', 'in-progress', 'finish-pending', 'migrated'])
        .describe(
            'empty: no Vendure tables. v3: the upgrade has not started. in-progress: part of it has run. ' +
                'finish-pending: only the removal of the v3 tables is left. migrated: nothing to do',
        ),
    steps: z
        .array(
            z.object({
                step: z.enum(UPGRADE_STEPS),
                state: z.enum(['done', 'pending', 'not-applicable']),
            }),
        )
        .describe('The parts of the upgrade, in the order they run, as the database shows them'),
    next: z
        .object({
            description: z.string(),
            path: z.array(z.string()).optional(),
            input: z.record(z.string(), z.unknown()).optional(),
        })
        .nullable()
        .describe('The command to run next. Null when there is nothing to do'),
    findings: z.array(findingSchema).describe('The preflight findings'),
    pendingMigrations: z
        .array(z.string())
        .nullable()
        .describe("The project's migrations that the database has not applied. Null when they were not read"),
    decisions: z.object({
        file: z.string(),
        exists: z.boolean(),
        entitiesSource: z
            .enum(['decisions', 'entities-file'])
            .nullable()
            .describe(
                'Where the plugin entity mapping came from: the decisions file, vendure-v4-entities.json or nowhere',
            ),
    }),
});

export type UpgradeStatusOutput = z.infer<typeof output>;

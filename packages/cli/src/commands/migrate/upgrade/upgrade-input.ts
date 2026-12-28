import { UPGRADE_DECISIONS_FILE } from '@vendure/common/lib/upgrade-steps';
import { z } from 'zod';

import { projectField } from '../../../shared/project-field.js';

/**
 * The input fields that every phase of `vendure migrate upgrade` takes. Each phase's schema
 * spreads them into its own `z.object()`, so the flags are the same on every phase.
 */
export const upgradeInputFields = {
    project: projectField,
    config: z.string().optional().describe('The path to a custom Vendure config file'),
    dbUrl: z
        .string()
        .optional()
        .describe(
            'The database to use instead of the one in the Vendure config, as a URL: postgres://, mysql://, ' +
                'mariadb:// or sqlite:<file>. status then does not load the config, and skips the checks that ' +
                'read it. preview, verify and finish still load the config, and keep its entityPrefix, migrations ' +
                'and Postgres schema',
        ),
    decisions: z
        .string()
        .optional()
        .describe(
            `The path of the upgrade decisions file. Default: ${UPGRADE_DECISIONS_FILE} in the project root`,
        ),
};

/** The shared input fields, as `run()` receives them. */
export type UpgradeInput = z.infer<z.ZodObject<typeof upgradeInputFields>>;

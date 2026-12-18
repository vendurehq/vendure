import { z } from 'zod';

import { DECISIONS_FILE_NAME } from './decisions-file.js';

/**
 * The input fields that every phase of `vendure migrate upgrade` takes. Each phase's schema
 * spreads them into its own `z.object()`, so the flags are the same on every phase.
 */
export const upgradeInputFields = {
    config: z.string().optional().describe('The path to a custom Vendure config file'),
    dbUrl: z
        .string()
        .optional()
        .describe(
            'The database to use instead of the one in the Vendure config, as a URL: postgres://, mysql://, ' +
                'mariadb:// or sqlite:<file>. The config is then not loaded, so the checks that read it are skipped',
        ),
    decisions: z
        .string()
        .optional()
        .describe(
            `The path of the upgrade decisions file. Default: ${DECISIONS_FILE_NAME} in the project root`,
        ),
};

/** The shared input fields, as `run()` receives them. */
export type UpgradeInput = {
    config?: string;
    dbUrl?: string;
    decisions?: string;
};

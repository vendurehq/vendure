import { CliCommandDefinition } from '../../shared/cli-command-definition.js';
import { runCliCommand } from '../../shared/cli-command-exit.js';

export const migrateCommandDef: CliCommandDefinition = {
    name: 'migrate',
    description: 'Generate, run or revert a database migration',
    requiresProject: true,
    options: [
        {
            short: '-g',
            long: '--generate <name>',
            description:
                'Generate a new migration with the specified name. Same as `vendure migrate generate`',
            required: false,
        },
        {
            short: '-r',
            long: '--run',
            description: 'Run pending migrations. Same as `vendure migrate run`',
            required: false,
        },
        {
            long: '--channels',
            description:
                'Preview the data migration of v3 Channels, without changing anything. Same as `vendure migrate channels`',
            required: false,
        },
        {
            short: '-o',
            long: '--output-dir <path>',
            description: 'Output directory for generated migrations',
            required: false,
        },
        {
            long: '--from-empty',
            description:
                'Generate the migration by diffing against an empty shadow database, producing a ' +
                'complete baseline migration even when the configured database is already populated',
            required: false,
        },
        {
            long: '--config <path>',
            description: 'Specify the path to a custom Vendure config file',
            required: false,
        },
    ],
    action: async options => {
        return runCliCommand(async () => {
            const { migrateCommand } = await import('./migrate.js');
            return migrateCommand(options);
        });
    },
};

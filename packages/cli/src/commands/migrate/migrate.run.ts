import { CommandContext, fail, failed } from '@vendure/common/lib/command';

import { hostErrors } from '../../command-host/host-errors.js';
import { runCoreCommand } from '../../command-host/run-core-command.js';

import { migrateMenuErrors } from './migrate.errors.js';

/** The choices of the menu, and the command each one runs. */
const MENU = [
    { label: 'Generate a new migration', path: ['migrate', 'generate'] },
    { label: 'Run pending migrations', path: ['migrate', 'run'] },
    { label: 'Revert the last migration', path: ['migrate', 'revert'] },
    { label: 'Check the upgrade of a v3 database to v4', path: ['migrate', 'upgrade', 'status'] },
];

/**
 * Asks a person which migration command to run, and runs it through the host, which asks for the
 * rest. Without a person, it names the commands instead.
 */
export async function run(input: { config?: string }, ctx: CommandContext) {
    if (!ctx.ask) {
        return fail(migrateMenuErrors.noCommand, {
            commands: MENU.map(({ label, path }) => ({ path, description: label })),
        });
    }
    const chosenPath = await ctx.ask.select(
        'What would you like to do?',
        MENU.map(({ label, path }) => ({ value: path.join(' '), label })),
    );
    const chosen = MENU.find(({ path }) => path.join(' ') === chosenPath);
    if (!chosen) {
        return { command: null };
    }
    const result = await runCoreCommand(chosen.path, { config: input.config }, { signal: ctx.signal });
    const output = { command: chosen.path };
    // The host has already said that the command was cancelled.
    if (result.exitCode !== 0 && result.envelope.error?.code !== hostErrors.cancelled.code) {
        return failed(output);
    }
    return output;
}

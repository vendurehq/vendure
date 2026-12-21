import { cancel, intro, isCancel, log, outro, select } from '@clack/prompts';
import fs from 'fs-extra';
import path from 'node:path';
import pc from 'picocolors';

import { exitCliCommand, rethrowCliCommandExit } from '../../shared/cli-command-exit.js';
import { abortIfNonInteractive, withInteractiveTimeout } from '../../utilities/utils.js';

/**
 * Registry of available codemods. To add a new codemod, just add an entry here.
 * Each codemod receives an optional resolved target path. If no path is provided,
 * the codemod should operate on the current working directory.
 */
const CODEMODS: Record<string, { description: string; run: (targetPath?: string) => Promise<void> }> = {
    channels: {
        description:
            'Rewrite channel reads, ChannelAware entities and the changed permission APIs for the v4 Store and Market, and flag the rest',
        run: async (targetPath?: string) => {
            const { channelsMigration } = await import('./channels/channels-migration.js');
            await channelsMigration(targetPath);
        },
    },
    'config-options': {
        description:
            'Update the VendureConfig options whose shape changed in v4, such as a single orderOptions.activeOrderStrategy',
        run: async (targetPath?: string) => {
            const { configOptionsMigration } = await import('./config-options/config-options-migration.js');
            await configOptionsMigration(targetPath);
        },
    },
    'dashboard-base-ui': {
        description: 'Migrate dashboard extensions from Radix UI to Base UI patterns',
        run: async (targetPath?: string) => {
            const { dashboardUiMigration } = await import('./dashboard-ui/dashboard-ui-migration.js');
            await dashboardUiMigration(targetPath);
        },
    },
    'role-assignments': {
        description: 'Migrate User.roles and Role.channels to v4 role assignments',
        run: async (targetPath?: string) => {
            const { roleAssignmentsMigration } =
                await import('./role-assignments/role-assignments-migration.js');
            await roleAssignmentsMigration(targetPath);
        },
    },
};

export async function codemodCommand(transform?: string, targetPath?: string) {
    // Resolve and validate the target path if provided
    const resolvedPath = targetPath ? resolveAndValidatePath(targetPath) : undefined;

    if (transform && transform.trim().length > 0) {
        // Non-interactive: run the specified codemod
        const codemod = CODEMODS[transform];
        if (!codemod) {
            log.error(`Unknown codemod: "${transform}"`);
            log.info(`Available codemods:\n${formatCodemodList()}`);
            exitCliCommand(1);
        }
        try {
            await codemod.run(resolvedPath);
        } catch (e: unknown) {
            rethrowCliCommandExit(e);
            const message = e instanceof Error ? e.message : String(e);
            log.error(`Codemod "${transform}" failed: ${message}`);
            if (e instanceof Error && e.stack) {
                log.error(e.stack);
            }
            exitCliCommand(1);
        }
        return;
    }

    // Interactive mode: let the user pick a codemod.
    // Path is not supported in interactive mode — run from the project directory.
    if (
        abortIfNonInteractive('vendure codemod', [
            'vendure codemod channels',
            'vendure codemod config-options',
            'vendure codemod dashboard-base-ui',
            'vendure codemod role-assignments',
        ])
    ) {
        return;
    }

    // eslint-disable-next-line no-console
    console.log(`\n`);
    intro(pc.blue('🔧 Vendure Codemods'));

    const selected = await withInteractiveTimeout(async () => {
        return await select({
            message: 'Which codemod would you like to run?',
            options: Object.entries(CODEMODS).map(([name, { description }]) => ({
                value: name,
                label: `${pc.blue(name)} — ${description}`,
            })),
        });
    });

    if (isCancel(selected)) {
        cancel('Codemod cancelled.');
        exitCliCommand(0);
    }

    const selectedCodemod = CODEMODS[selected as string];
    if (!selectedCodemod) {
        log.error('Selected codemod not found.');
        exitCliCommand(1);
    }

    try {
        await selectedCodemod.run(resolvedPath);
        outro('✅ Done!');
    } catch (e: unknown) {
        rethrowCliCommandExit(e);
        const message = e instanceof Error ? e.message : String(e);
        log.error(`Codemod failed: ${message}`);
        if (e instanceof Error && e.stack) {
            log.error(e.stack);
        }
        exitCliCommand(1);
    }
}

/**
 * Resolves a path argument to an absolute path and validates it exists
 * and is a directory. Exits with an error if validation fails.
 */
function resolveAndValidatePath(targetPath: string): string {
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) {
        log.error(`Path does not exist: ${resolved}`);
        exitCliCommand(1);
    }
    if (!fs.statSync(resolved).isDirectory()) {
        log.error(`Path is not a directory: ${resolved}`);
        exitCliCommand(1);
    }
    return resolved;
}

function formatCodemodList(): string {
    return Object.entries(CODEMODS)
        .map(([name, { description }]) => `  ${name} — ${description}`)
        .join('\n');
}

import { CommandErrorDefinition, defineError } from '@vendure/common/lib/command';

/**
 * A CLI plugin still declares commands under `commands`, which v4 does not read. Without
 * this error the plugin would load with none of its commands, and nothing would say why.
 *
 * @since 4.0.0
 */
export const pluginCommandsRemoved = defineError<{ plugin: string }>({
    code: 'plugin.commands-removed',
    exit: 1,
    message: ({ plugin }) =>
        `CLI plugin "${plugin}" declares commands under "commands", which this version of the CLI no ` +
        'longer loads. Declare each command with defineCommand, build the command manifest, and list it ' +
        'in package.json as vendure.commandManifest and vendure.commandDefinitions. Then remove ' +
        '"commands" from the CLI plugin.',
});

/**
 * A CLI plugin still extends commands under `extendCommands`, which v4 does not read. Every
 * command of the CLI is declared with `defineCommand`, and is extended with
 * `defineCommandExtension`.
 *
 * @since 4.0.0
 */
export const pluginExtendCommandsRemoved = defineError<{ plugin: string }>({
    code: 'plugin.extend-commands-removed',
    exit: 1,
    message: ({ plugin }) =>
        `CLI plugin "${plugin}" extends commands under "extendCommands", which this version of the CLI ` +
        'no longer reads. Declare each extension with defineCommandExtension, build the command ' +
        'manifest, and list it in package.json as vendure.commandManifest and ' +
        'vendure.commandDefinitions. Then remove "extendCommands" from the CLI plugin.',
});

/**
 * A CLI plugin still declares options on `vendure` itself under `rootOptions`, which v4 does not
 * read. An option belongs to the commands that read it.
 *
 * @since 4.0.0
 */
export const pluginRootOptionsRemoved = defineError<{ plugin: string }>({
    code: 'plugin.root-options-removed',
    exit: 1,
    message: ({ plugin }) =>
        `CLI plugin "${plugin}" declares options under "rootOptions", which this version of the CLI ` +
        'no longer reads. Declare each option on the commands that read it: in the input schema of a ' +
        'defineCommandGroup for the commands of the package, or of a defineCommandExtension for the ' +
        'commands of the CLI. Then remove "rootOptions" from the CLI plugin.',
});

/** Thrown by `assertCliPlugin` for a refused 3.x key. Its message starts with the code. */
export class CliPluginKeyRemovedError extends Error {
    readonly code: string;

    constructor(
        readonly plugin: string,
        error: CommandErrorDefinition<{ plugin: string }>,
    ) {
        super(`[${error.code}] ${error.message({ plugin })}`);
        this.code = error.code;
        this.name = 'CliPluginKeyRemovedError';
    }
}

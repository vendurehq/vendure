import { defineError } from '@vendure/common/lib/command';

export const vendureConfigNotFound = defineError<{ message: string }>({
    code: 'add.vendure-config-not-found',
    exit: 1,
    message: ({ message }) => `Could not find the Vendure config to add the plugin to: ${message}`,
});

/** What the command was given, so a fix can run it again with a choice added. */
type PluginInput = { name: string; dir?: string; config?: string };

const withExtension = (input: PluginInput, extension: string) => ({
    name: input.name,
    ...(input.dir !== undefined ? { dir: input.dir } : {}),
    ...(input.config !== undefined ? { config: input.config } : {}),
    extension,
});

export const pluginListNotEditable = defineError<{
    location: string;
    reason: string;
    /** The extensions to choose from with `--extension`, when that is the way out. */
    extensions?: string[];
    input?: PluginInput;
}>({
    code: 'add.plugin-list-not-editable',
    exit: 1,
    message: ({ location, reason }) =>
        `Could not add the plugin to the plugin list at ${location}: ${reason}. Nothing was written.`,
    fix: ({ extensions, input }) =>
        input
            ? (extensions ?? []).map(extension => ({
                  description: `Add the plugin to the extension "${extension}"`,
                  path: ['add', 'plugin'],
                  input: withExtension(input, extension),
              }))
            : [],
});

export const extensionNotFound = defineError<{
    extension: string;
    reason: string;
    /** The ids of the extensions the project has. */
    found: string[];
    input?: PluginInput;
}>({
    code: 'add.extension-not-found',
    exit: 1,
    message: ({ extension, reason }) =>
        `Could not find the extension "${extension}" to add the plugin to: ${reason}. Nothing was written.`,
    fix: ({ found, input }) =>
        input
            ? found.map(extension => ({
                  description: `Add the plugin to the extension "${extension}"`,
                  path: ['add', 'plugin'],
                  input: withExtension(input, extension),
              }))
            : [],
});

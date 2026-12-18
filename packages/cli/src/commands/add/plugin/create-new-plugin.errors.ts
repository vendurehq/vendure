import { defineError } from '@vendure/common/lib/command';

export const vendureConfigNotFound = defineError<{ message: string }>({
    code: 'add.vendure-config-not-found',
    exit: 1,
    message: ({ message }) => `Could not find the Vendure config to add the plugin to: ${message}`,
});

export const pluginListNotEditable = defineError<{ location: string; reason: string }>({
    code: 'add.plugin-list-not-editable',
    exit: 1,
    message: ({ location, reason }) =>
        `Could not add the plugin to the plugin list at ${location}: ${reason}. Nothing was written.`,
});

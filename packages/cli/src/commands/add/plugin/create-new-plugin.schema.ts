import { z } from 'zod';

import { pluginNameRegex } from '../../../constants.js';

export const input = z.object({
    name: z
        .string()
        .regex(pluginNameRegex, 'Use lowercase letters, numbers and dashes, for example reviews')
        .describe('The name of the plugin, for example reviews. The class is named ReviewsPlugin'),
    dir: z
        .string()
        .optional()
        .describe(
            'The directory of the plugin. Leave it empty for a directory next to the existing plugins, or src/plugins',
        ),
    config: z.string().optional().describe('The path to a custom Vendure config file'),
    extension: z
        .string()
        .trim()
        .min(1, 'Give the id of an extension, or leave it out')
        .optional()
        .describe(
            'The id of the extension whose plugin list gets the plugin, when the config has several, such as ' +
                'the id of a defineVendureExtension() call. Leave it empty for the default extension. ' +
                'An interactive terminal is asked when there is no default.',
        ),
});

export const output = z.object({
    plugin: z.string().describe('The name of the plugin class'),
    dir: z.string(),
    addedTo: z.string().describe('The file whose plugin list the plugin was added to'),
    modifiedFiles: z.array(z.string()),
});

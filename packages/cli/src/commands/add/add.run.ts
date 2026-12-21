import { CommandContext, fail, failed } from '@vendure/common/lib/command';

import { hostErrors } from '../../command-host/host-errors.js';
import { runCoreCommand } from '../../command-host/run-core-command.js';

import { addMenuErrors } from './add.errors.js';
import { menuFeatures, pluginFeature, pluginFeatures } from './add.menu.js';

/**
 * Asks a person which `vendure add` command to run, and runs it through the host, which asks for
 * the rest. After a new plugin, it offers the features the plugin can get, until the person is
 * done. Without a person, it names the commands instead.
 */
export async function run(input: { config?: string }, ctx: CommandContext) {
    if (!ctx.ask) {
        return fail(addMenuErrors.noCommand, {
            commands: menuFeatures.map(({ definition }) => ({
                path: definition.path,
                description: definition.description,
            })),
        });
    }
    const chosenPath = await ctx.ask.select(
        'Which feature would you like to add?',
        menuFeatures.map(feature => ({
            value: feature.definition.path.join(' '),
            label: `[${feature.category}] ${feature.definition.description}`,
        })),
    );
    const chosen = menuFeatures.find(feature => feature.definition.path.join(' ') === chosenPath);
    if (!chosen) {
        return { command: null };
    }
    const commandInput = chosen === pluginFeature ? { config: input.config } : {};
    const result = await runCoreCommand(chosen.definition.path, commandInput, { signal: ctx.signal });
    const output = { command: chosen.definition.path };
    // The host has already said that the command was cancelled.
    if (result.envelope.error?.code === hostErrors.cancelled.code) {
        return output;
    }
    if (result.exitCode !== 0) {
        return failed(output);
    }
    if (chosen === pluginFeature) {
        await addFeaturesToNewPlugin((result.envelope.output as { plugin: string }).plugin, ctx);
    }
    return output;
}

/** Offers the features a new plugin can get, one at a time, until the person is done. */
async function addFeaturesToNewPlugin(plugin: string, ctx: CommandContext): Promise<void> {
    for (;;) {
        const chosenPath = await ctx.ask?.select(`Add features to ${plugin}?`, [
            { value: 'done', label: "[Finish] No, I'm done!" },
            ...pluginFeatures.map(feature => ({
                value: feature.definition.path.join(' '),
                label: `[${feature.category}] ${feature.definition.description}`,
            })),
        ]);
        const chosen = pluginFeatures.find(feature => feature.definition.path.join(' ') === chosenPath);
        if (!chosen || ctx.signal.aborted) {
            return;
        }
        // A failed feature is reported by the host; the person can still add the others.
        await runCoreCommand(chosen.definition.path, { plugin }, { signal: ctx.signal });
    }
}

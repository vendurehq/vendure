import { CommandContext, ErrorResult, fail } from '@vendure/common/lib/command';
import fs from 'node:fs';
import path from 'node:path';
import { Project } from 'ts-morph';

import { hostErrors } from '../../../command-host/host-errors.js';
import {
    configResolverOwners,
    enabledManifests,
    withUnreadableManifests,
} from '../../../shared/load-project-config.js';
import { openProject } from '../../../shared/open-project.js';
import {
    DeclaredPluginList,
    declaredPluginLists,
    findPluginList,
    PluginListIdNotFoundError,
    PluginListNotEditableError,
    PluginListRef,
} from '../../../shared/plugin-list-ref.js';
import { VendureConfigNotDeclaredError, VendureConfigRef } from '../../../shared/vendure-config-ref.js';
import { addImportsToFile } from '../../../utilities/ast-utils.js';
import { fileExists } from '../add.errors.js';
import { saveChanges } from '../add.project.js';

import {
    extensionNotFound,
    pluginListNotEditable,
    vendureConfigNotFound,
} from './create-new-plugin.errors.js';
import { defaultPluginDir, scaffoldPlugin } from './create-new-plugin.js';

/**
 * Creates a plugin and adds it to a plugin list: one that an enabled package's manifest describes,
 * such as an extension of its kind of config, or else the `plugins` of the `VendureConfig` declared
 * in the source.
 *
 * With several extensions and no default, `input.extension` names the one to use, and a person at a
 * terminal is asked.
 */
export async function run(
    input: { name: string; dir?: string; config?: string; extension?: string },
    ctx?: CommandContext,
) {
    const { project, vendureTsConfig } = await openProject();
    const vendureProjectDir = vendureTsConfig ? path.dirname(vendureTsConfig) : process.cwd();
    const pluginDir = path.resolve(input.dir ?? defaultPluginDir(project, input.name, vendureProjectDir));
    if (fs.existsSync(pluginDir)) {
        return fail(fileExists, { path: pluginDir });
    }
    const configFile = input.config ? configFilePath(project, input.config) : undefined;
    if (configFile && typeof configFile !== 'string') {
        return configFile;
    }
    const { plugins, unreadable } = enabledManifests();
    const lists = declaredPluginLists(plugins);
    let target: PluginListRef | VendureConfigRef | undefined;
    let extension = input.extension?.trim() || undefined;
    for (;;) {
        try {
            target = findPluginList(project, lists, { configFile, extension });
            break;
        } catch (e) {
            if (e instanceof PluginListIdNotFoundError) {
                return fail(extensionNotFound, {
                    extension: e.id,
                    reason: e.message,
                    found: e.found,
                    input,
                });
            }
            if (!(e instanceof PluginListNotEditableError)) {
                throw e;
            }
            // Nothing says which extension to use: a person chooses, and anyone else gets the choices.
            if (e.choices && extension === undefined && ctx?.ask) {
                const chosen = await ctx.ask.select(
                    'Which extension do you want to add the plugin to?',
                    e.choices.map(id => ({ value: id, label: id })),
                );
                if (chosen === undefined) {
                    return fail(hostErrors.cancelled, {});
                }
                extension = chosen;
                continue;
            }
            return fail(pluginListNotEditable, {
                location: e.location,
                reason: e.reason,
                extensions: e.choices,
                input,
            });
        }
    }
    if (!target) {
        try {
            target = new VendureConfigRef(project, configFile);
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            // Several config files are in the source, or the --config file is missing: the user
            // chose a file, so the resolver hint does not apply.
            const showHint = e instanceof VendureConfigNotDeclaredError;
            return fail(vendureConfigNotFound, {
                message: notFoundMessage(message, showHint, plugins, unreadable, lists),
            });
        }
        // The file --config names may hold neither a VendureConfig nor a described list.
        const file = target.getPathRelativeToProjectRoot();
        if (!target.configObject) {
            return fail(vendureConfigNotFound, {
                message: notFoundMessage(
                    `"${file}" declares no VendureConfig.`,
                    true,
                    plugins,
                    unreadable,
                    lists,
                ),
            });
        }
        if (!target.getPluginsArray()) {
            return fail(pluginListNotEditable, {
                location: `${file}:${target.configObject.getStartLineNumber()}`,
                reason: 'the VendureConfig has no "plugins" array literal',
            });
        }
    }
    const { plugin, created } = scaffoldPlugin(project, { name: input.name, pluginDir });
    target.addToPluginsArray(`${plugin.name}.init({})`);
    addImportsToFile(target.sourceFile, {
        moduleSpecifier: plugin.getSourceFile(),
        namedImports: [plugin.name],
    });
    return {
        plugin: plugin.name,
        dir: pluginDir,
        addedTo: target.sourceFile.getFilePath(),
        modifiedFiles: await saveChanges(project, { organize: created, edited: [target.sourceFile] }),
    };
}

/**
 * The path of the config file the user named with --config: the source file at that path from the
 * working directory, or else the one source file whose path ends with it at a folder boundary, such
 * as `src/vendure-config.ts` for `vendure-config.ts`. ts-morph gives every path with forward
 * slashes on every platform, so both sides are compared that way. Several matches are an error,
 * so the plugin never goes into a file the user did not mean.
 */
function configFilePath(project: Project, configFile: string): string | ErrorResult {
    const posix = (p: string) => p.replace(/\\/g, '/');
    const files = project.getSourceFiles().map(sf => sf.getFilePath() as string);
    const exact = posix(path.resolve(configFile));
    if (files.includes(exact)) {
        return exact;
    }
    const wanted = posix(configFile).replace(/^(\.\/)+/, '');
    const matches = files.filter(file => file === wanted || file.endsWith(`/${wanted}`));
    if (matches.length === 1) {
        return matches[0];
    }
    return fail(vendureConfigNotFound, {
        message: matches.length
            ? `More than one file matches "${configFile}": ${matches.join(', ')}. Give more of its path.`
            : `Could not find a config file at "${configFile}".`,
    });
}

/**
 * The message of `add.vendure-config-not-found`. With `showHint`, it names the config resolvers
 * that may own the config, and the plugin lists that were looked for. No resolver is run.
 */
function notFoundMessage(
    message: string,
    showHint: boolean,
    plugins: ReturnType<typeof enabledManifests>['plugins'],
    unreadable: ReturnType<typeof enabledManifests>['unreadable'],
    lists: DeclaredPluginList[],
): string {
    if (!showHint) {
        return message;
    }
    const resolvers = configResolverOwners(plugins);
    const looked = lists.map(l => `${l.descriptor.function}() from ${l.descriptor.modules.join(' or ')}`);
    const sentences = [message];
    if (resolvers.length) {
        sentences.push(
            `This project's config may come from the config resolver of ${resolvers.join(' or ')}.`,
        );
    }
    if (resolvers.length || looked.length) {
        sentences.push(
            'This command can add a plugin only to a VendureConfig declared in the source' +
                (looked.length ? `, or to a plugin list declared with ${looked.join(', ')}.` : '.'),
        );
    }
    return withUnreadableManifests(
        sentences.join(' '),
        unreadable,
        'so whether they provide the config is not known',
    ).message;
}

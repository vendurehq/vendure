import { ErrorResult, fail } from '@vendure/common/lib/command';
import fs from 'node:fs';
import path from 'node:path';
import { Project } from 'ts-morph';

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
    PluginListNotEditableError,
    PluginListRef,
} from '../../../shared/plugin-list-ref.js';
import { VendureConfigNotDeclaredError, VendureConfigRef } from '../../../shared/vendure-config-ref.js';
import { addImportsToFile } from '../../../utilities/ast-utils.js';
import { fileExists } from '../add.errors.js';
import { saveChanges } from '../add.project.js';

import { pluginListNotEditable, vendureConfigNotFound } from './create-new-plugin.errors.js';
import { defaultPluginDir, scaffoldPlugin } from './create-new-plugin.js';

/**
 * Creates a plugin and adds it to a plugin list: one that an enabled package's manifest describes,
 * such as an extension of its kind of config, or else the `plugins` of the `VendureConfig` declared
 * in the source.
 */
export async function run(input: { name: string; dir?: string; config?: string }) {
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
    try {
        target = findPluginList(project, lists, { configFile });
    } catch (e) {
        if (e instanceof PluginListNotEditableError) {
            return fail(pluginListNotEditable, { location: e.location, reason: e.reason });
        }
        throw e;
    }
    if (!target) {
        try {
            target = new VendureConfigRef(project, configFile);
        } catch (e) {
            return fail(vendureConfigNotFound, { message: notFoundMessage(e, plugins, unreadable, lists) });
        }
        // The file --config names may hold neither a VendureConfig nor a described list.
        const file = target.getPathRelativeToProjectRoot();
        if (!target.configObject) {
            return fail(vendureConfigNotFound, {
                message: notFoundMessage(
                    new Error(`"${file}" declares no VendureConfig.`),
                    plugins,
                    unreadable,
                    lists,
                    { declaredNone: true },
                ),
            });
        }
        if (!target.getPluginsArray()) {
            return fail(vendureConfigNotFound, {
                message: `The VendureConfig in "${file}" has no plugins array to add the plugin to.`,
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
 * The absolute path of the config file the user named with --config: the source file at that path
 * from the working directory, or else the one source file whose path ends with it, such as
 * `vendure-config.ts` for `src/vendure-config.ts`.
 */
function configFilePath(project: Project, configFile: string): string | ErrorResult {
    const exact = path.resolve(configFile);
    const files = project.getSourceFiles().map(sf => sf.getFilePath() as string);
    if (files.includes(exact)) {
        return exact;
    }
    const suffix = path.sep + path.normalize(configFile).replace(/^(\.\.?[/\\])+/, '');
    const matches = files.filter(file => file.endsWith(suffix));
    if (matches.length === 1) {
        return matches[0];
    }
    return fail(vendureConfigNotFound, {
        message: matches.length
            ? `More than one file matches "${configFile}": ${matches.join(', ')}. Give its path from here.`
            : `Could not find a config file at "${configFile}".`,
    });
}

function notFoundMessage(
    e: unknown,
    plugins: ReturnType<typeof enabledManifests>['plugins'],
    unreadable: ReturnType<typeof enabledManifests>['unreadable'],
    lists: DeclaredPluginList[],
    options: { declaredNone?: boolean } = {},
): string {
    const message = e instanceof Error ? e.message : String(e);
    if (!(e instanceof VendureConfigNotDeclaredError) && !options.declaredNone) {
        // Several config files are in the source, or the user named a --config file that is not
        // there. Either way the user chose a file, so the resolver hint does not apply.
        return message;
    }
    // A config from a config resolver is not declared in the source. The resolver is not run:
    // saying which package or project owns it, and which plugin lists were looked for, is enough.
    const resolvers = configResolverOwners(plugins);
    const looked = lists.map(l => `${l.descriptor.function}() from ${l.descriptor.modules.join(' or ')}`);
    const hint =
        resolvers.length || looked.length
            ? message +
              (resolvers.length
                  ? ` This project's config may come from the config resolver of ${resolvers.join(' or ')}.`
                  : '') +
              ' This command can add a plugin only to a VendureConfig declared in the source' +
              (looked.length ? `, or to a plugin list declared with ${looked.join(', ')}.` : '.')
            : message;
    return withUnreadableManifests(hint, unreadable, 'so whether they provide the config is not known')
        .message;
}

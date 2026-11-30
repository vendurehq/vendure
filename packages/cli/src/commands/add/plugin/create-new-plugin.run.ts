import { fail } from '@vendure/common/lib/command';
import fs from 'node:fs';
import path from 'node:path';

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
    const { plugins, unreadable } = enabledManifests();
    const lists = declaredPluginLists(plugins);
    let target: PluginListRef | VendureConfigRef | undefined;
    try {
        target = findPluginList(project, lists, { configFile: input.config });
    } catch (e) {
        if (e instanceof PluginListNotEditableError) {
            return fail(pluginListNotEditable, { location: e.location, reason: e.reason });
        }
        throw e;
    }
    if (!target) {
        try {
            target = new VendureConfigRef(project, input.config);
        } catch (e) {
            return fail(vendureConfigNotFound, { message: notFoundMessage(e, plugins, unreadable, lists) });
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
        modifiedFiles: await saveChanges(project, { organize: created, edited: [target.sourceFile] }),
    };
}

function notFoundMessage(
    e: unknown,
    plugins: ReturnType<typeof enabledManifests>['plugins'],
    unreadable: ReturnType<typeof enabledManifests>['unreadable'],
    lists: DeclaredPluginList[],
): string {
    const message = e instanceof Error ? e.message : String(e);
    if (!(e instanceof VendureConfigNotDeclaredError)) {
        // Several config files are in the source, or the user named a --config file that is not
        // there. Either way the user chose a file, so the resolver hint does not apply.
        return message;
    }
    // A config from a config resolver is not declared in the source. The resolver is not run:
    // saying which package or project owns it, and which plugin lists were looked for, is enough.
    const resolvers = configResolverOwners(plugins);
    const looked = lists.map(l => `${l.descriptor.function}() from ${l.descriptor.modules.join(' or ')}`);
    const hint = resolvers.length
        ? `${message} This project's config may come from the config resolver of ${resolvers.join(' or ')}. ` +
          'This command can add a plugin only to a VendureConfig declared in the source' +
          (looked.length ? `, or to a plugin list declared with ${looked.join(', ')}.` : '.')
        : message;
    return withUnreadableManifests(hint, unreadable, 'so whether they provide the config is not known')
        .message;
}

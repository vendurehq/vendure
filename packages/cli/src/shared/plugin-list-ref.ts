import type { PluginListDescriptor } from '@vendure/common/lib/command/manifest';
import { pluginListViolation } from '@vendure/common/lib/command/manifest';
import path from 'node:path';
import {
    ArrayLiteralExpression,
    CallExpression,
    Node,
    Project,
    SourceFile,
    SyntaxKind,
    Symbol as TsMorphSymbol,
} from 'ts-morph';

import type { ResolvedCommandManifest } from './resolve-cli-plugins.js';

/** A plugin list descriptor, and the package whose manifest declares it. */
export interface DeclaredPluginList {
    packageName: string;
    descriptor: PluginListDescriptor;
}

/**
 * Thrown by {@link findPluginList} when the source has a call the descriptor matches, but the CLI
 * cannot tell which array to add the plugin to, or the array is not a literal it can edit.
 */
export class PluginListNotEditableError extends Error {
    constructor(
        /** `file:line` of the call or property, relative to the project's root. */
        readonly location: string,
        readonly reason: string,
        /**
         * The ids of the calls to choose from, when the error is that nothing says which call to use.
         * `--extension` takes one of them.
         */
        readonly choices?: string[],
    ) {
        super(`${location}: ${reason}`);
        this.name = 'PluginListNotEditableError';
    }
}

/**
 * Thrown by {@link findPluginList} when `options.extension` is the id of no call the descriptors
 * match. Its message says which ids were found.
 */
export class PluginListIdNotFoundError extends Error {
    constructor(
        /** The id that was asked for. */
        readonly id: string,
        /** The ids the calls have, without repeats. A call with no readable id is not in it. */
        readonly found: string[],
    ) {
        super(
            found.length
                ? `the ids found are ${found.map(f => `"${f}"`).join(', ')}`
                : 'the project has no call to a plugin list function that has an id, and --extension only chooses between such calls',
        );
        this.name = 'PluginListIdNotFoundError';
    }
}

/** The plugin array the CLI adds a new plugin to, in a call that a descriptor matches. */
export class PluginListRef {
    constructor(
        readonly sourceFile: SourceFile,
        readonly array: ArrayLiteralExpression,
    ) {}

    addToPluginsArray(text: string) {
        this.array.addElement(text).formatText();
    }
}

/**
 * The descriptors of the enabled packages: the project's packages first, then those enabled for
 * the whole machine, each in the order given. It skips a descriptor with a violation, which a
 * manifest the build wrote never has.
 */
export function declaredPluginLists(plugins: ResolvedCommandManifest[]): DeclaredPluginList[] {
    const ordered = [
        ...plugins.filter(plugin => plugin.scope === 'project'),
        ...plugins.filter(plugin => plugin.scope !== 'project'),
    ];
    return ordered.flatMap(plugin =>
        (Array.isArray(plugin.manifest.pluginLists) ? plugin.manifest.pluginLists : [])
            .filter(descriptor => pluginListViolation(descriptor) === undefined)
            .map(descriptor => ({ packageName: plugin.packageName, descriptor })),
    );
}

/**
 * Finds the plugin list to add a plugin to: the calls in the project's source that the first
 * matching descriptor describes. It returns `undefined` when no descriptor matches a call, so the
 * caller can look for a `VendureConfig` instead. A single call is used whatever its id, so a
 * project that renamed its only list still works. With several calls, it picks the one whose
 * `idProperty` is the descriptor's `defaultId`. `configFile`, an absolute path, limits the search to
 * that one file.
 *
 * With `extension`, it picks the call whose `idProperty` is that id instead, whatever the number of
 * calls and the default, and looks in every descriptor that matches a call. It then never returns
 * `undefined`.
 *
 * It throws {@link PluginListNotEditableError} for a match it cannot edit safely, and
 * {@link PluginListIdNotFoundError} for an `extension` no call has. It changes nothing.
 */
export function findPluginList(
    project: Project,
    lists: DeclaredPluginList[],
    options: { configFile?: string; extension?: string } = {},
): PluginListRef | undefined {
    const root = project.getRootDirectories()[0]?.getPath() ?? process.cwd();
    const sourceFiles = project
        .getSourceFiles()
        .filter(sf => !options.configFile || sf.getFilePath() === options.configFile);
    const matches = lists
        .map(list => ({ list, calls: sourceFiles.flatMap(sf => matchingCalls(sf, list.descriptor)) }))
        .filter(match => match.calls.length > 0);
    if (options.extension !== undefined) {
        return pickExtension(matches, options.extension, root);
    }
    return matches.length ? pickList(matches[0].calls, matches[0].list, root) : undefined;
}

interface ListMatch {
    list: DeclaredPluginList;
    calls: CallExpression[];
}

function locationOf(node: Node, root: string): string {
    return `${path.relative(root, node.getSourceFile().getFilePath())}:${node.getStartLineNumber()}`;
}

/** The call with the id `extension`, in any descriptor's calls. */
function pickExtension(matches: ListMatch[], extension: string, root: string): PluginListRef {
    const chosen = matches.flatMap(({ list, calls }) =>
        calls.filter(call => listIdOf(call, list.descriptor) === extension).map(call => ({ list, call })),
    );
    if (chosen.length === 0) {
        const found = matches.flatMap(({ list, calls }) =>
            calls.map(call => listIdOf(call, list.descriptor)).filter((id): id is string => id !== undefined),
        );
        throw new PluginListIdNotFoundError(extension, [...new Set(found)]);
    }
    if (chosen.length > 1) {
        const where = chosen.map(({ call }) => locationOf(call, root)).join(', ');
        throw new PluginListNotEditableError(
            locationOf(chosen[0].call, root),
            `there are ${chosen.length} calls with the id "${extension}" (${where})`,
        );
    }
    return listRefOf(chosen[0].call, chosen[0].list.descriptor, root);
}

function pickList(calls: CallExpression[], list: DeclaredPluginList, root: string): PluginListRef {
    const { descriptor } = list;
    const where = (node: Node) => locationOf(node, root);
    const idOf = (c: CallExpression) => listIdOf(c, descriptor);

    let call = calls[0];
    if (calls.length > 1) {
        const defaults = descriptor.defaultId ? calls.filter(c => idOf(c) === descriptor.defaultId) : [];
        if (defaults.length !== 1) {
            const found = calls
                .map(c => {
                    const id = idOf(c);
                    return id !== undefined ? `"${id}" (${where(c)})` : where(c);
                })
                .join(', ');
            // The ids are a choice only when each call has its own.
            const ids = calls.map(idOf);
            const choices =
                defaults.length === 0 &&
                ids.every((id): id is string => id !== undefined) &&
                new Set(ids).size === ids.length
                    ? ids
                    : undefined;
            throw new PluginListNotEditableError(
                where(calls[0]),
                `there are ${calls.length} ${descriptor.function}() calls (${found}), and ` +
                    (descriptor.defaultId
                        ? `${defaults.length === 0 ? 'none' : 'more than one'} has the ${descriptor.idProperty} "${descriptor.defaultId}"`
                        : 'nothing says which one to add the plugin to'),
                choices,
            );
        }
        call = defaults[0];
    }
    return listRefOf(call, descriptor, root);
}

/** The array of the call's `property`, or an error when the call cannot be edited. */
function listRefOf(call: CallExpression, descriptor: PluginListDescriptor, root: string): PluginListRef {
    const where = (node: Node) => locationOf(node, root);
    const arg = call.getArguments()[0];
    if (!Node.isObjectLiteralExpression(arg)) {
        throw new PluginListNotEditableError(
            where(call),
            `the argument of ${descriptor.function}() is not an object literal`,
        );
    }
    const property = arg.getProperty(descriptor.property);
    if (!property) {
        throw new PluginListNotEditableError(
            where(arg),
            `the argument of ${descriptor.function}() has no "${descriptor.property}" property`,
        );
    }
    const initializer = property.asKind(SyntaxKind.PropertyAssignment)?.getInitializer();
    if (!initializer || !Node.isArrayLiteralExpression(initializer)) {
        throw new PluginListNotEditableError(
            where(property),
            `"${descriptor.property}" of ${descriptor.function}() is not an array literal`,
        );
    }
    return new PluginListRef(call.getSourceFile(), initializer);
}

/** The string value of the call's `idProperty`, or `undefined` when it has none. */
function listIdOf(call: CallExpression, descriptor: PluginListDescriptor): string | undefined {
    const arg = call.getArguments()[0];
    if (!descriptor.idProperty || !Node.isObjectLiteralExpression(arg)) {
        return undefined;
    }
    const initializer = arg
        .getProperty(descriptor.idProperty)
        ?.asKind(SyntaxKind.PropertyAssignment)
        ?.getInitializer();
    return initializer &&
        (Node.isStringLiteral(initializer) || Node.isNoSubstitutionTemplateLiteral(initializer))
        ? initializer.getLiteralValue()
        : undefined;
}

/**
 * The calls in a file to the descriptor's function, imported by name (also under another name) or
 * through a namespace import from one of its modules.
 */
function matchingCalls(sourceFile: SourceFile, descriptor: PluginListDescriptor): CallExpression[] {
    // The local symbols the imports bind, so a local variable that shadows the name is no match.
    const functions = new Set<TsMorphSymbol>();
    const namespaces = new Set<TsMorphSymbol>();
    for (const declaration of sourceFile.getImportDeclarations()) {
        // A type-only import brings in no function to call.
        if (declaration.isTypeOnly() || !descriptor.modules.includes(declaration.getModuleSpecifierValue())) {
            continue;
        }
        for (const named of declaration.getNamedImports()) {
            const symbol = (named.getAliasNode() ?? named.getNameNode()).getSymbol();
            if (!named.isTypeOnly() && named.getName() === descriptor.function && symbol) {
                functions.add(symbol);
            }
        }
        const namespace = declaration.getNamespaceImport()?.getSymbol();
        if (namespace) {
            namespaces.add(namespace);
        }
    }
    if (functions.size === 0 && namespaces.size === 0) {
        return [];
    }
    return sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression).filter(call => {
        const callee = call.getExpression();
        if (Node.isIdentifier(callee)) {
            const symbol = callee.getSymbol();
            return !!symbol && functions.has(symbol);
        }
        if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== descriptor.function) {
            return false;
        }
        const namespace = callee.getExpression().getSymbol();
        return !!namespace && namespaces.has(namespace);
    });
}

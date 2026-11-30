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
    ) {
        super(`${location}: ${reason}`);
        this.name = 'PluginListNotEditableError';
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
 * It throws {@link PluginListNotEditableError} for a match it cannot edit safely, and changes
 * nothing.
 */
export function findPluginList(
    project: Project,
    lists: DeclaredPluginList[],
    options: { configFile?: string } = {},
): PluginListRef | undefined {
    if (lists.length === 0) {
        return undefined;
    }
    const root = project.getRootDirectories()[0]?.getPath() ?? process.cwd();
    const sourceFiles = project
        .getSourceFiles()
        .filter(sf => !options.configFile || sf.getFilePath() === options.configFile);
    for (const list of lists) {
        const calls = sourceFiles.flatMap(sf => matchingCalls(sf, list.descriptor));
        if (calls.length) {
            return pickList(calls, list, root);
        }
    }
    return undefined;
}

function pickList(calls: CallExpression[], list: DeclaredPluginList, root: string): PluginListRef {
    const { descriptor } = list;
    const where = (node: Node) =>
        `${path.relative(root, node.getSourceFile().getFilePath())}:${node.getStartLineNumber()}`;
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
            throw new PluginListNotEditableError(
                where(calls[0]),
                `there are ${calls.length} ${descriptor.function}() calls (${found}), and ` +
                    (descriptor.defaultId
                        ? `${defaults.length === 0 ? 'none' : 'more than one'} has the ${descriptor.idProperty} "${descriptor.defaultId}"`
                        : 'nothing says which one to add the plugin to'),
            );
        }
        call = defaults[0];
    }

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

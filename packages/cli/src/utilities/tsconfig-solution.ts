import fs from 'node:fs';
import path from 'node:path';
import { ts } from 'ts-morph';

/** The config that holds the application's own source, which a solution `tsconfig.json` references. */
const APP_TSCONFIG_NAME = 'tsconfig.app.json';

/**
 * The tsconfig files that a solution-style tsconfig references, or `undefined` when the file is
 * not one. A solution tsconfig lists no files of its own (`"files": []`) and only references the
 * configs that do, such as `tsconfig.app.json`. A reference to a directory names the
 * `tsconfig.json` in it. Only the references that exist are returned, with the app config first,
 * and the others in the order they are listed.
 */
export function getSolutionReferences(tsConfigPath: string): string[] | undefined {
    const { config } = ts.readConfigFile(tsConfigPath, file =>
        fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : undefined,
    );
    if (!isSolutionConfig(config)) {
        return undefined;
    }
    const references = (config.references as Array<{ path?: unknown }>)
        .map(reference => (typeof reference?.path === 'string' ? reference.path : undefined))
        .filter((reference): reference is string => reference !== undefined)
        .map(reference => {
            const resolved = path.resolve(path.dirname(tsConfigPath), reference);
            return fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()
                ? path.join(resolved, 'tsconfig.json')
                : resolved;
        })
        .filter(reference => fs.existsSync(reference));
    return [
        ...references.filter(reference => path.basename(reference) === APP_TSCONFIG_NAME),
        ...references.filter(reference => path.basename(reference) !== APP_TSCONFIG_NAME),
    ];
}

/**
 * The tsconfig that holds the compiler options and the source of a project. A solution tsconfig
 * has neither, so this is a config it references, followed through nested solution configs: the
 * one that includes `sourceFile`, else the app config, else the first one. Any other tsconfig,
 * and a solution with no existing reference, is returned as it is.
 */
export function resolveSolutionTsConfig(
    tsConfigPath: string,
    sourceFile?: string,
    seen = new Set<string>(),
): string {
    const absolute = path.resolve(tsConfigPath);
    if (seen.has(absolute) || !fs.existsSync(absolute)) {
        return tsConfigPath;
    }
    seen.add(absolute);
    const references = getSolutionReferences(absolute);
    if (!references?.length) {
        return tsConfigPath;
    }
    const owner = sourceFile ? references.find(reference => includesFile(reference, sourceFile)) : undefined;
    return resolveSolutionTsConfig(owner ?? references[0], sourceFile, seen);
}

/** Whether a tsconfig, or a solution tsconfig through its references, includes a source file. */
function includesFile(tsConfigPath: string, sourceFile: string, seen = new Set<string>()): boolean {
    if (seen.has(tsConfigPath)) {
        return false;
    }
    seen.add(tsConfigPath);
    const references = getSolutionReferences(tsConfigPath);
    if (references) {
        return references.some(reference => includesFile(reference, sourceFile, seen));
    }
    try {
        const parsed = ts.getParsedCommandLineOfConfigFile(
            tsConfigPath,
            {},
            { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
        );
        const target = path.resolve(sourceFile);
        return parsed?.fileNames.some(fileName => path.resolve(fileName) === target) ?? false;
    } catch {
        return false;
    }
}

function isSolutionConfig(config: unknown): config is { files: []; references: unknown[] } {
    if (typeof config !== 'object' || config === null) {
        return false;
    }
    const { files, include, references } = config as Record<string, unknown>;
    return (
        Array.isArray(references) &&
        references.length > 0 &&
        Array.isArray(files) &&
        files.length === 0 &&
        (include === undefined || (Array.isArray(include) && include.length === 0))
    );
}

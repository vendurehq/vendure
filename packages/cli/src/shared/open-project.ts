import path from 'node:path';

import { getTsMorphProject } from '../utilities/ast-utils.js';

import { findConfigDeclarationBySyntax, localModuleResolution } from './find-config-by-syntax.js';
import { VendureConfigRef } from './vendure-config-ref.js';

/** The CLI wants the source files, not only the compiled .js files. */
function sourceCompilerOptions(cwd: string) {
    return { rootDir: path.resolve(cwd, 'src') };
}

/**
 * Opens the project in `cwd`, the current directory by default, with ts-morph. Unlike `analyzeProject`, it prints
 * nothing, so a command's `run` can use it.
 */
export async function openProject(cwd: string = process.cwd()) {
    const { project, tsConfigPath, vendureTsConfig } = await getTsMorphProject(
        { compilerOptions: sourceCompilerOptions(cwd) },
        undefined,
        cwd,
    );
    return { project, tsConfigPath, vendureTsConfig };
}

/**
 * Opens the project in `cwd`, the current directory by default, to find its `VendureConfig`.
 *
 * To resolve the types of the project's dependencies takes seconds, and a config is almost always
 * declared as `const config: VendureConfig`. So it first opens the project's own files only, and
 * looks for that declaration. When this settles which config the project has, it returns the `ref`.
 * In any other case, also when it finds no config or several, it opens the project in full and
 * returns no `ref`, so the caller finds the config, or reports the error, by the types.
 */
export async function openConfigProject(configFile?: string, cwd: string = process.cwd()) {
    const compilerOptions = sourceCompilerOptions(cwd);
    try {
        const opened = await getTsMorphProject(
            { compilerOptions, resolutionHost: localModuleResolution, skipLoadingLibFiles: true },
            undefined,
            cwd,
        );
        const ref = new VendureConfigRef(
            opened.project,
            configFile,
            findConfigDeclarationBySyntax(opened.project),
        );
        if (ref.getConfigObjectVariableName()) {
            return { ...opened, ref };
        }
    } catch {
        // Whatever stops the quick pass must not stop the command: the full project gives the
        // result, or the error to report. The spec says which projects need it.
    }
    return { ...(await getTsMorphProject({ compilerOptions }, undefined, cwd)), ref: undefined };
}

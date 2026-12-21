import path from 'node:path';

import { getTsMorphProject } from '../utilities/ast-utils.js';

/**
 * Opens the project in `cwd`, the current directory by default, with ts-morph. Unlike `analyzeProject`, it prints
 * nothing, so a command's `run` can use it.
 */
export async function openProject(cwd: string = process.cwd()) {
    const { project, tsConfigPath, vendureTsConfig } = await getTsMorphProject(
        {
            compilerOptions: {
                // The CLI wants the source files, not only the compiled .js files.
                rootDir: path.resolve(cwd, 'src'),
            },
        },
        undefined,
        cwd,
    );
    return { project, tsConfigPath, vendureTsConfig };
}

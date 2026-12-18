import path from 'node:path';
import { Project, SourceFile } from 'ts-morph';

import { defaultManipulationSettings } from '../../../constants.js';

import { findTsConfig } from './find-ts-config.js';

/** Directories a codemod never touches. */
export const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.git']);

export interface LoadedProject {
    project: Project;
    projectDir: string;
    tsConfigPath: string;
    /** The project's own TypeScript files, without declaration files and skipped directories */
    sourceFiles: SourceFile[];
}

/**
 * Loads the TypeScript project a codemod runs on, from the nearest tsconfig.json at or above
 * the target path (the current working directory when it is omitted). Throws a readable error
 * when the project cannot be loaded.
 */
export function loadProject(targetPath?: string): LoadedProject {
    const projectDir = path.resolve(targetPath ?? process.cwd());
    const tsConfigPath = findTsConfig(projectDir);
    let project: Project;
    try {
        project = new Project({
            tsConfigFilePath: tsConfigPath,
            manipulationSettings: defaultManipulationSettings,
            compilerOptions: {
                skipLibCheck: true,
            },
        });
        project.enableLogging(false);
    } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        throw new Error(
            `Could not load TypeScript project: ${message}\n` +
                `Searched in: ${projectDir}\n` +
                `Make sure the tsconfig.json at ${tsConfigPath} is valid.`,
        );
    }
    const sourceFiles = project.getSourceFiles().filter(sf => isProjectFile(sf.getFilePath(), projectDir));
    return { project, projectDir, tsConfigPath, sourceFiles };
}

export function isProjectFile(filePath: string, projectDir: string): boolean {
    if (!filePath.startsWith(projectDir + path.sep) || filePath.endsWith('.d.ts')) {
        return false;
    }
    return !path
        .relative(projectDir, filePath)
        .split(path.sep)
        .some(segment => SKIPPED_DIRECTORIES.has(segment));
}

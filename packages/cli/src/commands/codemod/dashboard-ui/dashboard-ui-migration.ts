import path from 'node:path';
import { Project } from 'ts-morph';

import { defaultManipulationSettings } from '../../../constants.js';
import { findTsConfig } from '../shared/find-ts-config.js';
import { isProjectFile } from '../shared/load-project.js';
import { report } from '../shared/report.js';

import { transformAccordionProps } from './transforms/accordion-props.js';
import { transformAsChildToRender } from './transforms/as-child-to-render.js';
import { transformFormComponents } from './transforms/form-components.js';
import { transformImportConsolidation } from './transforms/import-consolidation.js';
import { transformPageActionBar } from './transforms/page-action-bar.js';
import { transformSelectItemsProp } from './transforms/select-items-prop.js';
import { transformUseChannel } from './transforms/use-channel.js';

/**
 * Runs all dashboard UI migration transforms on every .tsx file in the project, and the
 * useChannel one also on the .ts files, where a project may have its own hooks.
 *
 * @param targetPath — Optional absolute path to the project directory.
 *                     If omitted, uses the current working directory.
 *
 * Creates its own ts-morph Project directly instead of using getTsMorphProject(),
 * because that function does vendure-specific monorepo/package.json detection
 * which fails in external projects. The codemod just needs to load TSX files.
 *
 * Transform order matters:
 * 1. asChild → render prop — must run before import consolidation so the
 *    `asChild` attribute is gone before imports are rewritten.
 * 2. FormField → FormFieldWrapper — removes old form imports and adds
 *    FormFieldWrapper. Must run before import consolidation so that any
 *    remaining form imports from third-party sources get caught.
 * 3. Import consolidation — rewrites @radix-ui/*, @vendure-io/ui, @base-ui
 *    imports to @vendure/dashboard. Runs after JSX transforms so it sees the
 *    final set of needed imports. Also rewrites namespace member access sites.
 * 4. Accordion prop removal — independent, order doesn't matter.
 * 5. Select items warning — read-only, no mutations.
 * 6. useChannel → useScope, and the children of PageActionBarLeft and PageActionBarRight directly in
 *    PageActionBar — independent. What has no single replacement gets a TODO(vendure-v4) comment.
 */
export async function dashboardUiMigration(targetPath?: string) {
    report.progress('Analyzing project...');

    const projectDir = targetPath ?? process.cwd();
    const tsConfigPath = findTsConfig(projectDir, ['tsconfig.dashboard.json', 'tsconfig.json']);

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
        report.info('Failed to initialize project');
        const message = e instanceof Error ? e.message : String(e);
        throw new Error(
            `Could not load TypeScript project: ${message}\n` +
                `Searched in: ${projectDir}\n` +
                `Make sure the tsconfig.json at ${tsConfigPath} is valid.`,
        );
    }

    const resolvedProjectDir = path.resolve(projectDir) + path.sep;
    let sourceFiles = project
        .getSourceFiles()
        .filter(sf => sf.getFilePath().endsWith('.tsx') && sf.getFilePath().startsWith(resolvedProjectDir));

    // If no TSX files were picked up by the tsconfig, scan the directory
    // tree manually and add them. This handles cases where the tsconfig
    // include patterns don't cover dashboard extension files.
    if (sourceFiles.length === 0) {
        const glob = path.join(projectDir, '**/*.tsx');
        project.addSourceFilesAtPaths(glob);
        sourceFiles = project
            .getSourceFiles()
            .filter(
                sf => sf.getFilePath().endsWith('.tsx') && sf.getFilePath().startsWith(resolvedProjectDir),
            );
    }

    const hookFiles = project
        .getSourceFiles()
        .filter(
            sf =>
                sf.getFilePath().endsWith('.ts') &&
                isProjectFile(sf.getFilePath(), path.resolve(projectDir)) &&
                sf.getFullText().includes('useChannel'),
        );

    report.info(`Found ${sourceFiles.length} TSX files (using ${tsConfigPath})`);

    if (sourceFiles.length + hookFiles.length === 0) {
        report.info(`No .tsx files found in ${projectDir}`);
        return;
    }

    let totalChanges = 0;
    let totalFlags = 0;
    let filesChanged = 0;

    for (const sourceFile of [...sourceFiles, ...hookFiles]) {
        const filePath = sourceFile.getFilePath();
        let fileChanges = 0;
        let fileFlags = 0;

        try {
            if (filePath.endsWith('.tsx')) {
                fileChanges += transformAsChildToRender(sourceFile);
                fileChanges += transformFormComponents(sourceFile);
                fileChanges += transformImportConsolidation(sourceFile);
                fileChanges += transformAccordionProps(sourceFile);
                fileChanges += transformSelectItemsProp(sourceFile);
            }
            for (const transform of [transformUseChannel, transformPageActionBar]) {
                const result = transform(sourceFile);
                fileChanges += result.changes;
                fileFlags += result.flagged;
            }
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            report.warn(`Error processing ${filePath}: ${message}`);
            continue;
        }

        if (fileChanges + fileFlags > 0) {
            totalChanges += fileChanges;
            totalFlags += fileFlags;
            filesChanged++;
            report.info(`Updated: ${filePath} (${fileChanges} changes, ${fileFlags} flagged)`);
        }
    }

    if (totalChanges + totalFlags > 0) {
        report.progress('Saving changes...');
        await project.save();
        report.info(`Done! ${totalChanges} changes across ${filesChanged} files`);
        if (totalFlags > 0) {
            report.warn(
                `${totalFlags} places need a manual update. Search for "TODO(vendure-v4)" to find them.`,
            );
        }
    } else {
        report.info('No v3 dashboard patterns found. Your code is already up to date!');
    }
}

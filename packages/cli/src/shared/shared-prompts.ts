import { spinner } from '@clack/prompts';
import { Project } from 'ts-morph';

import { selectTsConfigFile } from '../utilities/ast-utils.js';
import { pauseForPromptDisplay } from '../utilities/utils.js';

import { openConfigProject } from './open-project.js';
import { VendureConfigRef } from './vendure-config-ref.js';
import { VendurePluginRef } from './vendure-plugin-ref.js';

/**
 * The `openProject` option of `loadProjectConfig`, for a command that shows a spinner while it
 * analyzes the project.
 */
export function openAnalyzedProject(options: Parameters<typeof analyzeProject>[0]) {
    return async () => {
        const { project, vendureTsConfig, ref } = await analyzeProject(options);
        return { project, tsConfigPath: vendureTsConfig, ref };
    };
}

export async function analyzeProject(options: {
    providedVendurePlugin?: VendurePluginRef;
    cancelledMessage?: string;
    config?: string;
}) {
    const providedVendurePlugin = options.providedVendurePlugin;
    let project = providedVendurePlugin?.classDeclaration.getProject();
    let tsConfigPath: string | undefined;
    let vendureTsConfig: string | undefined;
    let rootTsConfig: string | undefined;
    let isMonorepo: boolean | undefined;
    let ref: VendureConfigRef | undefined;

    if (!providedVendurePlugin) {
        const projectSpinner = spinner();
        // Throws before the spinner starts when there is no tsconfig.
        selectTsConfigFile();
        projectSpinner.start('Analyzing project...');
        await pauseForPromptDisplay();
        const result = await openConfigProject(options.config);
        project = result.project;
        tsConfigPath = result.tsConfigPath;
        vendureTsConfig = result.vendureTsConfig;
        rootTsConfig = result.rootTsConfig;
        isMonorepo = result.isMonorepo;
        ref = result.ref;
        projectSpinner.stop('Project analyzed');
    }
    return {
        project: project as Project,
        tsConfigPath,
        vendureTsConfig,
        rootTsConfig,
        isMonorepo,
        config: options.config,
        /** Only when the config was found without its types. See {@link openConfigProject}. */
        ref,
    };
}

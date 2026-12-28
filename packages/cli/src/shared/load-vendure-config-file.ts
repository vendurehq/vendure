import type { VendureConfig } from '@vendure/core';
import { createRequire } from 'node:module';
import path from 'node:path';
import { register as registerTsConfigPaths } from 'tsconfig-paths';

import { selectTsConfigFile } from '../utilities/ast-utils.js';
import { resolveSolutionTsConfig } from '../utilities/tsconfig-solution.js';

import {
    findNearestTsConfig,
    getTsConfigPathMappings,
    isTypeScriptRegistered,
    registerTypeScript,
} from './register-typescript.js';
import { VendureConfigRef } from './vendure-config-ref.js';

export async function loadVendureConfigFile(
    vendureConfig: VendureConfigRef,
    providedTsConfigPath?: string,
): Promise<VendureConfig> {
    const configFilePath = vendureConfig.sourceFile.getFilePath();
    await prepareToRequireConfig(configFilePath, providedTsConfigPath);
    const exportedVarName = vendureConfig.getConfigObjectVariableName();
    if (!exportedVarName) {
        throw new Error(
            `${configFilePath} declares no variable of the type VendureConfig. ` +
                `Annotate the exported config: "export const config: VendureConfig = { ... }".`,
        );
    }
    // The TypeScript hook registered above applies to `require` only, not to `import()`.
    const configModule = createRequire(import.meta.url)(configFilePath);
    if (configModule[exportedVarName] === undefined) {
        throw new Error(
            `${configFilePath} declares the VendureConfig "${exportedVarName}", but does not export it ` +
                `under that name. Change the declaration to "export const ${exportedVarName}: VendureConfig = ...".`,
        );
    }
    return configModule[exportedVarName];
}

/**
 * Loads `.env`, and registers the TypeScript hook with the project's tsconfig and its path
 * mappings, so the project's TypeScript files, such as its migrations, can be required.
 */
export async function prepareToRequireProjectFiles(projectDir: string): Promise<void> {
    const packageJsonPath = path.join(projectDir, 'package.json');
    if (!findNearestTsConfig(projectDir)) {
        // A project with no tsconfig has no TypeScript files to register the hook for.
        await import('dotenv/config');
        return;
    }
    await prepareToRequireConfig(packageJsonPath);
}

/**
 * Requires a TypeScript or JavaScript module the way a config file is required: it loads `.env`,
 * and registers the TypeScript hook with the tsconfig nearest the file and its path mappings,
 * first. Returns the module's exports.
 */
export async function requireProjectModule(filePath: string): Promise<Record<string, unknown>> {
    await prepareToRequireConfig(filePath);
    return createRequire(import.meta.url)(filePath) as Record<string, unknown>;
}

/**
 * Loads the Vendure config from a known file, without parsing the project with ts-morph, which can
 * take seconds. The config is the export named `config`, or else the only export that has
 * `dbConnectionOptions`. Returns `undefined` when that does not identify one export, so the caller
 * can fall back to {@link loadVendureConfigFile}.
 */
export async function loadVendureConfigFromPath(configFilePath: string): Promise<VendureConfig | undefined> {
    const configModule = await requireProjectModule(configFilePath);
    if (isVendureConfig(configModule.config)) {
        return configModule.config;
    }
    const configs = Object.values(configModule).filter(isVendureConfig);
    return configs.length === 1 ? configs[0] : undefined;
}

/**
 * Whether a value is taken to be a `VendureConfig`: an object with a `dbConnectionOptions`
 * property. Nothing else is checked.
 */
export function isVendureConfig(value: unknown): value is VendureConfig {
    return typeof value === 'object' && value !== null && 'dbConnectionOptions' in value;
}

/** The tsconfig files whose path mappings, if any, are registered in this process. */
const preparedTsConfigs = new Set<string>();

/**
 * Loads `.env`, and prepares the process to require a file under the tsconfig nearest to it. It
 * registers the TypeScript hook with that tsconfig's compiler options, unless a hook is already
 * registered. It registers the tsconfig's path mappings once per tsconfig.
 */
async function prepareToRequireConfig(configFilePath: string, providedTsConfigPath?: string) {
    await import('dotenv/config');
    // Find the nearest tsconfig to the actual VendureConfig file.
    // This is important in monorepos where each package has its own tsconfig
    // that may extend a base config with path mappings.
    const nearestTsConfig = findNearestTsConfig(path.dirname(configFilePath));

    let tsConfigPath: string;
    if (nearestTsConfig) {
        // Prefer the nearest tsconfig (package-level config). A solution tsconfig has no compiler
        // options or path mappings of its own: they are in the config it references.
        tsConfigPath = resolveSolutionTsConfig(nearestTsConfig, configFilePath);
    } else if (providedTsConfigPath) {
        // Fall back to provided path
        tsConfigPath = path.resolve(providedTsConfigPath);
    } else {
        // Last resort: select from the config file's directory
        const configDir = path.dirname(configFilePath);
        tsConfigPath = path.join(configDir, selectTsConfigFile(configDir));
    }

    // Each registration of tsconfig-paths wraps the module resolver once more, so a tsconfig is
    // read and its mappings registered only the first time it is seen.
    const tsConfigKey = path.resolve(tsConfigPath);
    if (preparedTsConfigs.has(tsConfigKey)) {
        return;
    }

    if (isTypeScriptRegistered()) {
        // The hook may already be registered, by the CLI itself or for an earlier project. The
        // path mappings are still registered: they belong to this config file's tsconfig.
        const pathMappings = getTsConfigPathMappings(tsConfigPath);
        if (pathMappings) {
            registerTsConfigPaths(pathMappings);
        }
    } else {
        // Also registers the tsconfig's path mappings.
        registerTypeScript({ tsconfigPath: tsConfigPath });
    }
    // Recorded last, so a tsconfig that failed to load is read again next time.
    preparedTsConfigs.add(tsConfigKey);
}

export type Logger = {
    info: (message: string) => void;
    warn: (message: string) => void;
    debug: (message: string) => void;
    error: (message: string) => void;
};

export type PluginInfo = {
    name: string;
    pluginPath: string;
    dashboardEntryPath: string | undefined;
    /** The original source path of the plugin, only set for local plugins that are compiled */
    sourcePluginPath?: string;
};

export type GetCompiledConfigPathFn = (params: {
    inputRootDir: string;
    outputPath: string;
    configFileName: string;
}) => string;

export type TransformTsConfigPathMappingsFn = (params: {
    phase: 'compiling' | 'loading';
    alias: string;
    patterns: string[];
}) => string[];

/**
 * @description
 * The PathAdapter interface allows customization of how paths are handled
 * when compiling the Vendure config and its imports.
 *
 * It enables support for more complex repository structures, such as
 * monorepos, where the Vendure server configuration file may not
 * be located in the root directory of the project.
 *
 * If you get compilation errors like "Error loading Vendure config: Cannot find module",
 * you probably need to provide a custom `pathAdapter` to resolve the paths correctly.
 *
 * This can take some trial-and-error. Try logging values from the functions to figure out
 * the exact settings that you need for your repo setup.
 *
 * @example
 * ```ts
 * vendureDashboardPlugin({
 *     pathAdapter: {
 *         getCompiledConfigPath: ({ inputRootDir, outputPath, configFileName }) => {
 *             const projectName = inputRootDir.split('/libs/')[1].split('/')[0];
 *             const pathAfterProject = inputRootDir.split(`/libs/${projectName}`)[1];
 *             const compiledConfigFilePath = `${outputPath}/${projectName}${pathAfterProject}`;
 *             return path.join(compiledConfigFilePath, configFileName);
 *         },
 *         transformTsConfigPathMappings: ({ phase, patterns }) => {
 *             // "loading" phase is when the compiled Vendure code is being loaded by
 *             // the plugin, in order to introspect the configuration of your app.
 *             if (phase === 'loading') {
 *                 // Targets that name a `.ts` file are renamed to the compiled `.js` file for you.
 *                 return patterns.map((p) => p.replace('libs/', ''));
 *             }
 *             return patterns;
 *         },
 *     },
 *     // ...
 * }),
 * ```
 *
 * @docsCategory vite-plugin
 * @docsPage vendureDashboardPlugin
 * @since 3.4.0
 */
export interface PathAdapter {
    /**
     * @description
     * A function to determine the path to the compiled Vendure config file.
     */
    getCompiledConfigPath?: GetCompiledConfigPathFn;
    /**
     * If your project makes use of the TypeScript `paths` configuration, the compiler will
     * attempt to use these paths when compiling the Vendure config and its imports.
     */
    transformTsConfigPathMappings?: TransformTsConfigPathMappingsFn;
    /**
     * @description
     * The root directory used to compute relative output paths when compiling
     * TypeScript files. Compiled files preserve their directory structure
     * relative to this root.
     *
     * In monorepos this should typically be set to the workspace root (where
     * the base `tsconfig.json` lives), so that a config file at
     * `apps/server/src/vendure-config.ts` outputs to
     * `{outputPath}/apps/server/src/vendure-config.js`.
     *
     * Defaults to the deepest directory containing the `vendureConfigPath`
     * file and every local file it imports. When every import sits at or
     * below the config, that is the config's own directory and the compiled
     * config lands at the output root; an import from above widens the root
     * so nothing is emitted outside `outputPath`.
     *
     * @since 3.6.0
     */
    sourceRoot?: string;
}

/**
 * @description
 * How the dashboard app itself is served:
 *
 * - `bundle`: from the pre-built bundle in `dist/bundle`, which `vite.lib.config.mts`
 *   builds at publish time. This is the only mode for projects that install the package.
 * - `source`: from the TypeScript source, with HMR on the dashboard's own files. Only for
 *   developing the dashboard in the Vendure repo, where `dist/bundle` is not built. Turned
 *   on with the `VENDURE_DASHBOARD_FROM_SOURCE=true` environment variable.
 *
 * @internal
 */
export type DashboardMode = 'bundle' | 'source';

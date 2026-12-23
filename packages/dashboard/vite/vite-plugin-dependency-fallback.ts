import fs from 'node:fs';
import path from 'node:path';
import { Plugin } from 'vite';

/**
 * @description
 * Resolves the packages that dashboard extension code imports without declaring them, such as
 * `lucide-react`, from the `@vendure/dashboard` package. It covers only the packages that
 * `@vendure/dashboard` declares in its `dependencies`.
 *
 * npm puts the dashboard's dependencies at the top of `node_modules`, where every extension finds
 * them. A strict `node_modules` layout (pnpm) hides them from any package that does not declare them.
 *
 * The plugin has no `enforce`, so its `resolveId` runs after Vite's own resolver, and only for an
 * import which that resolver could not find. A version that the plugin or the project declares is
 * therefore used. The packages that must have one instance (see `sharedPackageNames`) do not go
 * through this fallback: `viteConfigPlugin` lists them in `resolve.dedupe`.
 */
export function dependencyFallbackPlugin({ packageRoot }: { packageRoot: string }): Plugin {
    const packageJsonPath = path.join(packageRoot, 'package.json');
    const { dependencies = {} } = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
    const dashboardDependencies = new Set(Object.keys(dependencies));
    return {
        name: 'vendure:dependency-fallback',
        resolveId(source, importer, options) {
            if (!importer || !dashboardDependencies.has(getPackageName(source))) {
                return;
            }
            return this.resolve(source, packageJsonPath, { ...options, skipSelf: true });
        },
    };
}

/** `@scope/name/sub/path` -> `@scope/name` */
function getPackageName(source: string): string {
    return source
        .split('/')
        .slice(0, source.startsWith('@') ? 2 : 1)
        .join('/');
}

import fs from 'node:fs';
import path from 'node:path';
import { Plugin } from 'vite';

/**
 * @description
 * Resolves the packages that dashboard extension code imports without declaring them, such as
 * `lucide-react`, from the `@vendure/dashboard` package. It covers only the packages that
 * `@vendure/dashboard` declares in its `dependencies`.
 *
 * Without this, such an import gets whichever version `node_modules` has within reach. With npm, that
 * can be the version of another app in the same workspace, such as a storefront. In a strict
 * `node_modules` layout (pnpm), it can also be none.
 *
 * A version that the extension's own package or the project declares is used, unless it is not
 * installed. The packages that must have one instance (see `sharedPackageNames`) always come from
 * the dashboard: `viteConfigPlugin` lists them in `resolve.dedupe`.
 */
export function dependencyFallbackPlugin({ packageRoot }: { packageRoot: string }): Plugin {
    const packageJsonPath = path.join(packageRoot, 'package.json');
    const { dependencies = {} }: PackageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
    const dashboardDependencies = new Set(Object.keys(dependencies));
    const declaredPackages = createDeclaredPackagesReader();
    return {
        name: 'vendure:dependency-fallback',
        // Before Vite's own resolver, which would accept an undeclared package of any version
        enforce: 'pre',
        async resolveId(source, importer, options) {
            const packageName = getPackageName(source);
            if (!importer || !dashboardDependencies.has(packageName)) {
                return;
            }
            const importerFile = importer.split('?')[0];
            if (!path.isAbsolute(importerFile)) {
                return;
            }
            const resolveOptions = { ...options, skipSelf: true };
            if (declaredPackages(path.dirname(importerFile)).has(packageName)) {
                const declared = await this.resolve(source, importer, resolveOptions);
                if (declared) {
                    return declared;
                }
            }
            return this.resolve(source, packageJsonPath, resolveOptions);
        },
    };
}

/**
 * Returns a function that gives the packages which the code in a directory may import: those that
 * the package.json files above it declare, and the packages of these files themselves. The search
 * ends at `node_modules`, so that an installed package does not get the packages of the project.
 *
 * Each package.json is read once: a change to it takes effect when the dev server restarts.
 */
function createDeclaredPackagesReader(): (dir: string) => Set<string> {
    const cache = new Map<string, Set<string>>();
    return function read(dir: string): Set<string> {
        const cached = cache.get(dir);
        if (cached) {
            return cached;
        }
        const parent = path.dirname(dir);
        const isTop = parent === dir || path.basename(dir) === 'node_modules';
        const declared = new Set(isTop ? [] : read(parent));
        const packageJson = isTop ? undefined : readPackageJson(path.join(dir, 'package.json'));
        if (packageJson) {
            for (const name of [
                packageJson.name,
                ...Object.keys(packageJson.dependencies ?? {}),
                ...Object.keys(packageJson.devDependencies ?? {}),
                ...Object.keys(packageJson.peerDependencies ?? {}),
                ...Object.keys(packageJson.optionalDependencies ?? {}),
            ]) {
                if (name) {
                    declared.add(name);
                }
            }
        }
        cache.set(dir, declared);
        return declared;
    };
}

interface PackageJson {
    name?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
}

/** A file that is missing or is not valid JSON, for example one outside the project, declares nothing. */
function readPackageJson(file: string): PackageJson | undefined {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch {
        return undefined;
    }
}

/** `@scope/name/sub/path` -> `@scope/name` */
function getPackageName(source: string): string {
    return source
        .split('/')
        .slice(0, source.startsWith('@') ? 2 : 1)
        .join('/');
}

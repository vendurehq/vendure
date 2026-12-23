import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { build, createServer, Rolldown, ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { viteConfigPlugin } from '../vite-plugin-config.js';
import { dependencyFallbackPlugin } from '../vite-plugin-dependency-fallback.js';

/**
 * Resolves imports with a real Vite server in a strict `node_modules` layout, like pnpm's: every
 * package is in a directory of its own, together with the packages that it declares.
 */
describe('dependencyFallbackPlugin', () => {
    let dir: string;
    let store: string;
    let packageRoot: string;
    let server: ViteDevServer;
    let extensionFile: string;
    let projectFile: string;

    beforeAll(async () => {
        dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vdb-dependency-fallback-')));
        store = path.join(dir, 'node_modules/.store');

        packageRoot = await addPackage('dashboard', '@vendure/dashboard', {
            dependencies: { icons: '2.0.0', '@scope/table': '2.0.0', charts: '2.0.0', react: '2.0.0' },
        });
        await addPackage('dashboard', 'icons');
        await addPackage('dashboard', '@scope/table');
        await addPackage('dashboard', 'charts');
        await addPackage('dashboard', 'react');
        await addPackage('dashboard', 'undeclared');

        extensionFile = path.join(
            await addPackage('plugin', 'plugin', {
                peerDependencies: { '@scope/table': '1.0.0', react: '1.0.0' },
            }),
            'index.js',
        );
        await addPackage('plugin', '@scope/table');
        await addPackage('plugin', 'react');

        // A workspace in which npm put the packages of a storefront at the top of node_modules
        for (const name of ['charts', 'icons']) {
            await fs.outputJson(path.join(dir, 'node_modules', name, 'package.json'), {
                name,
                main: 'index.js',
            });
            await fs.outputFile(path.join(dir, 'node_modules', name, 'index.js'), 'export {};');
        }
        await fs.outputJson(path.join(dir, 'package.json'), { dependencies: { icons: '1.0.0' } });
        await fs.outputJson(path.join(dir, 'apps/server/package.json'), { name: 'server' });
        projectFile = path.join(dir, 'apps/server/src/dashboard/index.js');
        await fs.outputFile(projectFile, '');

        server = await createServer({
            configFile: false,
            logLevel: 'silent',
            cacheDir: path.join(dir, '.vite'),
            plugins: [viteConfigPlugin({ packageRoot }), dependencyFallbackPlugin({ packageRoot })],
            server: { middlewareMode: true, ws: false, watch: null },
            // The packages are resolved to their files, not to pre-bundled copies
            environments: { client: { optimizeDeps: { noDiscovery: true, include: [] } } },
        });
    });

    afterAll(async () => {
        await server?.close();
        if (store) {
            await fs.remove(path.resolve(store, '../..'));
        }
    });

    async function addPackage(owner: string, name: string, packageJson = {}): Promise<string> {
        const dir = path.join(store, owner, 'node_modules', name);
        await fs.outputJson(path.join(dir, 'package.json'), { name, main: 'index.js', ...packageJson });
        await fs.outputFile(path.join(dir, 'index.js'), 'export {};');
        await fs.outputFile(path.join(dir, 'sub/path.js'), 'export {};');
        return dir;
    }

    /** Returns the file that `source` resolves to, relative to the store. */
    async function resolve(source: string, importer: string): Promise<string | undefined> {
        const resolved = await server.environments.client.pluginContainer.resolveId(source, importer);
        return resolved ? path.relative(store, resolved.id.split('?')[0]).replace(/\\/g, '/') : undefined;
    }

    it('resolves a package that the plugin does not declare from the dashboard', async () => {
        expect(await resolve('charts', extensionFile)).toBe('dashboard/node_modules/charts/index.js');
        expect(await resolve('charts/sub/path.js', extensionFile)).toBe(
            'dashboard/node_modules/charts/sub/path.js',
        );
    });

    it('resolves a package that the project does not declare from the dashboard', async () => {
        expect(await resolve('@scope/table', projectFile)).toBe(
            'dashboard/node_modules/@scope/table/index.js',
        );
    });

    // Else the extension gets the version of another app in the workspace, such as a storefront
    it('does not use a version within reach that nobody above the importer declares', async () => {
        expect(await resolve('charts', projectFile)).toBe('dashboard/node_modules/charts/index.js');
    });

    it('keeps the version that a package.json above the project code declares', async () => {
        expect(await resolve('icons', projectFile)).toBe('../icons/index.js');
    });

    it('does not apply the declarations of the project to an installed package', async () => {
        expect(await resolve('icons', extensionFile)).toBe('dashboard/node_modules/icons/index.js');
    });

    it.each(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'])(
        'keeps a version that is declared in %s',
        async field => {
            const app = path.join(dir, 'apps', field);
            await fs.outputJson(path.join(app, 'package.json'), { [field]: { charts: '1.0.0' } });
            await fs.outputFile(path.join(app, 'index.js'), '');
            expect(await resolve('charts', path.join(app, 'index.js'))).toBe('../charts/index.js');
        },
    );

    it('ignores a package.json that is not valid JSON', async () => {
        await fs.outputFile(path.join(dir, 'apps/broken/package.json'), '{');
        const file = path.join(dir, 'apps/broken/index.js');
        await fs.outputFile(file, '');
        expect(await resolve('charts', file)).toBe('dashboard/node_modules/charts/index.js');
    });

    it('resolves a declared package that is not installed from the dashboard', async () => {
        await fs.outputJson(path.join(store, 'other/node_modules/other/package.json'), {
            name: 'other',
            peerDependencies: { '@scope/table': '1.0.0' },
        });
        const file = path.join(store, 'other/node_modules/other/index.js');
        await fs.outputFile(file, '');
        expect(await resolve('@scope/table', file)).toBe('dashboard/node_modules/@scope/table/index.js');
    });

    it('keeps the version that the plugin declares', async () => {
        expect(await resolve('@scope/table', extensionFile)).toBe(
            'plugin/node_modules/@scope/table/index.js',
        );
    });

    it('does not resolve a package that the dashboard does not declare', async () => {
        expect(await resolve('undeclared', extensionFile)).toBeUndefined();
    });

    // The dev server always serves the pre-bundled copy of these packages
    it('builds one copy of a shared package, also when the plugin declares its own', async () => {
        await fs.outputFile(extensionFile, `import 'react'; import '@scope/table';`);
        const result = (await build({
            configFile: false,
            logLevel: 'silent',
            plugins: [viteConfigPlugin({ packageRoot }), dependencyFallbackPlugin({ packageRoot })],
            build: { write: false, rolldownOptions: { input: extensionFile, treeshake: false } },
        })) as Rolldown.RolldownOutput;
        const moduleIds = result.output.flatMap(chunk => (chunk.type === 'chunk' ? chunk.moduleIds : []));
        const packages = moduleIds
            .filter(id => !id.includes('\0'))
            .map(id => path.relative(store, id).replace(/\\/g, '/'));
        expect(packages).toContain('dashboard/node_modules/react/index.js');
        expect(packages).toContain('plugin/node_modules/@scope/table/index.js');
        expect(packages).not.toContain('plugin/node_modules/react/index.js');
    });
});

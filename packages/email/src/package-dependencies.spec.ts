import fs from 'fs';
import { builtinModules } from 'module';
import path from 'path';
import { describe, expect, it } from 'vitest';

// The package is installed outside the workspace, where Node resolves a bare import only from
// what the package declares. A package manager with strict resolution (pnpm with `hoist: false`)
// fails on every import that is not declared, which the workspace never shows because it
// hoists everything. These tests keep the declarations in package.json in line with the imports.
describe('@vendure/email package.json', () => {
    const packageRoot = path.join(__dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf-8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
        peerDependenciesMeta?: Record<string, { optional?: boolean }>;
        files?: string[];
    };
    const dependencies = pkg.dependencies ?? {};
    const devDependencies = pkg.devDependencies ?? {};
    const peerDependencies = pkg.peerDependencies ?? {};

    function listSourceFiles(dir: string): string[] {
        return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                return listSourceFiles(full);
            }
            return /\.tsx?$/.test(entry.name) && !/\.(spec|spec-d)\.tsx?$/.test(entry.name) ? [full] : [];
        });
    }

    /** The package names that the files import. Type-only imports count: the published types reference them. */
    function importedPackages(files: string[]): Set<string> {
        const result = new Set<string>();
        const pattern = /^\s*(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
        for (const file of files) {
            const source = fs.readFileSync(file, 'utf-8');
            for (const match of source.matchAll(pattern)) {
                const specifier = match[1];
                if (specifier.startsWith('.') || specifier.startsWith('node:')) {
                    continue;
                }
                const parts = specifier.split('/');
                const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
                if (!builtinModules.includes(name)) {
                    result.add(name);
                }
            }
        }
        return result;
    }

    const declared = (name: string) => name in dependencies || name in peerDependencies;

    // The build puts the components of this package into lib (see `bundle-react-email.mjs`), so
    // the published code does not import it.
    const bundledPackage = 'react-email';
    const bundledModule = path.join(packageRoot, 'src', 'components', 'react-email.ts');

    it('declares every package that the server code imports', () => {
        const files = listSourceFiles(path.join(packageRoot, 'src')).filter(
            file => !file.includes(`${path.sep}dashboard${path.sep}`) && file !== bundledModule,
        );
        const missing = [...importedPackages(files)].filter(name => !declared(name)).sort();
        expect(missing).toEqual([]);
    });

    it('imports react-email only in the module that the build bundles', () => {
        // `react` is the only other import of the module: the bundle leaves it to the host.
        expect([...importedPackages([bundledModule])].sort()).toEqual(['react', bundledPackage]);
        const others = listSourceFiles(path.join(packageRoot, 'src')).filter(file => file !== bundledModule);
        expect(importedPackages(others).has(bundledPackage)).toBe(false);
    });

    it('declares react-email as a dev dependency with an exact version', () => {
        // A dependency on it would install the preview server and the CLI of React Email on every
        // server. The version is exact because the build copies the code of that version.
        expect(dependencies[bundledPackage]).toBeUndefined();
        expect(peerDependencies[bundledPackage]).toBeUndefined();
        expect(devDependencies[bundledPackage]).toMatch(/^\d+\.\d+\.\d+$/);
    });

    it('declares none of the deprecated React Email component packages', () => {
        const componentPackages = Object.keys({ ...dependencies, ...peerDependencies, ...devDependencies })
            .filter(name => name.startsWith('@react-email/') && name !== '@react-email/render')
            .sort();
        expect(componentPackages).toEqual([]);
    });

    it('declares every package that the Dashboard extension imports', () => {
        const files = listSourceFiles(path.join(packageRoot, 'src', 'dashboard'));
        // `@vendure/dashboard` is an alias that the Dashboard's Vite plugin resolves.
        const missing = [...importedPackages(files)]
            .filter(name => name !== '@vendure/dashboard' && !declared(name))
            .sort();
        expect(missing).toEqual([]);
    });

    it('lists every peer dependency as a dev dependency for the workspace', () => {
        const missing = Object.keys(peerDependencies)
            .filter(name => !(name in devDependencies))
            .sort();
        expect(missing).toEqual([]);
    });

    it('declares the packages that the host project owns as peers, not dependencies', () => {
        // One instance of each must be shared with the host: the NestJS container, the TypeORM
        // metadata, and React for the Dashboard extension.
        for (const name of [
            '@nestjs/common',
            '@nestjs/core',
            '@nestjs/graphql',
            '@vendure/core',
            'typeorm',
            'react',
            'react-dom',
        ]) {
            expect(peerDependencies[name], name).toBeTruthy();
            expect(dependencies[name], name).toBeUndefined();
        }
    });

    it('marks the peers that only the Dashboard extension needs as optional', () => {
        for (const name of ['@lingui/react', 'gql.tada', 'lucide-react']) {
            expect(pkg.peerDependenciesMeta?.[name]?.optional, name).toBe(true);
        }
    });

    it('declares @types/express in dependencies, because the published types reference it (checks the declaration only)', () => {
        expect(dependencies['@types/express']).toBeTruthy();
    });

    it('lists an exclusion of the spec files in files (checks the declaration only; the packed list is checked by hand)', () => {
        expect(pkg.files).toContain('!src/**/*.spec.*');
    });
});

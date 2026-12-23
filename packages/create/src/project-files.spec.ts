import { parseCreateRecord } from '@vendure/common/lib/create-record';
import fs from 'node:fs';
import path from 'node:path';
import semver from 'semver';
import { describe, expect, it } from 'vitest';

import {
    CLOUD_PACKAGE_RANGE,
    NESTJS_GRAPHQL_TYPESCRIPT_PEER_RANGE,
    NESTJS_GRAPHQL_VERSION,
    REACT_DOM_VERSION,
    REACT_VERSION,
    TYPEORM_VERSION,
    TYPES_REACT_VERSION,
    TYPESCRIPT_VERSION,
} from './constants.js';
import { getPackageManagerInfo } from './package-manager.js';
import {
    buildCreateRecord,
    getNextCommands,
    getNpmOverrides,
    getServerPackageJson,
    getWorkspaceRootPackageJson,
    renderReadme,
    renderServerConfig,
    seedFromPreset,
    toPackageName,
} from './project-files.js';
import { STOREFRONT_STARTERS } from './storefront-starters.js';
import { CreateOptions } from './types.js';

const options: CreateOptions = {
    projectDir: '/work/my-shop',
    name: 'my-shop',
    packageManager: 'pnpm',
    storefront: 'nextjs',
    preset: { name: 'single-country', options: { country: 'NZ', currency: 'NZD' } },
    answers: {},
    agents: ['claude', 'codex'],
    install: true,
    git: true,
};

const serverInput = {
    name: 'my-shop',
    vendureVersion: '4.0.0',
    packageManager: 'npm' as const,
    isRoot: true,
};

describe('getServerPackageJson()', () => {
    it('writes a Cloud Config app: dev, build and typecheck, and @vendure/cloud as a CLI plugin', () => {
        const pkg = getServerPackageJson(serverInput) as any;
        expect(pkg.scripts).toEqual({ dev: 'vendure dev', build: 'tsc', typecheck: 'tsc --noEmit' });
        // `@vendure/email` adds the `vendure email` commands.
        expect(pkg.vendure).toEqual({ cli: { plugins: ['@vendure/cloud', '@vendure/email'] } });
        expect(pkg.dependencies).toMatchObject({
            '@vendure/cloud': CLOUD_PACKAGE_RANGE,
            '@vendure/email': '4.0.0',
            '@vendure/mcp-plugin': '4.0.0',
        });
        expect(pkg.devDependencies).toMatchObject({ '@vendure/cli': '4.0.0', '@vendure/dashboard': '4.0.0' });
        // No database driver for SQLite, MySQL or a self-hosted start script.
        expect(JSON.stringify(pkg)).not.toMatch(/better-sqlite3|mysql2|dotenv|index-worker|start:/);
    });

    it('declares @vendure/core under devDependencies only, which Vendure Cloud requires', () => {
        for (const [packageManager, isRoot] of [
            ['npm', true],
            ['pnpm', true],
            ['npm', false],
        ] as const) {
            const pkg = getServerPackageJson({
                ...serverInput,
                packageManager,
                isRoot,
            }) as any;
            expect(pkg.devDependencies['@vendure/core']).toBe('4.0.0');
            expect(pkg.dependencies['@vendure/core']).toBeUndefined();
        }
    });

    it('pins the @vendure/cloud range', () => {
        expect(CLOUD_PACKAGE_RANGE).toBe('>=0.9.0-dev.20261219050407 <0.10.0');
    });

    it('accepts the 0.9.0 prereleases and the 0.9.x releases of @vendure/cloud, and nothing else', () => {
        const accepts = (version: string) => semver.satisfies(version, CLOUD_PACKAGE_RANGE);
        expect(accepts('0.9.0-dev.20261219050407.g2efc42a')).toBe(true);
        expect(accepts('0.9.0-dev.20261230101010.gabcdef0')).toBe(true);
        expect(accepts('0.9.0')).toBe(true);
        expect(accepts('0.9.3')).toBe(true);
        // A prerelease of a later patch does not match: semver takes prereleases only on 0.9.0.
        expect(accepts('0.9.1-dev.1')).toBe(false);
        expect(accepts('0.8.0')).toBe(false);
        // Before CloudEmailPlugin took the options of @vendure/email.
        expect(accepts('0.9.0-dev.20261216173038.gc9acb0d')).toBe(false);
        expect(accepts('0.10.0')).toBe(false);
        expect(accepts('0.10.0-dev.1')).toBe(false);
        // npm picks the highest match, so a release wins over a prerelease.
        expect(
            semver.maxSatisfying(
                ['0.8.0', '0.9.0-dev.20261219050407.g2efc42a', '0.9.0'],
                CLOUD_PACKAGE_RANGE,
            ),
        ).toBe('0.9.0');
    });

    it('declares typeorm for pnpm only, with the range @vendure/core uses', () => {
        const corePackageJson = JSON.parse(
            fs.readFileSync(path.join(import.meta.dirname, '../../core/package.json'), 'utf-8'),
        );
        expect(TYPEORM_VERSION).toBe(corePackageJson.dependencies.typeorm);
        expect(
            (getServerPackageJson({ ...serverInput, packageManager: 'pnpm' }) as any).dependencies.typeorm,
        ).toBe(TYPEORM_VERSION);
        expect((getServerPackageJson(serverInput) as any).dependencies.typeorm).toBeUndefined();
    });

    // The project's email templates are .tsx files, so they import the React JSX runtime. The ranges
    // must match @vendure/email's, so that the package manager keeps a single copy of React.
    it('declares react and @types/react with the ranges @vendure/email uses', () => {
        const emailPackageJson = JSON.parse(
            fs.readFileSync(path.join(import.meta.dirname, '../../email/package.json'), 'utf-8'),
        );
        expect(REACT_VERSION).toBe(emailPackageJson.peerDependencies.react);
        expect(REACT_DOM_VERSION).toBe(emailPackageJson.peerDependencies['react-dom']);
        expect(TYPES_REACT_VERSION).toBe(emailPackageJson.dependencies['@types/react']);
        for (const packageManager of ['npm', 'pnpm', 'yarn', 'bun'] as const) {
            const pkg = getServerPackageJson({ ...serverInput, packageManager }) as any;
            expect(pkg.dependencies.react).toBe(REACT_VERSION);
            expect(pkg.dependencies['react-dom']).toBe(REACT_DOM_VERSION);
            expect(pkg.dependencies['@types/react']).toBe(TYPES_REACT_VERSION);
        }
    });

    it('adds the dependencies of an extension', () => {
        const pkg = getServerPackageJson({
            ...serverInput,
            dependencies: { '@example/plugin': '2.0.0' },
            devDependencies: { '@example/seed': '1.2.3' },
        }) as any;
        expect(pkg.dependencies['@example/plugin']).toBe('2.0.0');
        expect(pkg.devDependencies['@example/seed']).toBe('1.2.3');
        expect(pkg.dependencies['@vendure/cloud']).toBe(CLOUD_PACKAGE_RANGE);
    });

    it('carries the build-script allowlist only at the root', () => {
        expect(getServerPackageJson(serverInput)).toHaveProperty('allowScripts');
        expect(getServerPackageJson({ ...serverInput, isRoot: false })).not.toHaveProperty('allowScripts');
    });

    it('installs TypeScript 7.1 and no ts-node', () => {
        const pkg = getServerPackageJson(serverInput) as any;
        expect(pkg.devDependencies.typescript).toBe(TYPESCRIPT_VERSION);
        expect(pkg.devDependencies['ts-node']).toBeUndefined();
    });

    // With TypeScript 7 in the project, npm nests @nestjs/graphql (whose optional typescript peer
    // excludes 7) under @vendure/core unless the project declares it. The range must match core's
    // range so that npm keeps a single copy.
    it('declares @nestjs/graphql for npm only, with the same range as @vendure/core', () => {
        const corePackageJson = JSON.parse(
            fs.readFileSync(path.join(import.meta.dirname, '../../core/package.json'), 'utf-8'),
        );
        expect(NESTJS_GRAPHQL_VERSION).toBe(corePackageJson.dependencies['@nestjs/graphql']);
        expect((getServerPackageJson(serverInput) as any).dependencies['@nestjs/graphql']).toBe(
            NESTJS_GRAPHQL_VERSION,
        );
        for (const packageManager of ['pnpm', 'yarn', 'bun'] as const) {
            const pkg = getServerPackageJson({ ...serverInput, packageManager }) as any;
            expect(pkg.dependencies['@nestjs/graphql']).toBeUndefined();
        }
    });

    it("overrides @nestjs/graphql's TypeScript peer at the root of npm projects only", () => {
        const overrides = {
            '@nestjs/graphql': {
                typescript: `${NESTJS_GRAPHQL_TYPESCRIPT_PEER_RANGE} || ${TYPESCRIPT_VERSION}`,
            },
        };
        expect(getNpmOverrides('npm')).toEqual({ overrides });
        expect((getServerPackageJson(serverInput) as any).overrides).toEqual(overrides);
        expect(getServerPackageJson({ ...serverInput, isRoot: false })).not.toHaveProperty('overrides');
        expect(
            (getWorkspaceRootPackageJson('my-shop', getPackageManagerInfo('npm'), '4.0.0') as any).overrides,
        ).toEqual(overrides);
        for (const packageManager of ['pnpm', 'yarn', 'bun'] as const) {
            expect(getNpmOverrides(packageManager)).toEqual({});
        }
    });
});

describe('getWorkspaceRootPackageJson()', () => {
    it('runs the server and the storefront workspaces with the chosen manager', () => {
        const pkg = getWorkspaceRootPackageJson('my-shop', getPackageManagerInfo('pnpm'), '4.0.0') as any;
        expect(pkg.scripts['dev:server']).toBe('pnpm --filter server dev');
        expect(pkg.workspaces).toBeUndefined();
        expect(pkg.devDependencies['@vendure/cli']).toBe('4.0.0');
        expect(
            (getWorkspaceRootPackageJson('my-shop', getPackageManagerInfo('npm'), '4.0.0') as any).workspaces,
        ).toEqual(['apps/*']);
    });
});

describe('the Cloud Config template', () => {
    const template = fs.readFileSync(
        path.join(import.meta.dirname, '../templates/vendure-config.ts.template'),
        'utf-8',
    );
    const source = renderServerConfig(template, { name: 'my-shop', storefront: undefined });

    it('defines a Cloud Config with a store extension that declares migrations', () => {
        expect(source).toContain('export const config = defineCloudConfig(');
        expect(source).toMatch(
            /defineVendureExtension\(\{\s*id: 'store',[\s\S]*migrations: \['\.\/migrations\/\*'\]/,
        );
    });

    it('reads the plugins that tools add from their own file', () => {
        expect(source).toContain("import { generatedPlugins } from './generated-plugins';");
        expect(source).toMatch(/plugins: \[\s*store,\s*generatedPlugins,/);
    });

    it('declares the MCP plugin, with its production settings from the environment', () => {
        expect(source).toContain("import { McpPlugin } from '@vendure/mcp-plugin';");
        expect(source).toContain("shopAccess: 'anonymous'");
        // The secret: the env var, then the development fallback, and nothing in production.
        expect(source).toMatch(/tokenSecret:\s*process\.env\.MCP_TOKEN_SECRET \?\?/);
        expect(source).toMatch(/process\.env\.NODE_ENV === 'production' \? '' : randomBytes\(32\)/);
        expect(source).toMatch(/issuer: process\.env\.MCP_ISSUER/);
    });

    it('sends the project emails with CloudEmailPlugin, which supplies the sender and the local mailbox', () => {
        expect(source).toContain("import { emails } from './email';");
        expect(source).toMatch(/import \{[^}]*\bCloudEmailPlugin\b[^}]*\} from '@vendure\/cloud';/);
        expect(source).toMatch(/CloudEmailPlugin\.init\(\{\s*emails,\s*defaultFrom:/);
        // Vendure Cloud supplies the sender and the local mailbox, and refuses these.
        expect(source).not.toMatch(/\b(transport|emailSender|devMode|outputPath|route):/);
        expect(source).not.toContain("from '@vendure/email'");
    });

    it('fills in the project name and the local ports', () => {
        expect(source).not.toContain('{{');
        expect(source).toContain("const shopName = 'my-shop';");
        expect(source).toContain("process.env.SERVER_URL ?? 'http://localhost:3000'");
        expect(source).toContain("process.env.STOREFRONT_URL ?? 'http://localhost:3001'");
        expect(source).toContain('Create made no storefront');
        const withStorefront = renderServerConfig(template, {
            name: 'my-shop',
            storefront: STOREFRONT_STARTERS.find(s => s.id === 'nextjs'),
        });
        expect(withStorefront).not.toContain('Create made no storefront');
        expect(withStorefront).toContain("process.env.STOREFRONT_URL ?? 'http://localhost:3001'");
    });

    it('writes a project name with a quote or a backslash as a string literal', () => {
        const odd = renderServerConfig(template, { name: String.raw`it's a\shop`, storefront: undefined });
        expect(odd).toContain(String.raw`const shopName = 'it\'s a\\shop';`);
    });

    it('sets nothing the Cloud runtime owns', () => {
        expect(source).not.toMatch(/dbConnectionOptions|superadminCredentials|\bport:|logger:/);
    });
});

describe('renderReadme()', () => {
    const template = fs.readFileSync(path.join(import.meta.dirname, '../templates/readme.hbs'), 'utf-8');
    const pmInfo = getPackageManagerInfo('pnpm');

    it('renders Markdown with its headings, fence and list on their own lines', () => {
        const readme = renderReadme(template, { name: 'my-shop', pmInfo, storefront: undefined });
        const lines = readme.split('\n');
        expect(lines[0]).toBe('# my-shop');
        for (const heading of ['## Develop', '## Project structure', '## Scripts', '## Deploy']) {
            expect(lines).toContain(heading);
        }
        expect(lines).toContain('```bash');
        expect(lines).toContain('pnpm run dev');
        expect(lines).toContain('- `src/vendure-config.ts`: the Vendure configuration, a Cloud Config.');
        expect(lines).toContain(
            '- `src/email/`: the emails the server sends, with the order confirmation as an example.',
        );
        expect(readme).toContain('`STOREFRONT_URL` and `SERVER_URL`');
        expect(readme).not.toContain('{{');
    });

    it('names the server workspace and the storefront when there is one', () => {
        const storefront = STOREFRONT_STARTERS.find(s => s.id === 'nextjs');
        const readme = renderReadme(template, { name: 'my-shop', pmInfo, storefront });
        expect(readme.split('\n')).toContain(
            '- `apps/server/src/vendure-config.ts`: the Vendure configuration, a Cloud Config.',
        );
        expect(readme).toContain('- Storefront: http://localhost:3001');
    });

    it.each([
        ['nextjs', true],
        ['tanstack', false],
        [undefined, false],
    ])('says whether the build needs the server, for the storefront %s', (id, needsServer) => {
        const storefront = STOREFRONT_STARTERS.find(s => s.id === id);
        const readme = renderReadme(template, { name: 'my-shop', pmInfo, storefront });
        expect(readme.includes('keep `pnpm run dev:server` running')).toBe(needsServer);
        expect(readme).toContain('- `pnpm run build`: compile the project.');
        expect(readme).toContain('\n- `pnpm run typecheck`');
    });
});

describe('buildCreateRecord()', () => {
    it('writes a record that parseCreateRecord accepts unchanged', () => {
        const record = buildCreateRecord(options, '4.0.0', {
            seed: seedFromPreset(options.preset),
            agents: ['claude', 'codex'],
        });
        expect(parseCreateRecord(JSON.parse(JSON.stringify(record)))).toEqual({ result: 'ok', record });
        expect(record).toMatchObject({
            version: 2,
            createdWith: '4.0.0',
            seed: {
                regions: [{ preset: 'single-country', options: { country: 'NZ', currency: 'NZD' } }],
                structure: null,
                sampleData: null,
            },
            storefront: 'nextjs',
            agents: ['claude', 'codex'],
        });
    });
});

describe('getNextCommands()', () => {
    it('names the install only when create skipped it, with the chosen manager', () => {
        expect(getNextCommands(options, 'my-shop')).toEqual(['cd my-shop', 'pnpm run dev']);
        expect(getNextCommands({ ...options, install: false }, 'my shop')).toEqual([
            "cd 'my shop'",
            'pnpm install',
            'pnpm run dev',
        ]);
    });
});

describe('toPackageName()', () => {
    it('makes a valid npm name from the directory name', () => {
        expect(toPackageName('My Shop')).toBe('my-shop');
        expect(toPackageName('.hidden')).toBe('hidden');
        expect(toPackageName('***')).toBe('vendure-app');
    });

    it('collapses runs of other characters and trims the ends as the npm rules need', () => {
        expect(toPackageName('a--b')).toBe('a--b');
        expect(toPackageName('a  &  b')).toBe('a-b');
        expect(toPackageName('shop***')).toBe('shop');
        expect(toPackageName('shop-')).toBe('shop');
        expect(toPackageName('*.-_shop')).toBe('shop');
        expect(toPackageName('Café Shop')).toBe('caf-shop');
        expect(toPackageName('~my.shop_1')).toBe('~my.shop_1');
    });

    it('takes linear time on a long input of the characters a backtracking pattern trips on', () => {
        // A run of dashes followed by an allowed character: `/-+$/` retries from every dash.
        const adversarial = 'a' + '-'.repeat(50_000) + 'b';
        const start = performance.now();
        expect(toPackageName(adversarial)).toBe(adversarial);
        expect(toPackageName('-'.repeat(50_000))).toBe('vendure-app');
        expect(performance.now() - start).toBeLessThan(500);
    });
});

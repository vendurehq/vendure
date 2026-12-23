import { VendurePlugin, VendurePluginMetadata } from '@vendure/core';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'path';
import type { Plugin } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PluginInfo } from '../types.js';
import { filterActivePluginInfo } from '../utils/get-active-plugin-info.js';
import { bundleEntryPlugin } from '../vite-plugin-bundle-entry.js';
import { chunkHashPlugin } from '../vite-plugin-chunk-hash.js';
import { viteConfigPlugin } from '../vite-plugin-config.js';
import { dashboardMetadataPlugin } from '../vite-plugin-dashboard-metadata.js';
import { deprecatedAliasPlugin } from '../vite-plugin-deprecated-alias.js';
import { hmrPlugin } from '../vite-plugin-hmr.js';
import { dashboardTailwindSourcePlugin } from '../vite-plugin-tailwind-source.js';
import { themeVariablesPlugin } from '../vite-plugin-theme.js';
import { transformIndexHtmlPlugin } from '../vite-plugin-transform-index.js';
import {
    createDashboardPlugins,
    VitePluginVendureDashboardOptions,
} from '../vite-plugin-vendure-dashboard.js';

// ─── Typed hook helpers ─────────────────────────────────────────────────────
// Thin wrappers that cast once so individual tests stay type-safe without
// a type-error suppression comment on every call.

// eslint-disable-next-line @typescript-eslint/no-empty-function
const noop = () => {};

function callTransform(plugin: Plugin, code: string, id: string) {
    return (plugin.transform as (code: string, id: string) => any)(code, id);
}

function callTransformWithContext(plugin: Plugin, ctx: unknown, code: string, id: string) {
    return (plugin.transform as (code: string, id: string) => any).call(ctx, code, id);
}

function callConfig(plugin: Plugin, config: Record<string, any>, env: { command: string }) {
    return (plugin.config as (config: Record<string, any>, env: { command: string }) => any)(config, env);
}

function callConfigResolved(plugin: Plugin, config: Record<string, any>) {
    return (plugin.configResolved as (config: Record<string, any>) => void)(config);
}

function callResolveId(plugin: Plugin, id: string) {
    return (plugin.resolveId as (id: string) => any)(id);
}

function callLoad(plugin: Plugin, ctx: unknown, id: string) {
    return (plugin.load as (id: string) => any).call(ctx, id);
}

function callTransformIndexHtml(plugin: Plugin, html: string, ctx: { filename: string }) {
    return (plugin.transformIndexHtml as (html: string, ctx: { filename: string }) => any)(html, ctx);
}

function callHandleHotUpdate(plugin: Plugin, ctx: Record<string, any>) {
    return (plugin.handleHotUpdate as (ctx: Record<string, any>) => any)(ctx);
}

// ─── Shared test factories ──────────────────────────────────────────────────

/**
 * Builds a fake `VendureConfig.plugins` array whose class names match the
 * supplied PluginInfo entries, so that `filterActivePluginInfo` treats every
 * entry as active by default. Pass an explicit `activePluginNames` set to
 * mark only a subset as active (used to test filtering behaviour).
 */
function buildFakePluginsArray(pluginInfo: PluginInfo[], activePluginNames?: Set<string>) {
    return pluginInfo
        .filter(p => (activePluginNames ? activePluginNames.has(p.name) : true))
        .map(p => {
            const cls = class {};
            Object.defineProperty(cls, 'name', { value: p.name });
            return cls;
        });
}

function createFakeConfigLoaderPlugin(pluginInfo: PluginInfo[], activePluginNames?: Set<string>) {
    const plugins = buildFakePluginsArray(pluginInfo, activePluginNames);
    return {
        name: 'vendure:config-loader',
        api: {
            getVendureConfig: () =>
                Promise.resolve({
                    pluginInfo,
                    vendureConfig: { plugins },
                    exportedSymbolName: 'config',
                }),
        },
    };
}

function setupConfigLoaderPlugin(plugin: Plugin, pluginInfo: PluginInfo[], activePluginNames?: Set<string>) {
    callConfigResolved(plugin, {
        plugins: [createFakeConfigLoaderPlugin(pluginInfo, activePluginNames)],
    });
    return plugin;
}

// ─── themeVariablesPlugin ────────────────────────────────────────────────────

describe('themeVariablesPlugin', () => {
    it('returns null for non-styles.css files', () => {
        const plugin = themeVariablesPlugin({});
        const result = callTransform(plugin, 'body { color: red; }', '/app/main.css');
        expect(result).toBeNull();
    });

    it('returns null when CSS has no @import virtual:admin-theme', () => {
        const plugin = themeVariablesPlugin({});
        const result = callTransform(plugin, 'body { color: red; }', '/app/styles.css');
        expect(result).toBeNull();
    });

    it('replaces single-quoted @import with theme variables', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:admin-theme';\nbody { color: red; }`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain(':root');
        expect(result).toContain('.dark');
        expect(result).toContain('--background:');
        expect(result).toContain('body { color: red; }');
    });

    it('replaces double-quoted @import with theme variables', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import "virtual:admin-theme";\nbody { color: red; }`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain(':root');
        expect(result).toContain('.dark');
    });

    it('merges custom light theme colors with defaults', () => {
        const plugin = themeVariablesPlugin({
            theme: { light: { background: 'red' } },
        });
        const css = `@import 'virtual:admin-theme';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('--background: red;');
        // Other defaults should still be present
        expect(result).toContain('--foreground:');
    });

    it('merges custom dark theme colors with defaults', () => {
        const plugin = themeVariablesPlugin({
            theme: { dark: { background: 'navy' } },
        });
        const css = `@import 'virtual:admin-theme';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('.dark');
        expect(result).toContain('--background: navy;');
    });

    it('preserves custom brand and brand-foreground overrides', () => {
        const plugin = themeVariablesPlugin({
            theme: {
                light: {
                    brand: 'oklch(0.55 0.18 240)',
                    'brand-foreground': 'oklch(0.98 0.01 240)',
                },
            },
        });
        const css = `@import 'virtual:admin-theme';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('--brand: oklch(0.55 0.18 240);');
        expect(result).toContain('--brand-foreground: oklch(0.98 0.01 240);');
    });

    it('preserves surrounding CSS', () => {
        const plugin = themeVariablesPlugin({});
        const css = `.header { display: flex; }\n@import 'virtual:admin-theme';\n.footer { margin: 0; }`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('.header { display: flex; }');
        expect(result).toContain('.footer { margin: 0; }');
    });

    it('replaces virtual:admin-theme-inline with @theme inline block', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:admin-theme-inline';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('@theme inline');
        expect(result).toContain('--color-background: var(--background);');
        expect(result).toContain('--radius-sm:');
        expect(result).toContain('--shadow-*: initial;');
        expect(result).toContain('--shadow-overlay: var(--shadow-overlay);');
        expect(result).toContain('--font-sans: var(--font-sans);');
        expect(result).toContain('--color-dev-mode: var(--dev-mode);');
        // `brand` is a published design-tokens v2 slot and is mapped automatically
        expect(result).toContain('--color-brand: var(--brand);');
    });

    it('generates radius values directly from design tokens (not calc-based)', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:admin-theme-inline';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        // All radius values should be direct token values, not calc() expressions
        expect(result).not.toMatch(/--radius-[\w-]+: calc\(/);
        expect(result).toContain('--radius-sm: 0.125rem;');
        expect(result).toContain('--radius-md: 0.25rem;');
        expect(result).toContain('--radius-lg: 0.375rem;');
        expect(result).toContain('--radius-xl: 0.5rem;');
    });

    it('emits the design-system type scale inside the @theme inline block', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:admin-theme-inline';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        // `text-sm` is the 14px body size on a 20px line, as in Tailwind
        expect(result).toContain('--text-sm: 0.875rem;');
        expect(result).toContain('--text-sm--line-height: calc(1.25 / 0.875);');
        expect(result).toContain('--text-2xs: 0.6875rem;');
        expect(result).toContain('--text-xs: 0.75rem;');
        expect(result).toContain('--font-weight-semibold: 600;');
        expect(result).toContain('--tracking-tight: -0.025em;');
        expect(result).toContain('--font-sans--font-feature-settings: "cv11", "ss01", "ss03";');
        expect(result).toContain('--font-display: var(--font-display);');
    });

    it('defines a runtime variable for every design-token font family', () => {
        const plugin = themeVariablesPlugin({ theme: { light: { 'font-display': 'serif' } } });
        const css = `@import 'virtual:admin-theme';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('--font-display: serif;');
        expect(result).toMatch(/\.dark \{[^}]*--font-display: "Public Sans Variable"/);
    });

    it('takes the colour ramps and the default radius from design-tokens css/shadcn', () => {
        const plugin = themeVariablesPlugin({});
        const injected = callTransform(plugin, `@import 'virtual:admin-theme';`, '/app/styles.css');
        const shadcnPath = createRequire(__filename).resolve('@vendure-io/design-tokens/css/shadcn');
        const shadcn = fs.readFileSync(shadcnPath, 'utf-8');
        const styles = fs.readFileSync(path.join(__dirname, '../../src/app/styles.css'), 'utf-8');

        expect(styles).toContain("@import '@vendure-io/design-tokens/css/shadcn';");
        for (const name of ['--destructive-900', '--brand-500', '--viz-1', '--radius']) {
            expect(shadcn).toMatch(new RegExp(`:root \\{[^}]*${name}: `));
            expect(injected).not.toContain(`${name}: `);
        }
    });

    it('handles both virtual imports in the same file', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:admin-theme';\n@import 'virtual:admin-theme-inline';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain(':root');
        expect(result).toContain('.dark');
        expect(result).toContain('@theme inline');
    });

    it('replaces double-quoted virtual:admin-theme-inline', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import "virtual:admin-theme-inline";`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('@theme inline');
    });

    it('emits motion tokens (easing, duration, animation) inside the @theme inline block', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:admin-theme-inline';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('--ease-default: cubic-bezier(0.4, 0, 0.2, 1);');
        expect(result).toContain('--transition-duration-fast: 100ms;');
        expect(result).toContain('--animate-shimmer: shimmer 1.75s linear infinite;');
    });

    it('kebab-cases camelCase easing keys (inOut -> --ease-in-out)', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:admin-theme-inline';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('--ease-in-out:');
        // The raw camelCase key must not leak through
        expect(result).not.toContain('--ease-inOut');
    });

    // OSS-982 — the themed shadows are runtime variables per theme
    it('writes the themed shadows into :root and .dark and maps them in @theme inline', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:admin-theme';\n@import 'virtual:admin-theme-inline';`;
        const result: string = callTransform(plugin, css, '/app/styles.css');
        const darkStart = result.indexOf('.dark');
        const root = result.slice(0, darkStart);
        const dark = result.slice(darkStart, result.indexOf('@theme inline'));
        for (const key of ['overlay', 'control', 'scrolled']) {
            expect(root).toContain(`--shadow-${key}:`);
            expect(dark).toContain(`--shadow-${key}:`);
            expect(result).toContain(`--shadow-${key}: var(--shadow-${key});`);
        }
        expect(root).not.toContain('--shadow-overlay: 0 0 0 1px oklch(1 0 0');
        expect(dark).toContain('--shadow-overlay: 0 0 0 1px oklch(1 0 0');
    });

    it('lets a custom theme override a themed shadow', () => {
        const plugin = themeVariablesPlugin({
            theme: { light: { 'shadow-overlay': 'none' }, dark: { 'shadow-control': 'none' } },
        });
        const css = `@import 'virtual:admin-theme';`;
        const result: string = callTransform(plugin, css, '/app/styles.css');
        const darkStart = result.indexOf('.dark');
        expect(result.slice(0, darkStart)).toContain('--shadow-overlay: none;');
        expect(result.slice(darkStart)).toContain('--shadow-control: none;');
    });

    // OSS-1063 — `@vendure-io/ui` reads kebab-case motion names
    it('kebab-cases camelCase duration and animation keys and keyframe names', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:admin-theme-inline';`;
        const result: string = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('--transition-duration-row-enter:');
        expect(result).toContain('--animate-live-pulse: live-pulse ');
        expect(result).toContain('@keyframes live-pulse {');
        expect(result).toContain('@keyframes spin-slow {');
        expect(result).not.toMatch(/--transition-duration-[a-z]*[A-Z]/);
        expect(result).not.toMatch(/--animate-[a-z]*[A-Z]/);
        expect(result).not.toMatch(/@keyframes [a-z]*[A-Z]/);
    });

    it('emits top-level @keyframes blocks with kebab-cased CSS properties', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:admin-theme-inline';`;
        const result: string = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('@keyframes shimmer {');
        expect(result).toContain('background-position: -200% 0;');
        expect(result).toContain('background-position: 200% 0;');
        // camelCase property names must be converted
        expect(result).not.toContain('backgroundPosition');
        // @keyframes must be a top-level at-rule, not nested inside @theme inline
        const themeStart = result.indexOf('@theme inline');
        const themeBlock = result.slice(themeStart, themeStart + result.slice(themeStart).indexOf('}') + 1);
        expect(themeBlock).not.toContain('@keyframes');
    });

    it('emits @utility text-style-* classes for the design-token text styles', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:admin-theme-inline';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain('@utility text-style-page-title {');
        expect(result).toContain('@utility text-style-section-title {');
        expect(result).toContain('@utility text-style-body {');
        // Object props are rendered as kebab-cased declarations, not JS keys
        expect(result).toContain('font-family:');
        expect(result).toContain('font-weight:');
        expect(result).not.toContain('fontFamily');
        expect(result).not.toContain('fontWeight');
    });

    it('replaces virtual:vendure-user-styles with additionalStylesheets (single path)', () => {
        const plugin = themeVariablesPlugin({
            additionalStylesheets: '/abs/project/src/dashboard.css',
        });
        const css = `@import 'tailwindcss';\n@import 'virtual:vendure-user-styles';\n@import 'tw-animate-css';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain(
            `@import 'tailwindcss';\n@import '/abs/project/src/dashboard.css';\n@import 'tw-animate-css';`,
        );
        expect(result).not.toContain('virtual:vendure-user-styles');
    });

    it('replaces virtual:vendure-user-styles with multiple stylesheets in order', () => {
        const plugin = themeVariablesPlugin({
            additionalStylesheets: ['/abs/project/a.css', '/abs/project/b.css'],
        });
        const css = `@import 'tailwindcss';\n@import 'virtual:vendure-user-styles';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain(
            `@import 'tailwindcss';\n@import '/abs/project/a.css';\n@import '/abs/project/b.css';`,
        );
    });

    it('replaces double-quoted virtual:vendure-user-styles', () => {
        const plugin = themeVariablesPlugin({
            additionalStylesheets: '/abs/project/custom.css',
        });
        const css = `@import "virtual:vendure-user-styles";`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toContain(`@import '/abs/project/custom.css';`);
        expect(result).not.toContain('virtual:vendure-user-styles');
    });

    it('resolves relative additionalStylesheets paths against cwd', () => {
        const plugin = themeVariablesPlugin({
            additionalStylesheets: 'src/dashboard.css',
        });
        const css = `@import 'virtual:vendure-user-styles';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        const expected = path.resolve('src/dashboard.css').replace(/\\/g, '/');
        expect(result).toContain(`@import '${expected}';`);
    });

    it('removes the virtual:vendure-user-styles placeholder when no stylesheets are configured', () => {
        const plugin = themeVariablesPlugin({ additionalStylesheets: [] });
        const css = `@import 'tailwindcss';\n@import 'virtual:vendure-user-styles';\nbody { color: red; }`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).not.toContain('virtual:vendure-user-styles');
        expect(result).toContain('body { color: red; }');
    });

    it('also removes the placeholder when additionalStylesheets is omitted entirely', () => {
        const plugin = themeVariablesPlugin({});
        const css = `@import 'virtual:vendure-user-styles';`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).not.toContain('virtual:vendure-user-styles');
    });

    it('leaves the file untouched when the placeholder is absent', () => {
        const plugin = themeVariablesPlugin({
            additionalStylesheets: '/abs/project/custom.css',
        });
        const css = `@import 'tailwindcss';\nbody { color: red; }`;
        const result = callTransform(plugin, css, '/app/styles.css');
        expect(result).toBeNull();
    });
});

// ─── transformIndexHtmlPlugin ────────────────────────────────────────────────

describe('transformIndexHtmlPlugin', () => {
    const sampleHtml = [
        '<html>',
        '<head>',
        '  <link rel="stylesheet" href="/dashboard/assets/style.css">',
        '  <script src="/dashboard/assets/main.js"></script>',
        '</head>',
        '<body></body>',
        '</html>',
    ].join('\n');

    it('has apply: build so it only runs during builds', () => {
        const plugin = transformIndexHtmlPlugin();
        expect(plugin.apply).toBe('build');
    });

    it('returns HTML unchanged when base is "/"', () => {
        const plugin = transformIndexHtmlPlugin();
        callConfigResolved(plugin, { base: '/' });
        const result = callTransformIndexHtml(plugin, sampleHtml, { filename: 'index.html' });
        expect(result).toBe(sampleHtml);
    });

    it('strips base path from href attributes', () => {
        const plugin = transformIndexHtmlPlugin();
        callConfigResolved(plugin, { base: '/dashboard/' });
        const result = callTransformIndexHtml(plugin, sampleHtml, { filename: 'index.html' });
        expect(result).toContain('href="assets/style.css"');
    });

    it('strips base path from src attributes', () => {
        const plugin = transformIndexHtmlPlugin();
        callConfigResolved(plugin, { base: '/dashboard/' });
        const result = callTransformIndexHtml(plugin, sampleHtml, { filename: 'index.html' });
        expect(result).toContain('src="assets/main.js"');
    });

    it('adds <base> tag after <head>', () => {
        const plugin = transformIndexHtmlPlugin();
        callConfigResolved(plugin, { base: '/dashboard/' });
        const result = callTransformIndexHtml(plugin, sampleHtml, { filename: 'index.html' });
        expect(result).toContain('<base href="/dashboard/">');
    });

    it('does not transform Storybook HTML (iframe.html)', () => {
        const plugin = transformIndexHtmlPlugin();
        callConfigResolved(plugin, { base: '/dashboard/' });
        const result = callTransformIndexHtml(plugin, sampleHtml, {
            filename: '/path/to/iframe.html',
        });
        expect(result).toBe(sampleHtml);
    });

    it('does not transform Storybook HTML (storybook path)', () => {
        const plugin = transformIndexHtmlPlugin();
        callConfigResolved(plugin, { base: '/dashboard/' });
        const result = callTransformIndexHtml(plugin, sampleHtml, {
            filename: '/storybook/index.html',
        });
        expect(result).toBe(sampleHtml);
    });

    it('handles multiple href/src attributes in one file', () => {
        const html = [
            '<html><head>',
            '<link href="/app/a.css">',
            '<link href="/app/b.css">',
            '<script src="/app/x.js"></script>',
            '<script src="/app/y.js"></script>',
            '</head><body></body></html>',
        ].join('\n');
        const plugin = transformIndexHtmlPlugin();
        callConfigResolved(plugin, { base: '/app/' });
        const result = callTransformIndexHtml(plugin, html, { filename: 'index.html' });
        expect(result).toContain('href="a.css"');
        expect(result).toContain('href="b.css"');
        expect(result).toContain('src="x.js"');
        expect(result).toContain('src="y.js"');
    });
});

// ─── viteConfigPlugin ────────────────────────────────────────────────────────

describe('viteConfigPlugin', () => {
    const packageRoot = '/fake/dashboard';

    it('sets root to packageRoot', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, {}, { command: 'serve' });
        expect(result.root).toBe(packageRoot);
    });

    it('sets default publicDir when not provided', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, {}, { command: 'serve' });
        expect(result.publicDir).toBe(path.join(packageRoot, 'public'));
    });

    it('preserves existing publicDir', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, { publicDir: '/custom/public' }, { command: 'serve' });
        expect(result.publicDir).toBe('/custom/public');
    });

    it('source mode: sets resolve aliases for @/vdb and @/graphql', () => {
        const plugin = viteConfigPlugin({ packageRoot, mode: 'source' });
        const result = callConfig(plugin, {}, { command: 'serve' });
        const aliases = result.resolve.alias as Record<string, string>;
        expect(aliases['@/vdb']).toBe(path.resolve(packageRoot, './src/lib'));
        expect(aliases['@/graphql']).toBe(path.resolve(packageRoot, './src/lib/graphql'));
    });

    it('preserves existing resolve aliases', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const config = { resolve: { alias: { '@custom': '/custom/path' } } };
        const result = callConfig(plugin, config, { command: 'serve' });
        const aliases = result.resolve.alias as Record<string, string>;
        expect(aliases['@custom']).toBe('/custom/path');
        expect(aliases['@vendure/dashboard']).toBeDefined();
    });

    it('sets the @/gql alias to graphql.ts inside gqlOutputPath', () => {
        const plugin = viteConfigPlugin({ packageRoot, gqlOutputPath: '/fake/gql-output' });
        const result = callConfig(plugin, {}, { command: 'serve' });
        const aliases = result.resolve.alias as Record<string, string>;
        expect(aliases['@/gql']).toBe(path.resolve('/fake/gql-output', 'graphql.ts'));
    });

    it('omits the @/gql alias when gqlOutputPath is not given', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, {}, { command: 'serve' });
        const aliases = result.resolve.alias as Record<string, string>;
        expect('@/gql' in aliases).toBe(false);
    });

    it('lets a @/gql alias from the user config override the default', () => {
        const plugin = viteConfigPlugin({ packageRoot, gqlOutputPath: '/fake/gql-output' });
        const config = { resolve: { alias: { '@/gql': '/user/gql/graphql.ts' } } };
        const result = callConfig(plugin, config, { command: 'serve' });
        const aliases = result.resolve.alias as Record<string, string>;
        expect(aliases['@/gql']).toBe('/user/gql/graphql.ts');
    });

    it('sets optimizeDeps.exclude with virtual modules', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, {}, { command: 'serve' });
        expect(result.optimizeDeps.exclude).toContain('@vendure/dashboard');
        expect(result.optimizeDeps.exclude).toContain('virtual:vendure-ui-config');
        expect(result.optimizeDeps.exclude).toContain('virtual:dashboard-extensions');
    });

    // A pre-bundled `@vendure-io/ui/lib/base-ui` carries its own @base-ui/react, so its
    // primitives lose the context of the source-served atoms ("ComboboxRootContext is missing").
    it('excludes @vendure-io/ui from the dep optimizer', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, {}, { command: 'serve' });
        expect(result.optimizeDeps.exclude).toContain('@vendure-io/ui');
    });

    it('sets optimizeDeps.include with recharts etc', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, {}, { command: 'serve' });
        expect(result.optimizeDeps.include).toContain('@/components > recharts');
        expect(result.optimizeDeps.include).toContain('@vendure/common/lib/generated-types');
    });

    it('build command: resolves relative outDir to absolute path from cwd', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, { build: { outDir: 'my-output' } }, { command: 'build' });
        expect(path.isAbsolute(result.build.outDir)).toBe(true);
        expect(result.build.outDir).toBe(path.resolve(process.cwd(), 'my-output'));
    });

    // #4053 — NX sets root to the project dir and runs the build from the workspace root
    it('build command: resolves relative outDir and default dist from the user root, not cwd', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const userRoot = path.join(process.cwd(), 'apps', 'admin');
        const withOutDir = callConfig(
            plugin,
            { root: userRoot, build: { outDir: '../../dist/apps/admin' } },
            { command: 'build' },
        );
        expect(withOutDir.build.outDir).toBe(path.join(process.cwd(), 'dist', 'apps', 'admin'));
        const withDefault = callConfig(plugin, { root: userRoot }, { command: 'build' });
        expect(withDefault.build.outDir).toBe(path.join(userRoot, 'dist'));
        const withRelativeRoot = callConfig(
            plugin,
            { root: 'apps/admin', build: { outDir: 'out' } },
            { command: 'build' },
        );
        expect(withRelativeRoot.build.outDir).toBe(path.resolve(process.cwd(), 'apps/admin/out'));
    });

    it('build command: preserves absolute outDir', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, { build: { outDir: '/abs/output' } }, { command: 'build' });
        expect(result.build.outDir).toBe('/abs/output');
    });

    it('build command: defaults outDir to cwd/dist', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, {}, { command: 'build' });
        expect(result.build.outDir).toBe(path.resolve(process.cwd(), 'dist'));
    });

    it('serve command: does not set build.outDir', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, {}, { command: 'serve' });
        expect(result.build).toBeUndefined();
    });
});

// ─── dashboardMetadataPlugin ─────────────────────────────────────────────────

describe('dashboardMetadataPlugin', () => {
    function setupPlugin(pluginInfo: PluginInfo[], activePluginNames?: Set<string>) {
        return setupConfigLoaderPlugin(dashboardMetadataPlugin(), pluginInfo, activePluginNames);
    }

    it('resolveId returns resolved ID for virtual:dashboard-extensions', () => {
        const plugin = setupPlugin([]);
        const result = callResolveId(plugin, 'virtual:dashboard-extensions');
        expect(result).toBe('\0virtual:dashboard-extensions');
    });

    it('resolveId returns undefined for other IDs', () => {
        const plugin = setupPlugin([]);
        const result = callResolveId(plugin, 'some-other-module');
        expect(result).toBeUndefined();
    });

    it('load generates runDashboardExtensions with correct import statements', async () => {
        const plugin = setupPlugin([
            {
                name: 'TestPlugin',
                pluginPath: '/path/to/plugin.js',
                dashboardEntryPath: './dashboard/index.tsx',
            },
        ]);
        const fakeContext = { debug: noop, info: noop };
        const result = await callLoad(plugin, fakeContext, '\0virtual:dashboard-extensions');
        expect(result).toContain('runDashboardExtensions');
        const expectedPath = path.resolve('/path/to', './dashboard/index.tsx');
        expect(result).toContain(pathToFileURL(expectedPath).toString());
    });

    // pnpm links a package into node_modules, and puts its dependencies next to the real location
    it.skipIf(process.platform === 'win32')(
        'load imports the real path of an extension in a symlinked package',
        async () => {
            const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-symlinked-extension-')));
            try {
                const packageDir = path.join(dir, 'store/my-plugin');
                fs.mkdirSync(path.join(packageDir, 'dashboard'), { recursive: true });
                fs.writeFileSync(path.join(packageDir, 'dashboard/index.tsx'), '');
                fs.mkdirSync(path.join(dir, 'node_modules'));
                fs.symlinkSync(packageDir, path.join(dir, 'node_modules/my-plugin'));
                const plugin = setupPlugin([
                    {
                        name: 'MyPlugin',
                        pluginPath: path.join(dir, 'node_modules/my-plugin/plugin.js'),
                        dashboardEntryPath: './dashboard/index.tsx',
                    },
                ]);
                const result = await callLoad(
                    plugin,
                    { debug: noop, info: noop },
                    '\0virtual:dashboard-extensions',
                );
                expect(result).toContain(
                    pathToFileURL(path.join(packageDir, 'dashboard/index.tsx')).toString(),
                );
            } finally {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        },
    );

    it('load handles multiple extensions', async () => {
        const plugin = setupPlugin([
            {
                name: 'PluginA',
                pluginPath: '/a/plugin.js',
                dashboardEntryPath: './dashboard/index.tsx',
            },
            { name: 'PluginB', pluginPath: '/b/plugin.js', dashboardEntryPath: './ui/entry.tsx' },
        ]);
        const fakeContext = { debug: noop, info: noop };
        const result = await callLoad(plugin, fakeContext, '\0virtual:dashboard-extensions');
        const expectedA = pathToFileURL(path.resolve('/a', './dashboard/index.tsx')).toString();
        const expectedB = pathToFileURL(path.resolve('/b', './ui/entry.tsx')).toString();
        expect(result).toContain(expectedA);
        expect(result).toContain(expectedB);
    });

    it('load handles zero extensions', async () => {
        const plugin = setupPlugin([]);
        const fakeContext = { debug: noop, info: noop };
        const result = await callLoad(plugin, fakeContext, '\0virtual:dashboard-extensions');
        expect(result).toContain('runDashboardExtensions');
        // No import() calls
        expect(result).not.toContain('await import');
    });

    it('load skips plugins without dashboardEntryPath', async () => {
        const plugin = setupPlugin([
            { name: 'NoDashboard', pluginPath: '/x/plugin.js', dashboardEntryPath: undefined },
            {
                name: 'WithDashboard',
                pluginPath: '/y/plugin.js',
                dashboardEntryPath: './dashboard/index.tsx',
            },
        ]);
        const fakeContext = { debug: noop, info: noop };
        const result = await callLoad(plugin, fakeContext, '\0virtual:dashboard-extensions');
        const expectedY = pathToFileURL(path.resolve('/y', './dashboard/index.tsx')).toString();
        expect(result).toContain(expectedY);
        // Only one import
        expect((result.match(/await import/g) || []).length).toBe(1);
    });

    // Extensions are dynamically imported, so Vite's cold-start crawl misses their
    // dependencies; warming them at startup avoids a mid-boot re-optimization.
    // POSIX only: the expected `/@fs/` URL is a literal path without a drive letter.
    it.skipIf(process.platform === 'win32')(
        'configureServer warms up active extension entries once the server is listening',
        async () => {
            const root = path.resolve('/project/node_modules/@vendure/dashboard');
            const plugin = setupPlugin(
                [
                    {
                        name: 'LocalPlugin',
                        pluginPath: '/project/src/plugin.js',
                        dashboardEntryPath: './ui.tsx',
                    },
                    {
                        name: 'NoDashboard',
                        pluginPath: '/project/src/other.js',
                        dashboardEntryPath: undefined,
                    },
                    {
                        name: 'InsideRoot',
                        pluginPath: path.join(root, 'plugin/index.js'),
                        dashboardEntryPath: './ui.tsx',
                    },
                ],
                new Set(['LocalPlugin', 'NoDashboard', 'InsideRoot']),
            );
            const warmupRequest = vi.fn(() => Promise.resolve());
            const httpServer = new EventEmitter();
            (plugin.configureServer as (server: unknown) => void)({
                config: { root },
                environments: { client: { warmupRequest } },
                httpServer,
            });
            // The deps optimizer is only initialized just before the server listens.
            expect(warmupRequest).not.toHaveBeenCalled();
            httpServer.emit('listening');
            await vi.waitFor(() => expect(warmupRequest).toHaveBeenCalledTimes(2));
            expect(warmupRequest).toHaveBeenCalledWith('/@fs/project/src/ui.tsx');
            expect(warmupRequest).toHaveBeenCalledWith('/plugin/ui.tsx');
        },
    );

    it('load returns undefined for non-matching IDs', async () => {
        const plugin = setupPlugin([]);
        const fakeContext = { debug: noop, info: noop };
        const result = await callLoad(plugin, fakeContext, 'some-other-id');
        expect(result).toBeUndefined();
    });

    // #4706 — only plugins present in the runtime VendureConfig.plugins array
    // should have their dashboard extensions bundled.
    it('load filters out discovered plugins not active in vendureConfig.plugins', async () => {
        const plugin = setupPlugin(
            [
                { name: 'ActivePlugin', pluginPath: '/a/plugin.js', dashboardEntryPath: './ui.tsx' },
                {
                    name: 'InactivePlugin',
                    pluginPath: '/b/plugin.js',
                    dashboardEntryPath: './ui.tsx',
                },
            ],
            new Set(['ActivePlugin']),
        );
        const fakeContext = { debug: noop, info: noop };
        const result = await callLoad(plugin, fakeContext, '\0virtual:dashboard-extensions');
        const expectedActive = pathToFileURL(path.resolve('/a', './ui.tsx')).toString();
        const expectedInactive = pathToFileURL(path.resolve('/b', './ui.tsx')).toString();
        expect(result).toContain(expectedActive);
        expect(result).not.toContain(expectedInactive);
        expect((result.match(/await import/g) || []).length).toBe(1);
    });
});

// ─── hmrPlugin ──────────────────────────────────────────────────────────────

describe('hmrPlugin', () => {
    function setupHmrPlugin(viteRoot: string) {
        const plugin = hmrPlugin();
        callConfigResolved(plugin, { root: viteRoot });
        return plugin;
    }

    function createHmrContext(viteRoot: string, modules: Array<{ file: string | null }>) {
        const sendSpy = vi.fn();
        const invalidateSpy = vi.fn();
        const ctx = {
            server: {
                hot: { send: sendSpy },
                moduleGraph: { invalidateModule: invalidateSpy },
            },
            modules,
            timestamp: Date.now(),
            file: modules[0]?.file ?? '',
        };
        return { ctx, sendSpy, invalidateSpy };
    }

    it('triggers full-reload for files outside vite root', () => {
        const plugin = setupHmrPlugin('/app/src');
        const { ctx, sendSpy, invalidateSpy } = createHmrContext('/app/src', [
            { file: '/outside/extensions/plugin.ts' },
        ]);
        const result = callHandleHotUpdate(plugin, ctx);
        expect(sendSpy).toHaveBeenCalledOnce();
        expect(sendSpy).toHaveBeenCalledWith({ type: 'full-reload', path: '*' });
        expect(invalidateSpy).toHaveBeenCalledOnce();
        expect(result).toEqual([]);
    });

    it('returns undefined for files inside vite root (normal HMR)', () => {
        const plugin = setupHmrPlugin('/app/src');
        const { ctx, sendSpy, invalidateSpy } = createHmrContext('/app/src', [
            { file: '/app/src/components/Button.tsx' },
        ]);
        const result = callHandleHotUpdate(plugin, ctx);
        expect(sendSpy).not.toHaveBeenCalled();
        expect(invalidateSpy).toHaveBeenCalledOnce();
        expect(result).toBeUndefined();
    });

    it('reloads on first outside-root module in mixed list', () => {
        const plugin = setupHmrPlugin('/app/src');
        const { ctx, sendSpy, invalidateSpy } = createHmrContext('/app/src', [
            { file: '/app/src/components/Button.tsx' },
            { file: '/outside/extensions/plugin.ts' },
        ]);
        const result = callHandleHotUpdate(plugin, ctx);
        expect(sendSpy).toHaveBeenCalledOnce();
        expect(sendSpy).toHaveBeenCalledWith({ type: 'full-reload', path: '*' });
        // Both modules should be invalidated before the early return on the second
        expect(invalidateSpy).toHaveBeenCalledTimes(2);
        expect(result).toEqual([]);
    });

    it('stops processing after first outside-root module', () => {
        const plugin = setupHmrPlugin('/app/src');
        const { ctx, sendSpy, invalidateSpy } = createHmrContext('/app/src', [
            { file: '/outside/extensions/plugin.ts' },
            { file: '/app/src/components/Button.tsx' },
        ]);
        const result = callHandleHotUpdate(plugin, ctx);
        expect(sendSpy).toHaveBeenCalledOnce();
        // Only the first module is invalidated — early return skips the second
        expect(invalidateSpy).toHaveBeenCalledOnce();
        expect(result).toEqual([]);
    });

    it('invalidates all inside-root modules and returns undefined', () => {
        const plugin = setupHmrPlugin('/app/src');
        const { ctx, sendSpy, invalidateSpy } = createHmrContext('/app/src', [
            { file: '/app/src/components/A.tsx' },
            { file: '/app/src/components/B.tsx' },
            { file: '/app/src/components/C.tsx' },
        ]);
        const result = callHandleHotUpdate(plugin, ctx);
        expect(sendSpy).not.toHaveBeenCalled();
        expect(invalidateSpy).toHaveBeenCalledTimes(3);
        expect(result).toBeUndefined();
    });
});

// ─── dashboardTailwindSourcePlugin ───────────────────────────────────────────

describe('dashboardTailwindSourcePlugin', () => {
    function setupPlugin(pluginInfo: PluginInfo[], activePluginNames?: Set<string>) {
        return setupConfigLoaderPlugin(dashboardTailwindSourcePlugin(), pluginInfo, activePluginNames);
    }

    const markerComment =
        '/* @source rules from extensions will be added here by the dashboardTailwindSourcePlugin */';

    it('returns undefined for non-styles.css files', async () => {
        const plugin = setupPlugin([]);
        const result = await callTransformWithContext(plugin, {}, 'body {}', '/app/main.css');
        expect(result).toBeUndefined();
    });

    it('injects @source directives after the marker comment', async () => {
        const plugin = setupPlugin([
            {
                name: 'TestPlugin',
                pluginPath: '/ext/plugin.js',
                dashboardEntryPath: './dashboard/index.tsx',
            },
        ]);
        const css = `@tailwind base;\n${markerComment}\n@tailwind components;`;
        const result = await callTransformWithContext(plugin, {}, css, '/some/app/styles.css');
        expect(result.code).toContain(markerComment);
        expect(result.code).toContain("@source '");
        // The @source directive line should appear right after the marker comment
        const lines: string[] = result.code.split('\n');
        const markerIdx: number = lines.findIndex((l: string) => l.includes(markerComment));
        const sourceIdx: number = lines.findIndex((l: string) => l.trimStart().startsWith("@source '"));
        expect(sourceIdx).toBe(markerIdx + 1);
    });

    it('appends @source directives at end if marker comment not found', async () => {
        const plugin = setupPlugin([
            {
                name: 'TestPlugin',
                pluginPath: '/ext/plugin.js',
                dashboardEntryPath: './dashboard/index.tsx',
            },
        ]);
        const css = '@tailwind base;\n@tailwind components;';
        const result = await callTransformWithContext(plugin, {}, css, '/some/app/styles.css');
        expect(result.code).toContain("@source '");
        // Source should be at the end
        expect(result.code.endsWith("';")).toBe(true);
    });

    it('scans only the @vendure-io/ui source root when there are no extensions', async () => {
        const plugin = setupPlugin([]);
        const css = `@tailwind base;\n${markerComment}\n@tailwind components;`;
        const result = await callTransformWithContext(plugin, {}, css, '/some/app/styles.css');
        const sourceLines: string[] = result.code
            .split('\n')
            .filter((line: string) => line.trimStart().startsWith("@source '"));

        expect(sourceLines).toHaveLength(1);
        expect(sourceLines[0].replaceAll(path.sep, '/')).toMatch(/\/@vendure-io\/ui\/src';$/);
    });

    // #4706 — Tailwind @source directives should only be emitted for plugins
    // actually present in the runtime VendureConfig.plugins array.
    it('emits @source directives only for plugins active in vendureConfig.plugins', async () => {
        const plugin = setupPlugin(
            [
                {
                    name: 'ActivePlugin',
                    pluginPath: '/active/plugin.js',
                    dashboardEntryPath: './dashboard/index.tsx',
                },
                {
                    name: 'InactivePlugin',
                    pluginPath: '/inactive/plugin.js',
                    dashboardEntryPath: './dashboard/index.tsx',
                },
            ],
            new Set(['ActivePlugin']),
        );
        const css = `@tailwind base;\n${markerComment}\n@tailwind components;`;
        const result = await callTransformWithContext(plugin, {}, css, '/some/app/styles.css');
        const sourceLines: string[] = result.code
            .split('\n')
            .filter((l: string) => l.trimStart().startsWith("@source '"));
        expect(sourceLines.some((l: string) => l.includes("'/active/dashboard'"))).toBe(true);
        expect(sourceLines.some((l: string) => l.includes('/inactive/'))).toBe(false);
    });
    // #4719 — the dashboard's own utility classes live in the pre-built bundle
    describe('styles.css handling of the bundle', () => {
        function setupBundlePlugin(pluginInfo: PluginInfo[], packageRoot = '/fake/dashboard') {
            return setupConfigLoaderPlugin(dashboardTailwindSourcePlugin({ packageRoot }), pluginInfo);
        }

        it('adds @source for the bundle dir when transforming styles.css', async () => {
            const packageRoot = '/fake/dashboard';
            const plugin = setupBundlePlugin([], packageRoot);
            const css = `@tailwind utilities;\n${markerComment}\n`;
            const result = await callTransformWithContext(plugin, {}, css, '/some/app/styles.css');
            expect(result.code).toContain(`@source '${path.join(packageRoot, 'dist/bundle')}'`);
        });

        it('source mode: no bundle @source in styles.css', async () => {
            const plugin = setupConfigLoaderPlugin(
                dashboardTailwindSourcePlugin({ packageRoot: '/fake/dashboard', mode: 'source' }),
                [],
            );
            const css = `@tailwind utilities;\n${markerComment}\n`;
            const result = await callTransformWithContext(plugin, {}, css, '/some/app/styles.css');
            expect(result).toBeDefined();
            expect(result.code).not.toContain('dist/bundle');
        });

        it('does not transform other CSS files', async () => {
            const plugin = setupBundlePlugin([]);
            const css = `@tailwind utilities;\n${markerComment}\n`;
            const result = await callTransformWithContext(plugin, {}, css, '/some/app/other.css');
            expect(result).toBeUndefined();
        });
    });
});

// ─── bundleEntryPlugin (#4719) ───────────────────────────────────────────────

describe('bundleEntryPlugin', () => {
    /**
     * The plugin's transformIndexHtml is the object form: `{ order, handler }`.
     * This helper extracts the actual handler so we can call it consistently
     * with how Vite would.
     */
    function callBundleEntryTransform(plugin: Plugin, html: string, ctx: { filename: string }) {
        const hook = plugin.transformIndexHtml as
            | ((html: string, ctx: { filename: string }) => any)
            | { order?: 'pre' | 'post'; handler: (html: string, ctx: { filename: string }) => any };
        if (typeof hook === 'function') return hook(html, ctx);
        return hook.handler(html, ctx);
    }

    const sourceEntryHtml = [
        '<html>',
        '<head></head>',
        '<body>',
        '<div id="app"></div>',
        '<script type="module" src="/src/app/main.tsx"></script>',
        '</body>',
        '</html>',
    ].join('\n');

    it('declares transformIndexHtml with order: pre', () => {
        const plugin = bundleEntryPlugin();
        const hook = plugin.transformIndexHtml as any;
        // We use the object form to pin ordering — confirm the shape is intact
        expect(hook).toBeTypeOf('object');
        expect(hook.order).toBe('pre');
        expect(hook.handler).toBeTypeOf('function');
    });

    it('replaces the source-entry script with the bundled entry + styles.css import', () => {
        const plugin = bundleEntryPlugin();
        const result = callBundleEntryTransform(plugin, sourceEntryHtml, {
            filename: 'index.html',
        });
        expect(result).toContain('/dist/bundle/main.js');
        expect(result).toContain("import '/src/app/styles.css';");
        expect(result).not.toContain('/src/app/main.tsx');
    });

    it('does not load the pre-built dashboard.css, and imports styles.css after the bundle', () => {
        const plugin = bundleEntryPlugin();
        const result: string = callBundleEntryTransform(plugin, sourceEntryHtml, {
            filename: 'index.html',
        });
        // Two Tailwind outputs side by side break the cascade order of equal-specificity rules
        expect(result).not.toContain('dashboard.css');
        expect(result).not.toContain('extension-tailwind.css');
        // Must come after the bundle, as `import './styles.css'` does in main.tsx in source mode
        expect(result.indexOf('/src/app/styles.css')).toBeGreaterThan(result.indexOf('/dist/bundle/main.js'));
    });

    it('matches the script src even when Vite has already prepended the base path', () => {
        const plugin = bundleEntryPlugin();
        const htmlWithBase = sourceEntryHtml.replace(
            'src="/src/app/main.tsx"',
            'src="/dashboard/src/app/main.tsx"',
        );
        const result = callBundleEntryTransform(plugin, htmlWithBase, {
            filename: 'index.html',
        });
        expect(result).toContain('/dist/bundle/main.js');
        expect(result).not.toContain('main.tsx');
    });

    it('leaves HTML unchanged when the source-entry script is not present', () => {
        const plugin = bundleEntryPlugin();
        const unrelatedHtml = '<html><body><script src="/other.js"></script></body></html>';
        const result = callBundleEntryTransform(plugin, unrelatedHtml, {
            filename: 'index.html',
        });
        expect(result).toBe(unrelatedHtml);
    });

    it('passes Storybook HTML through unchanged', () => {
        const plugin = bundleEntryPlugin();
        const result = callBundleEntryTransform(plugin, sourceEntryHtml, {
            filename: 'iframe.html',
        });
        expect(result).toBe(sourceEntryHtml);
    });
});

// ─── viteConfigPlugin: bundle and source modes (#4719) ───────────────────────

describe('viteConfigPlugin: modes', () => {
    const packageRoot = '/fake/dashboard';

    // The package entry is the bundle, so extension code would otherwise load a second copy
    it('source mode: aliases @vendure/dashboard to the source entry', () => {
        const plugin = viteConfigPlugin({ packageRoot, mode: 'source' });
        const result = callConfig(plugin, {}, { command: 'serve' });
        const aliases = result.resolve.alias as Record<string, string>;
        expect(aliases['@vendure/dashboard']).toBe(path.resolve(packageRoot, './src/lib/index.ts'));
    });

    it('bundle mode (default): adds Vite resolve alias @vendure/dashboard -> dist/bundle/lib.js', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, {}, { command: 'serve' });
        const aliases = result.resolve.alias as Record<string, string>;
        expect(aliases['@vendure/dashboard']).toBe(path.resolve(packageRoot, './dist/bundle/lib.js'));
    });

    // A stale `lib.js` served from the browser's immutable cache alongside a fresh
    // `main.js` loads two copies of the shared chunks, splitting React contexts.
    it('bundle mode: versions the lib.js alias by bundle content so a changed bundle gets a new URL', () => {
        const realRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-bundle-'));
        const libEntry = path.join(realRoot, 'dist/bundle/lib.js');
        fs.mkdirSync(path.dirname(libEntry), { recursive: true });
        const getAlias = () => {
            const result = callConfig(viteConfigPlugin({ packageRoot: realRoot }), {}, { command: 'serve' });
            return (result.resolve.alias as Record<string, string>)['@vendure/dashboard'];
        };
        try {
            fs.writeFileSync(libEntry, 'export * from "./chunks/common-AAAA.js";');
            const first = getAlias();
            expect(first.startsWith(`${libEntry}?v=`)).toBe(true);
            expect(first.slice(`${libEntry}?v=`.length)).toMatch(/^[0-9a-f]{8}$/);
            expect(getAlias()).toBe(first);

            fs.writeFileSync(libEntry, 'export * from "./chunks/common-BBBB.js";');
            expect(getAlias()).not.toBe(first);
        } finally {
            fs.rmSync(realRoot, { recursive: true, force: true });
        }
    });

    // With the bundle, aliasing these to the source would load a second copy of src/lib.
    // deprecatedAliasPlugin redirects them to the bundle instead.
    it('bundle mode: no @/vdb or @/graphql alias to the source', () => {
        const plugin = viteConfigPlugin({ packageRoot });
        const result = callConfig(plugin, {}, { command: 'serve' });
        const aliases = result.resolve.alias as Record<string, string>;
        expect(aliases['@/vdb']).toBeUndefined();
        expect(aliases['@/graphql']).toBeUndefined();
    });

    // Otherwise the bundle gets a raw `@lingui/core` while extension code gets an
    // optimized copy (two `i18n` singletons), and it is discovered late on cold start.
    it('optimizeDeps.include pre-bundles the Lingui runtime in both modes', () => {
        const source = callConfig(
            viteConfigPlugin({ packageRoot, mode: 'source' }),
            {},
            { command: 'serve' },
        );
        const bundle = callConfig(viteConfigPlugin({ packageRoot }), {}, { command: 'serve' });
        for (const result of [source, bundle]) {
            expect(result.optimizeDeps.include).toContain('@lingui/core');
            expect(result.optimizeDeps.include).toContain('@lingui/react');
        }
    });

    it('optimizeDeps.exclude always includes virtual:plugin-translations', () => {
        const source = callConfig(
            viteConfigPlugin({ packageRoot, mode: 'source' }),
            {},
            { command: 'serve' },
        );
        const bundle = callConfig(viteConfigPlugin({ packageRoot }), {}, { command: 'serve' });
        expect(source.optimizeDeps.exclude).toContain('virtual:plugin-translations');
        expect(bundle.optimizeDeps.exclude).toContain('virtual:plugin-translations');
    });

    it('optimizeDeps.exclude still contains @vendure/dashboard + @/vdb in both modes', () => {
        // Source mode needs them excluded so Vite doesn't try to pre-bundle the
        // dashboard source. Bundle mode keeps them excluded as well so Vite's
        // dep scanner doesn't walk into the dashboard's source files for things
        // like `await import('virtual:plugin-translations')` in load-i18n-messages.
        const source = callConfig(
            viteConfigPlugin({ packageRoot, mode: 'source' }),
            {},
            { command: 'serve' },
        );
        const bundle = callConfig(viteConfigPlugin({ packageRoot }), {}, { command: 'serve' });
        for (const result of [source, bundle]) {
            expect(result.optimizeDeps.exclude).toContain('@vendure/dashboard');
            expect(result.optimizeDeps.exclude).toContain('@/vdb');
        }
    });
});

// ─── deprecatedAliasPlugin ───────────────────────────────────────────────────

describe('deprecatedAliasPlugin', () => {
    const packageRoot = '/fake/dashboard';

    function setup() {
        const plugin = deprecatedAliasPlugin({ packageRoot });
        const warn = vi.fn();
        (plugin.configResolved as any)({ logger: { warn } });
        const resolveId = (source: string, importer?: string) =>
            (plugin.resolveId as any).call({}, source, importer);
        return { resolveId, warn };
    }

    it('redirects @/vdb and @/graphql imports to the bundle library entry', () => {
        const { resolveId } = setup();
        const libEntry = path.resolve(packageRoot, './dist/bundle/lib.js');
        expect(resolveId('@/vdb/components/ui/button', '/app/ext.tsx')).toBe(libEntry);
        expect(resolveId('@/vdb', '/app/ext.tsx')).toBe(libEntry);
        expect(resolveId('@/graphql/graphql', '/app/ext.tsx')).toBe(libEntry);
    });

    it('ignores other imports', () => {
        const { resolveId, warn } = setup();
        expect(resolveId('@/gql', '/app/ext.tsx')).toBeUndefined();
        expect(resolveId('@/vdbx/foo', '/app/ext.tsx')).toBeUndefined();
        expect(resolveId('@vendure/dashboard', '/app/ext.tsx')).toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
    });

    it('warns once per importing file', () => {
        const { resolveId, warn } = setup();
        resolveId('@/vdb/components/ui/button', '/app/a.tsx');
        resolveId('@/vdb/components/ui/input', '/app/a.tsx');
        resolveId('@/graphql/graphql', '/app/b.tsx');
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn.mock.calls[0][0]).toContain('"@/vdb/components/ui/button"');
        expect(warn.mock.calls[0][0]).toContain('@vendure/dashboard');
        expect(warn.mock.calls[1][0]).toContain('"@/graphql"');
    });
});

// ─── filterActivePluginInfo ──────────────────────────────────────────────────

describe('filterActivePluginInfo', () => {
    function makePluginInfo(name: string): PluginInfo {
        return { name, pluginPath: `/${name}.js`, dashboardEntryPath: './ui.tsx' };
    }

    function makePluginClass(name: string) {
        const cls = class {};
        Object.defineProperty(cls, 'name', { value: name });
        return cls;
    }

    it('keeps only entries whose class name appears in vendureConfig.plugins', () => {
        const result = filterActivePluginInfo(
            [makePluginInfo('A'), makePluginInfo('B'), makePluginInfo('C')],
            { plugins: [makePluginClass('A'), makePluginClass('C')] },
        );
        expect(result.map(p => p.name)).toEqual(['A', 'C']);
    });

    it('returns an empty array when vendureConfig.plugins is empty', () => {
        const result = filterActivePluginInfo([makePluginInfo('A')], { plugins: [] });
        expect(result).toEqual([]);
    });

    // Fails open: a missing `plugins` key means "no filtering information",
    // not "disable everything", so the discovered pluginInfo is returned as-is.
    it('returns pluginInfo unchanged when the plugins key is missing', () => {
        const result = filterActivePluginInfo([makePluginInfo('A')], {});
        expect(result.map(p => p.name)).toEqual(['A']);
    });

    // Some plugins return a NestJS DynamicModule from their `init()` method
    // (`{ module: SomePluginClass, providers: [...] }`); the helper must
    // unwrap that to read the class name.
    it('reads class name from DynamicModule entries', () => {
        const result = filterActivePluginInfo([makePluginInfo('DynamicOne')], {
            plugins: [{ module: makePluginClass('DynamicOne') } as any],
        });
        expect(result.map(p => p.name)).toEqual(['DynamicOne']);
    });

    it('ignores entries without a resolvable class name', () => {
        const result = filterActivePluginInfo([makePluginInfo('A'), makePluginInfo('B')], {
            plugins: [null as any, undefined as any, {} as any, makePluginClass('A')],
        });
        expect(result.map(p => p.name)).toEqual(['A']);
    });

    describe('composed plugins', () => {
        function makeVendurePlugin(name: string, plugins: VendurePluginMetadata['plugins'] = []) {
            const cls = makePluginClass(name);
            VendurePlugin({ plugins })(cls);
            return cls;
        }

        it('keeps a composed plugin when only the parent is in vendureConfig.plugins', () => {
            const child = makeVendurePlugin('ChildPlugin');
            const parent = makeVendurePlugin('ParentPlugin', [child]);
            const result = filterActivePluginInfo(
                [makePluginInfo('ChildPlugin'), makePluginInfo('ParentPlugin'), makePluginInfo('Other')],
                { plugins: [parent] },
            );
            expect(result.map(p => p.name)).toEqual(['ChildPlugin', 'ParentPlugin']);
        });

        it('follows composed plugins through nested DynamicModule entries', () => {
            const grandChild = makeVendurePlugin('GrandChildPlugin');
            const child = makeVendurePlugin('ChildPlugin', [{ module: grandChild }]);
            const parent = makeVendurePlugin('ParentPlugin', [{ module: child }]);
            const result = filterActivePluginInfo(
                [makePluginInfo('GrandChildPlugin'), makePluginInfo('ChildPlugin')],
                { plugins: [{ module: parent }] },
            );
            expect(result.map(p => p.name)).toEqual(['GrandChildPlugin', 'ChildPlugin']);
        });

        it('lists each plugin once when the composed plugin is also in vendureConfig.plugins', () => {
            const child = makeVendurePlugin('ChildPlugin');
            const parent = makeVendurePlugin('ParentPlugin', [child]);
            const result = filterActivePluginInfo(
                [makePluginInfo('ChildPlugin'), makePluginInfo('ParentPlugin')],
                { plugins: [parent, child, parent] },
            );
            expect(result.map(p => p.name)).toEqual(['ChildPlugin', 'ParentPlugin']);
        });

        it('stops at a plugin that composes itself', () => {
            const selfComposing = makePluginClass('SelfComposingPlugin');
            VendurePlugin({ plugins: [selfComposing] })(selfComposing);
            const result = filterActivePluginInfo([makePluginInfo('SelfComposingPlugin')], {
                plugins: [selfComposing],
            });
            expect(result.map(p => p.name)).toEqual(['SelfComposingPlugin']);
        });
    });
});

// ─── chunkHashPlugin ────────────────────────────────────────────────────────

describe('chunkHashPlugin', () => {
    function callAugmentChunkHash(plugin: Plugin) {
        return (plugin.augmentChunkHash as () => string)();
    }

    it('applies only to builds', () => {
        expect(chunkHashPlugin().apply).toBe('build');
    });

    // #5564 — a new value on each call, so no build reuses a chunk hash from another build
    it('returns a new value on each call', () => {
        const plugin = chunkHashPlugin();
        const first = callAugmentChunkHash(plugin);
        expect(first).toMatch(/^[0-9a-f-]{36}$/);
        expect(callAugmentChunkHash(plugin)).not.toBe(first);
    });
});

describe('vendureDashboardPlugin: chunkHash wiring', () => {
    const originalLinguiConfig = process.env.LINGUI_CONFIG;

    afterEach(() => {
        if (originalLinguiConfig === undefined) {
            delete process.env.LINGUI_CONFIG;
        } else {
            process.env.LINGUI_CONFIG = originalLinguiConfig;
        }
    });

    // Every other plugin is disabled, so the test constructs only the plugins it checks.
    const otherPluginsDisabled = {
        tanstackRouter: true,
        linguiBabel: true,
        react: true,
        lingui: true,
        themeVariables: true,
        tailwindSource: true,
        tailwindcss: true,
        configLoader: true,
        bundleEntry: true,
        adminApiSchema: true,
        dashboardMetadata: true,
        uiConfig: true,
        gqlTada: true,
        transformIndexHtml: true,
        translations: true,
        hmr: true,
    };

    function pluginNames(disablePlugins?: VitePluginVendureDashboardOptions['disablePlugins']) {
        return createDashboardPlugins(
            {
                vendureConfigPath: './vendure-config.ts',
                disablePlugins: { ...otherPluginsDisabled, ...disablePlugins },
            },
            path.resolve(import.meta.dirname, '../..'),
        )
            .flat()
            .map(p => (p && typeof p === 'object' && 'name' in p ? p.name : undefined));
    }

    // #5564
    it('includes the chunk hash plugin by default', () => {
        expect(pluginNames()).toContain('vendure:chunk-hash');
    });

    // #5564 — disabling viteConfig must not turn the fix off
    it('keeps the chunk hash plugin when viteConfig is disabled', () => {
        expect(pluginNames({ viteConfig: true })).toContain('vendure:chunk-hash');
    });

    it('drops the chunk hash plugin when chunkHash is disabled', () => {
        expect(pluginNames({ chunkHash: true })).not.toContain('vendure:chunk-hash');
    });

    it('includes the dependency fallback plugin, unless dependencyFallback is disabled', () => {
        expect(pluginNames()).toContain('vendure:dependency-fallback');
        expect(pluginNames({ viteConfig: true })).toContain('vendure:dependency-fallback');
        expect(pluginNames({ dependencyFallback: true })).not.toContain('vendure:dependency-fallback');
    });
});

// ─── vendureDashboardPlugin: bundle and source modes (#4719) ─────────────────

describe('vendureDashboardPlugin: modes', () => {
    function pluginNames(mode?: 'bundle' | 'source') {
        return createDashboardPlugins(
            {
                vendureConfigPath: './vendure-config.ts',
                // These read the Vendure config or the file system when created
                disablePlugins: { configLoader: true, gqlTada: true, translations: true },
            },
            path.resolve(import.meta.dirname, '../..'),
            mode,
        )
            .flat(Infinity as 1)
            .map(p => (p && typeof p === 'object' && 'name' in p ? p.name : undefined));
    }

    it('bundle mode (default): serves the bundle, without the TanStack Router plugin', () => {
        const names = pluginNames();
        expect(names).toContain('vendure:bundle-entry');
        expect(names).toContain('vendure:deprecated-alias');
        expect(names.some(n => n?.startsWith('tanstack-router'))).toBe(false);
    });

    it('source mode: generates the route tree, without the bundle plugins', () => {
        const names = pluginNames('source');
        expect(names).not.toContain('vendure:bundle-entry');
        expect(names).not.toContain('vendure:deprecated-alias');
        expect(names.some(n => n?.startsWith('tanstack-router'))).toBe(true);
    });
});

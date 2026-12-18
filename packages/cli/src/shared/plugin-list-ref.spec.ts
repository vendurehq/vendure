import { Project } from 'ts-morph';
import { describe, expect, it } from 'vitest';

import {
    DeclaredPluginList,
    declaredPluginLists,
    findPluginList,
    PluginListIdNotFoundError,
    PluginListNotEditableError,
    PluginListRef,
} from './plugin-list-ref.js';
import type { ResolvedCommandManifest } from './resolve-cli-plugins.js';

const shopList: DeclaredPluginList = {
    packageName: '@acme/shop',
    descriptor: {
        function: 'defineShopExtension',
        modules: ['@acme/shop', '@acme/shop-config'],
        property: 'plugins',
        idProperty: 'id',
        defaultId: 'store',
    },
};

function projectWith(files: Record<string, string>): Project {
    const project = new Project({ useInMemoryFileSystem: true });
    project.createDirectory('/app');
    for (const [file, text] of Object.entries(files)) {
        project.createSourceFile(`/app/${file}`, text);
    }
    return project;
}

/** Adds a plugin to the list, and returns the id of the call whose list it went into. */
function idOfListAddedTo(list: PluginListRef | undefined): string | undefined {
    if (!list) {
        return undefined;
    }
    list.addToPluginsArray('NewPlugin.init({})');
    return /id: ['`]([\w-]+)['`],\s*plugins: \[[^\]]*NewPlugin/.exec(list.sourceFile.getText())?.[1];
}

function errorOf(fn: () => unknown): PluginListNotEditableError {
    try {
        fn();
    } catch (e) {
        if (e instanceof PluginListNotEditableError) {
            return e;
        }
        throw e;
    }
    throw new Error('expected a PluginListNotEditableError');
}

describe('findPluginList', () => {
    it('finds the plugins array of the call a package describes, and adds to it', () => {
        const project = projectWith({
            'src/vendure-config.ts': [
                "import { defineShopConfig, defineShopExtension } from '@acme/shop';",
                "const store = defineShopExtension({ id: 'store', plugins: [SearchPlugin.init({})] });",
                'export const config = defineShopConfig({ plugins: [store] });',
            ].join('\n'),
        });

        const list = findPluginList(project, [shopList]);
        list?.addToPluginsArray('ReviewsPlugin.init({})');

        expect(list?.sourceFile.getText()).toContain(
            'plugins: [SearchPlugin.init({}), ReviewsPlugin.init({})]',
        );
    });

    it('matches a call imported under another name, or through a namespace import', () => {
        const aliased = projectWith({
            'a.ts': "import { defineShopExtension as ext } from '@acme/shop-config';\next({ id: 'x', plugins: [] });",
        });
        const namespaced = projectWith({
            'b.ts': "import * as shop from '@acme/shop';\nshop.defineShopExtension({ id: 'x', plugins: [] });",
        });

        expect(idOfListAddedTo(findPluginList(aliased, [shopList]))).toBe('x');
        expect(idOfListAddedTo(findPluginList(namespaced, [shopList]))).toBe('x');
    });

    it('ignores a type-only import, which brings in no function to call', () => {
        const project = projectWith({
            'a.ts': [
                "import type { defineShopExtension } from '@acme/shop';",
                "import { type defineShopExtension as ext } from '@acme/shop-config';",
                "defineShopExtension({ id: 'store', plugins: [] });",
                "ext({ id: 'store', plugins: [] });",
            ].join('\n'),
        });

        expect(findPluginList(project, [shopList])).toBeUndefined();
    });

    it('ignores a local name that shadows the imported function', () => {
        const project = projectWith({
            'a.ts': [
                "import { defineShopExtension } from '@acme/shop';",
                "defineShopExtension({ id: 'store', plugins: [] });",
                'function other(defineShopExtension: (input: object) => void) {',
                "    defineShopExtension({ id: 'local', plugins: [] });",
                '}',
            ].join('\n'),
        });

        expect(idOfListAddedTo(findPluginList(project, [shopList]))).toBe('store');
    });

    it('ignores a function of the same name from another module, so a VendureConfig is looked for', () => {
        const project = projectWith({
            'a.ts': "import { defineShopExtension } from './local';\ndefineShopExtension({ plugins: [] });",
        });

        expect(findPluginList(project, [shopList])).toBeUndefined();
    });

    it('picks the call whose id is the default when there are several', () => {
        const project = projectWith({
            'a.ts': [
                "import { defineShopExtension } from '@acme/shop';",
                "defineShopExtension({ id: 'erp', plugins: [] });",
                "defineShopExtension({ id: 'store', plugins: [] });",
            ].join('\n'),
        });

        expect(idOfListAddedTo(findPluginList(project, [shopList]))).toBe('store');
    });

    it('stops, naming every call, when several calls have no default', () => {
        const project = projectWith({
            'a.ts': [
                "import { defineShopExtension } from '@acme/shop';",
                "defineShopExtension({ id: 'erp', plugins: [] });",
                "defineShopExtension({ id: 'crm', plugins: [] });",
            ].join('\n'),
        });

        const error = errorOf(() => findPluginList(project, [shopList]));

        expect(error.location).toBe('a.ts:2');
        expect(error.reason).toBe(
            'there are 2 defineShopExtension() calls ("erp" (a.ts:2), "crm" (a.ts:3)), and none has the id "store"',
        );
    });

    it('stops when more than one call has the default id, or the descriptor has no default', () => {
        const twoStores = projectWith({
            'a.ts': [
                "import { defineShopExtension } from '@acme/shop';",
                "defineShopExtension({ id: 'store', plugins: [] });",
                "defineShopExtension({ id: 'store', plugins: [] });",
            ].join('\n'),
        });
        const noDefault: DeclaredPluginList = {
            packageName: '@acme/shop',
            descriptor: { function: 'defineShopExtension', modules: ['@acme/shop'], property: 'plugins' },
        };

        expect(errorOf(() => findPluginList(twoStores, [shopList])).reason).toBe(
            'there are 2 defineShopExtension() calls ("store" (a.ts:2), "store" (a.ts:3)), and more than one has the id "store"',
        );
        expect(errorOf(() => findPluginList(twoStores, [noDefault])).reason).toBe(
            'there are 2 defineShopExtension() calls (a.ts:2, a.ts:3), and nothing says which one to add the plugin to',
        );
    });

    it('stops at the file and line of a plugins list that is not an array literal', () => {
        const project = projectWith({
            'a.ts': [
                "import { defineShopExtension } from '@acme/shop';",
                'const mine = [];',
                "defineShopExtension({ id: 'store',",
                '    plugins: mine });',
            ].join('\n'),
        });

        const error = errorOf(() => findPluginList(project, [shopList]));

        expect(error.location).toBe('a.ts:4');
        expect(error.reason).toBe('"plugins" of defineShopExtension() is not an array literal');
    });

    it('stops when the argument is not an object literal, or has no plugins property', () => {
        const notLiteral = projectWith({
            'a.ts': "import { defineShopExtension } from '@acme/shop';\ndefineShopExtension(input);",
        });
        const noPlugins = projectWith({
            'a.ts': "import { defineShopExtension } from '@acme/shop';\ndefineShopExtension({ ...base });",
        });

        expect(errorOf(() => findPluginList(notLiteral, [shopList])).reason).toBe(
            'the argument of defineShopExtension() is not an object literal',
        );
        expect(errorOf(() => findPluginList(noPlugins, [shopList])).reason).toBe(
            'the argument of defineShopExtension() has no "plugins" property',
        );
    });

    it('looks only in the file named with --config, compared as a whole path', () => {
        const project = projectWith({
            'src/vendure-config.ts':
                "import { defineShopExtension } from '@acme/shop';\ndefineShopExtension({ id: 'store', plugins: [] });",
            'config.ts': 'export const config = {};',
        });

        expect(findPluginList(project, [shopList], { configFile: '/app/config.ts' })).toBeUndefined();
        expect(
            idOfListAddedTo(
                findPluginList(project, [shopList], { configFile: '/app/src/vendure-config.ts' }),
            ),
        ).toBe('store');
    });

    it('uses a single call whatever its id, and reads an id written as a template literal', () => {
        const single = projectWith({
            'a.ts': "import { defineShopExtension } from '@acme/shop';\ndefineShopExtension({ id: 'erp', plugins: [] });",
        });
        const template = projectWith({
            'a.ts': [
                "import { defineShopExtension } from '@acme/shop';",
                "defineShopExtension({ id: 'erp', plugins: [] });",
                'defineShopExtension({ id: `store`, plugins: [] });',
            ].join('\n'),
        });

        expect(idOfListAddedTo(findPluginList(single, [shopList]))).toBe('erp');
        expect(idOfListAddedTo(findPluginList(template, [shopList]))).toBe('store');
    });
});

describe('findPluginList with an extension', () => {
    const calls = [
        "import { defineShopExtension } from '@acme/shop';",
        "defineShopExtension({ id: 'erp', plugins: [] });",
        "defineShopExtension({ id: 'crm', plugins: [] });",
    ];

    it('offers the ids to choose from when several calls have no default', () => {
        const error = errorOf(() => findPluginList(projectWith({ 'a.ts': calls.join('\n') }), [shopList]));

        expect(error.choices).toEqual(['erp', 'crm']);
    });

    it('offers no choice when a call has no id, or an id repeats, or several have the default', () => {
        const noId = projectWith({
            'a.ts': [...calls, 'defineShopExtension({ plugins: [] });'].join('\n'),
        });
        const repeated = projectWith({
            'a.ts': [...calls, "defineShopExtension({ id: 'erp', plugins: [] });"].join('\n'),
        });
        const twoStores = projectWith({
            'a.ts': [
                "import { defineShopExtension } from '@acme/shop';",
                "defineShopExtension({ id: 'store', plugins: [] });",
                "defineShopExtension({ id: 'store', plugins: [] });",
            ].join('\n'),
        });

        expect(errorOf(() => findPluginList(noId, [shopList])).choices).toBeUndefined();
        expect(errorOf(() => findPluginList(repeated, [shopList])).choices).toBeUndefined();
        expect(errorOf(() => findPluginList(twoStores, [shopList])).choices).toBeUndefined();
    });

    it('adds to the call with the id, where no call has the default', () => {
        const project = projectWith({ 'a.ts': calls.join('\n') });

        expect(idOfListAddedTo(findPluginList(project, [shopList], { extension: 'crm' }))).toBe('crm');
    });

    it('takes the id over the default, and over a single call', () => {
        const withStore = projectWith({
            'a.ts': [...calls, "defineShopExtension({ id: 'store', plugins: [] });"].join('\n'),
        });
        const single = projectWith({
            'a.ts': "import { defineShopExtension } from '@acme/shop';\ndefineShopExtension({ id: 'erp', plugins: [] });",
        });

        expect(idOfListAddedTo(findPluginList(withStore, [shopList], { extension: 'erp' }))).toBe('erp');
        expect(() => findPluginList(single, [shopList], { extension: 'store' })).toThrow(
            PluginListIdNotFoundError,
        );
    });

    it('finds the id in a later descriptor, and in the file --config names', () => {
        const other: DeclaredPluginList = {
            packageName: '@acme/other',
            descriptor: {
                function: 'defineOther',
                modules: ['@acme/other'],
                property: 'plugins',
                idProperty: 'id',
            },
        };
        const project = projectWith({
            'a.ts': calls.join('\n'),
            'b.ts': "import { defineOther } from '@acme/other';\ndefineOther({ id: 'extra', plugins: [] });",
        });

        expect(idOfListAddedTo(findPluginList(project, [shopList, other], { extension: 'extra' }))).toBe(
            'extra',
        );
        expect(() =>
            findPluginList(project, [shopList, other], { extension: 'extra', configFile: '/app/a.ts' }),
        ).toThrow(PluginListIdNotFoundError);
    });

    it('names the ids found when no call has the id', () => {
        const project = projectWith({ 'a.ts': calls.join('\n') });

        let error: unknown;
        try {
            findPluginList(project, [shopList], { extension: 'nope' });
        } catch (e) {
            error = e;
        }

        expect(error).toBeInstanceOf(PluginListIdNotFoundError);
        expect((error as PluginListIdNotFoundError).id).toBe('nope');
        expect((error as PluginListIdNotFoundError).found).toEqual(['erp', 'crm']);
        expect((error as PluginListIdNotFoundError).message).toBe('the ids found are "erp", "crm"');
    });

    it('fails when the project has no plugin list to choose from', () => {
        const project = projectWith({ 'a.ts': 'export const config = {};' });

        expect(() => findPluginList(project, [shopList], { extension: 'erp' })).toThrow(
            'the project has no call to a plugin list function that has an id',
        );
        expect(() => findPluginList(project, [], { extension: 'erp' })).toThrow(PluginListIdNotFoundError);
    });

    it('stops when several calls have the id', () => {
        const project = projectWith({
            'a.ts': [...calls, "defineShopExtension({ id: 'erp', plugins: [] });"].join('\n'),
        });

        expect(errorOf(() => findPluginList(project, [shopList], { extension: 'erp' })).reason).toBe(
            'there are 2 calls with the id "erp" (a.ts:2, a.ts:4)',
        );
    });
});

describe('declaredPluginLists', () => {
    const manifest = (packageName: string, scope: 'project' | 'user', pluginLists?: unknown[]) =>
        ({
            packageName,
            scope,
            definitionsPath: '',
            manifest: {
                manifestVersion: 1,
                package: packageName,
                version: '1.0.0',
                commands: [],
                pluginLists,
            },
        }) as unknown as ResolvedCommandManifest;

    it("lists the project's packages first, and skips a descriptor the CLI cannot use", () => {
        const lists = declaredPluginLists([
            manifest('@a/user', 'user', [shopList.descriptor]),
            manifest('@a/none', 'project'),
            manifest('@a/project', 'project', [
                { function: '', modules: [], property: 'plugins' },
                shopList.descriptor,
            ]),
        ]);

        expect(lists.map(l => l.packageName)).toEqual(['@a/project', '@a/user']);
    });
});

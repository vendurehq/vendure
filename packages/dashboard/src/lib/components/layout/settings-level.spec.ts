import { describe, expect, it } from 'vitest';

import { type NavMenuItem, type NavMenuSection } from '../../framework/nav-menu/nav-menu-extensions.js';

import { getSettingsLandingItem, getSettingsLevelGroups } from './settings-level.js';

function item(id: string, order = 100): NavMenuItem {
    return { id, title: id, url: `/${id}`, order };
}

function section(id: string, items: NavMenuItem[]): NavMenuSection {
    return { id, title: id, placement: 'bottom', items };
}

function shape(groups: ReturnType<typeof getSettingsLevelGroups>) {
    return groups.map(group => [group.id, group.entries.map(entry => entry.item.id)]);
}

describe('getSettingsLevelGroups', () => {
    it('splits the built-in Settings section into Store, Selling and Organization', () => {
        const groups = getSettingsLevelGroups([
            section('settings', [
                item('sellers', 100),
                item('stores', 200),
                item('markets', 210),
                item('stock-locations', 300),
                item('administrators', 400),
                item('payment-methods', 700),
                item('global-settings', 1200),
            ]),
        ]);

        // Built-in items follow the order of their group, not their `order` in the section.
        expect(shape(groups)).toEqual([
            ['store', ['stores', 'markets']],
            ['selling', ['payment-methods', 'stock-locations']],
            ['organization', ['administrators', 'sellers', 'global-settings']],
        ]);
        expect(groups.map(group => group.title)).toEqual(['Store', 'Selling', 'Organization']);
    });

    it('keeps the section of every page, so extension anchors do not change', () => {
        const [store] = getSettingsLevelGroups([section('settings', [item('stores')])]);

        expect(store.entries[0].parentId).toBe('settings');
    });

    it('draws every other section with several pages as a group titled after the section', () => {
        const groups = getSettingsLevelGroups([
            section('settings', [item('stores')]),
            section('system', [item('job-queue'), item('scheduled-tasks')]),
            section('mcp', [item('mcp-overview'), item('mcp-tools')]),
        ]);

        expect(shape(groups)).toEqual([
            ['store', ['stores']],
            ['system', ['job-queue', 'scheduled-tasks']],
            ['mcp', ['mcp-overview', 'mcp-tools']],
        ]);
        expect(groups[1].title).toBe('system');
    });

    it('puts unknown Settings pages, one-page sections and bottom links in More, last', () => {
        const link: NavMenuItem = { ...item('help'), placement: 'bottom' };
        const groups = getSettingsLevelGroups([
            link,
            section('settings', [item('stores'), item('loyalty')]),
            section('reports', [item('report-list')]),
            section('system', [item('job-queue'), item('api-keys')]),
        ]);

        expect(shape(groups)).toEqual([
            ['store', ['stores']],
            ['system', ['job-queue', 'api-keys']],
            ['more', ['help', 'loyalty', 'report-list']],
        ]);
        expect(groups.at(-1)?.entries.map(entry => entry.parentId)).toEqual([
            undefined,
            'settings',
            'reports',
        ]);
    });

    it('leaves out groups without pages', () => {
        expect(getSettingsLevelGroups([section('settings', []), section('system', [])])).toEqual([]);
    });
});

describe('getSettingsLandingItem', () => {
    it('is the first page of the first group', () => {
        const groups = getSettingsLevelGroups([section('settings', [item('roles'), item('markets')])]);

        expect(getSettingsLandingItem(groups)?.id).toBe('markets');
    });

    it('is undefined without pages', () => {
        expect(getSettingsLandingItem([])).toBeUndefined();
    });
});

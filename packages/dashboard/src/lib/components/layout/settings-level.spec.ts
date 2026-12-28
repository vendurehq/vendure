import { describe, expect, it } from 'vitest';

import { type NavMenuItem, type NavMenuSection } from '../../framework/nav-menu/nav-menu-extensions.js';

import { getSettingsLandingItem, getSettingsLevelGroups } from './settings-level.js';

function item(id: string, order = 100): NavMenuItem {
    return { id, title: id, url: `/${id}`, order };
}

function section(id: string, items: NavMenuItem[]): NavMenuSection {
    return { id, title: id, placement: 'bottom', items };
}

/** The groups of an admin who may see every registered entry. */
function groupsOf(entries: Array<NavMenuSection | NavMenuItem>) {
    return getSettingsLevelGroups(entries, entries);
}

function shape(groups: ReturnType<typeof getSettingsLevelGroups>) {
    return groups.map(group => [group.id, group.entries.map(entry => entry.item.id)]);
}

describe('getSettingsLevelGroups', () => {
    it('splits the built-in Settings section into Store, Selling and Organization', () => {
        const groups = groupsOf([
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
        const [store] = groupsOf([section('settings', [item('stores')])]);

        expect(store.entries[0].parentId).toBe('settings');
    });

    it('draws every other section with several pages as a group titled after the section', () => {
        const groups = groupsOf([
            section('settings', [item('stores')]),
            section('system', [item('job-queue'), item('scheduled-tasks')]),
            section('mcp', [item('mcp-overview'), item('mcp-tools')]),
        ]);

        expect(shape(groups)).toEqual([
            ['store', ['stores']],
            ['section-system', ['job-queue', 'scheduled-tasks']],
            ['section-mcp', ['mcp-overview', 'mcp-tools']],
        ]);
        expect(groups[1].title).toBe('system');
    });

    it('puts unknown Settings pages, one-page sections and bottom links in More, last', () => {
        const link: NavMenuItem = { ...item('help'), placement: 'bottom' };
        const groups = groupsOf([
            link,
            section('settings', [item('stores'), item('loyalty')]),
            section('reports', [item('report-list')]),
            section('system', [item('job-queue'), item('api-keys')]),
        ]);

        expect(shape(groups)).toEqual([
            ['store', ['stores']],
            ['section-system', ['job-queue', 'api-keys']],
            ['more', ['help', 'loyalty', 'report-list']],
        ]);
        expect(groups.at(-1)?.entries.map(entry => entry.parentId)).toEqual([
            undefined,
            'settings',
            'reports',
        ]);
    });

    it('keeps a page in the group of its section when the admin may see no other page of it', () => {
        const registered = [
            section('system', [item('job-queue'), item('scheduled-tasks'), item('api-keys')]),
        ];

        const groups = getSettingsLevelGroups([section('system', [item('job-queue')])], registered);

        expect(shape(groups)).toEqual([['section-system', ['job-queue']]]);
    });

    it('gives a plugin section named like a built-in group its own id', () => {
        const groups = groupsOf([
            section('settings', [item('stores'), item('loyalty')]),
            section('store', [item('store-themes'), item('store-hours')]),
            section('more', [item('more-a'), item('more-b')]),
        ]);

        expect(groups.map(group => group.id)).toEqual(['store', 'section-store', 'section-more', 'more']);
    });

    it('leaves out groups without pages', () => {
        expect(groupsOf([section('settings', []), section('system', [])])).toEqual([]);
    });
});

describe('getSettingsLandingItem', () => {
    it('is the first page of the first group', () => {
        const groups = groupsOf([section('settings', [item('roles'), item('markets')])]);

        expect(getSettingsLandingItem(groups)?.id).toBe('markets');
    });

    it('is undefined without pages', () => {
        expect(getSettingsLandingItem([])).toBeUndefined();
    });
});

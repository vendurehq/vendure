import {
    DashboardCommandPaletteItemBase,
    DashboardCommandPaletteItemDefinition,
} from '@/vdb/framework/extension-api/types/command-palette.js';
import {
    NavigationShortcut,
    NavMenuItem,
    NavMenuSection,
} from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { Settings2, Star, Tags } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';

import { buildCommandPaletteGroups, filterCommandPaletteGroups } from './command-palette-items.js';

const item = (id: string, shortcut?: NavigationShortcut): NavMenuItem => ({
    id,
    title: id,
    url: `/${id}`,
    shortcut,
    placement: 'top',
});

describe('buildCommandPaletteGroups', () => {
    it('puts top-level pages first, then one group per section in menu order', () => {
        const catalog: NavMenuSection = {
            id: 'catalog',
            title: 'Catalog',
            icon: Tags,
            placement: 'top',
            items: [item('products'), item('facets')],
        };
        const settings: NavMenuSection = {
            id: 'settings',
            title: 'Settings',
            icon: Settings2,
            placement: 'bottom',
            items: [item('channels')],
        };
        const unplaced: NavMenuSection = { id: 'unplaced', title: 'Unplaced', items: [item('x')] };

        const groups = buildCommandPaletteGroups([settings, catalog, unplaced, item('insights')]);

        expect(groups.map(g => g.id)).toEqual(['top-level', 'catalog', 'settings']);
        expect(groups[0].title).toBeUndefined();
        const insights = groups[0].items[0];
        expect(groups[0].items).toHaveLength(1);
        expect(insights).toMatchObject({ id: 'insights', title: 'insights', url: '/insights' });
        expect(insights.sectionTitle).toBeUndefined();
        expect(groups[1].title).toBe('Catalog');
        expect(groups[1].items.map(i => i.id)).toEqual(['products', 'facets']);
        expect(groups[1].items[0]).toMatchObject({ sectionTitle: 'Catalog', icon: Tags });
    });

    it('keeps an item icon over the section icon', () => {
        const own = { ...item('products'), icon: Settings2 };
        const [group] = buildCommandPaletteGroups([
            { id: 's', title: 'S', icon: Tags, placement: 'top', items: [own] },
        ]);
        expect(group.items[0].icon).toBe(Settings2);
    });

    it('drops sections without items and has no top-level group without top-level pages', () => {
        const groups = buildCommandPaletteGroups([
            { id: 'empty', title: 'Empty', placement: 'top', items: [] },
            { id: 'catalog', title: 'Catalog', placement: 'top', items: [item('products')] },
        ]);
        expect(groups.map(g => g.id)).toEqual(['catalog']);
    });

    it('shows only the shortcuts the G chord accepts', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const groups = buildCommandPaletteGroups([
            {
                id: 'catalog',
                title: 'Catalog',
                placement: 'top',
                items: [item('products', 'p'), item('one', 'x'), item('two', 'x')],
            },
        ]);
        expect(groups[0].items.map(i => i.shortcut)).toEqual(['p', undefined, undefined]);
    });
});

describe('buildCommandPaletteGroups with extension entries', () => {
    const catalog: NavMenuSection = {
        id: 'catalog',
        title: 'Catalog',
        icon: Tags,
        placement: 'top',
        items: [item('products')],
    };
    const entry = (
        id: string,
        extra: Partial<DashboardCommandPaletteItemBase> = {},
    ): DashboardCommandPaletteItemDefinition => ({ id, title: id, url: `/${id}`, ...extra });

    it('lists an entry after the pages of the nav section its group names', () => {
        const groups = buildCommandPaletteGroups([catalog], {
            extensionItems: [entry('reviews', { group: 'catalog', icon: Star, keywords: ['ratings'] })],
        });
        expect(groups.map(g => g.id)).toEqual(['catalog']);
        expect(groups[0].items.map(i => i.id)).toEqual(['products', 'extension:reviews']);
        expect(groups[0].items[1]).toMatchObject({
            title: 'reviews',
            url: '/reviews',
            icon: Star,
            sectionTitle: 'Catalog',
            keywords: ['ratings'],
        });
    });

    it('puts an entry without a group with the top-level pages, creating that group first', () => {
        const withTop = buildCommandPaletteGroups([item('insights'), catalog], {
            extensionItems: [entry('reindex')],
        });
        expect(withTop[0].id).toBe('top-level');
        expect(withTop[0].items.map(i => i.id)).toEqual(['insights', 'extension:reindex']);

        const withoutTop = buildCommandPaletteGroups([catalog], { extensionItems: [entry('reindex')] });
        expect(withoutTop.map(g => g.id)).toEqual(['top-level', 'catalog']);
        expect(withoutTop[0].title).toBeUndefined();
    });

    it('makes a group of its own, after the nav groups, for any other group', () => {
        const groups = buildCommandPaletteGroups([catalog], {
            extensionItems: [entry('a', { group: 'Tools' }), entry('b', { group: 'Tools' })],
        });
        expect(groups.map(g => g.id)).toEqual(['catalog', 'Tools']);
        expect(groups[1].title).toBe('Tools');
        expect(groups[1].items.map(i => i.id)).toEqual(['extension:a', 'extension:b']);
        expect(groups[1].items[0].sectionTitle).toBe('Tools');
    });

    it('heads the group of a nav section the administrator cannot see with its title', () => {
        const groups = buildCommandPaletteGroups([], {
            extensionItems: [entry('stock', { group: 'catalog' })],
            sectionTitles: new Map([['catalog', 'Catalog']]),
        });
        expect(groups).toEqual([
            expect.objectContaining({ id: 'catalog', title: 'Catalog', items: [expect.anything()] }),
        ]);
    });

    it('sorts entries by order, then by title', () => {
        const groups = buildCommandPaletteGroups([], {
            extensionItems: [entry('c'), entry('b', { order: 2 }), entry('a'), entry('d', { order: 1 })],
        });
        expect(groups[0].items.map(i => i.title)).toEqual(['d', 'b', 'a', 'c']);
    });

    it('keeps an action entry without a url', () => {
        const onSelect = vi.fn();
        const groups = buildCommandPaletteGroups([], {
            extensionItems: [{ id: 'clear-cache', title: 'Clear cache', onSelect }],
        });
        expect(groups[0].items[0]).toMatchObject({ onSelect, url: undefined });
    });

    it('hides entries the administrator lacks ANY of the permissions for', () => {
        const held = new Set(['ReadCatalog']);
        const hasPermissions = (permissions: string[]) => permissions.some(p => held.has(p));
        const groups = buildCommandPaletteGroups([], {
            hasPermissions,
            extensionItems: [
                entry('open'),
                entry('single', { requiresPermission: 'ReadCatalog' }),
                entry('any', { requiresPermission: ['UpdateCatalog', 'ReadCatalog'] }),
                entry('denied', { requiresPermission: 'SuperAdmin' }),
            ],
        });
        expect(groups[0].items.map(i => i.title)).toEqual(['any', 'open', 'single']);
    });

    it('returns the nav groups unchanged when no entry is permitted', () => {
        const groups = buildCommandPaletteGroups([catalog], {
            hasPermissions: () => false,
            extensionItems: [entry('denied', { requiresPermission: 'SuperAdmin' })],
        });
        expect(groups.map(g => g.id)).toEqual(['catalog']);
        expect(groups[0].items).toHaveLength(1);
    });
});

describe('filterCommandPaletteGroups', () => {
    const groups = [
        { id: 'top-level', items: [{ id: 'home', title: 'Home', url: '/' }] },
        {
            id: 'settings',
            title: 'Settings',
            items: [
                { id: 'a', title: 'Syntax', url: '/a', sectionTitle: 'Settings' },
                { id: 'b', title: 'Tax rates', url: '/b', sectionTitle: 'Settings' },
            ],
        },
        { id: 'tax', title: 'Tax', items: [{ id: 'tax', title: 'Tax', url: '/c', sectionTitle: 'Tax' }] },
    ];
    const ids = (search: string, translate = (text: string) => text) =>
        filterCommandPaletteGroups(groups, search, translate).map(g => [g.id, ...g.items.map(i => i.id)]);

    it('drops what does not match, and puts the best match first', () => {
        expect(ids('tax')).toEqual([
            ['tax', 'tax'],
            ['settings', 'b', 'a'],
        ]);
    });

    it('matches the section title, in the language of the administrator', () => {
        expect(ids('settings', () => 'Einstellungen')).toEqual([]);
        expect(ids('einst', text => (text === 'Settings' ? 'Einstellungen' : text))).toEqual([
            ['settings', 'a', 'b'],
        ]);
    });

    const titles = (search: string, ...pages: Array<string | { title: string; keywords: string[] }>) =>
        filterCommandPaletteGroups(
            [
                {
                    id: 'group',
                    items: pages.map(page => ({
                        id: 'page',
                        url: '/',
                        ...(typeof page === 'string' ? { title: page } : page),
                    })),
                },
            ],
            search,
            text => text,
        ).flatMap(group => group.items.map(({ title }) => title));

    it('does not match letters that are far apart', () => {
        const pages = ['Companies', 'Company roles', 'Impersonation sessions', 'Scheduled Tasks'];
        expect(titles('cam', ...pages, 'Campaigns')).toEqual(['Campaigns']);
    });

    it.each([
        ['prod', 'Products'],
        ['ship meth', 'Shipping Methods'],
        ['meth ship', 'Shipping Methods'],
        ['pricelist', 'Price lists'],
        ['api-key', 'API Keys'],
        ['e-mail', 'Emails'],
        ['METHODEN', 'Versandmethoden'],
        ['expedition', 'Modes d’expédition'],
        ['Zählung', 'Zahlung'],
        ['税', '付加税率'],
        ['ＡＰＩ', 'API キー'],
        ['세율', '부가세율'],
    ])('finds "%s" in "%s"', (search, title) => {
        expect(titles(search, title, 'Zones')).toEqual([title]);
    });

    it('needs a match for every word, and three letters for a match inside a word', () => {
        expect(titles('ship zone', 'Shipping Methods', 'Zones')).toEqual([]);
        expect(titles('on', 'Zones')).toEqual([]);
        expect(titles('one', 'Zones')).toEqual(['Zones']);
        expect(titles('%', 'Zones')).toEqual([]);
    });

    it('ranks the title over the keywords, and the start of a word over a part of it', () => {
        expect(
            titles(
                'store',
                'Bookstores',
                { title: 'Shops', keywords: ['store'] },
                'Settings Store',
                'Stores',
                'Store',
            ),
        ).toEqual(['Store', 'Stores', 'Settings Store', 'Shops', 'Bookstores']);
    });

    it('keeps the menu order without a search', () => {
        expect(ids('').map(([id]) => id)).toEqual(['top-level', 'settings', 'tax']);
    });
});

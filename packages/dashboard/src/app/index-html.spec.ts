import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LS_KEY_BOOT_LISTS, LS_KEY_BOOT_SHELL, LS_KEY_USER_SETTINGS } from '../lib/storage-keys.js';

const indexHtml = fs.readFileSync(path.join(import.meta.dirname, '../../index.html'), 'utf8');
const initial = new DOMParser().parseFromString(indexHtml, 'text/html');

// OSS-1487 — a dark-theme cold load paints dark from the first frame
describe('index.html', () => {
    const root = document.documentElement;

    function runThemeScript(stored: unknown, systemDark: boolean) {
        root.classList.remove('dark', 'light');
        if (stored === null) {
            localStorage.removeItem(LS_KEY_USER_SETTINGS);
        } else {
            localStorage.setItem(LS_KEY_USER_SETTINGS, JSON.stringify(stored));
        }
        vi.stubGlobal('matchMedia', (query: string) => ({
            matches: query === '(prefers-color-scheme: dark)' && systemDark,
        }));
        const script = initial.head.querySelector('script:not([src])');
        new Function(script?.textContent ?? '')();
        return root.classList.contains('dark') ? 'dark' : root.classList.contains('light') ? 'light' : '';
    }

    afterEach(() => {
        localStorage.removeItem(LS_KEY_USER_SETTINGS);
        root.classList.remove('dark', 'light');
        vi.unstubAllGlobals();
    });

    it('runs the theme script in the head, before the app', () => {
        const script = initial.head.querySelector('script:not([src])');
        expect(script?.getAttribute('type')).toBeNull();
        expect(script?.textContent).toContain(`localStorage.getItem('${LS_KEY_USER_SETTINGS}')`);
    });

    it('sets the saved theme, else the system theme', () => {
        expect(runThemeScript({ theme: 'dark' }, false)).toBe('dark');
        expect(runThemeScript({ theme: 'light' }, true)).toBe('light');
        expect(runThemeScript({ theme: 'system' }, true)).toBe('dark');
        expect(runThemeScript({ theme: 'system' }, false)).toBe('light');
        expect(runThemeScript(null, true)).toBe('dark');
        expect(runThemeScript(null, false)).toBe('light');
    });

    it('falls back to the system theme when the saved settings cannot be read', () => {
        root.classList.remove('dark', 'light');
        localStorage.setItem(LS_KEY_USER_SETTINGS, '{not json');
        vi.stubGlobal('matchMedia', () => ({ matches: true }));
        new Function(initial.head.querySelector('script:not([src])')?.textContent ?? '')();
        expect(root.classList.contains('dark')).toBe(true);
    });

    it('shows the boot screen outside the app root, so React does not replace it', () => {
        const splash = initial.getElementById('boot-splash');
        expect(splash?.parentElement).toBe(initial.body);
        expect(initial.getElementById('app')?.contains(splash)).toBe(false);
        expect(splash?.getAttribute('role')).toBe('status');
    });

    // OSS-1508 — a signed-in reload shows the app shell from the first paint
    describe('boot shell', () => {
        function bootShellFor(
            href: string,
            base: string | null,
            dir: 'ltr' | 'rtl' = 'ltr',
            filters?: unknown,
        ) {
            root.removeAttribute('data-boot-shell');
            root.removeAttribute('data-boot-filters');
            root.removeAttribute('dir');
            if (base === null) {
                localStorage.removeItem(LS_KEY_BOOT_SHELL);
            } else {
                localStorage.setItem(LS_KEY_BOOT_SHELL, JSON.stringify({ base, dir, filters }));
            }
            vi.stubGlobal('matchMedia', () => ({ matches: false }));
            window.history.replaceState(null, '', href);
            new Function(initial.head.querySelector('script:not([src])')?.textContent ?? '')();
            return root.getAttribute('data-boot-shell');
        }

        afterEach(() => {
            localStorage.removeItem(LS_KEY_BOOT_SHELL);
            root.removeAttribute('data-boot-shell');
            root.removeAttribute('data-boot-filters');
            root.removeAttribute('dir');
            window.history.replaceState(null, '', '/');
        });

        it('reads the key that the app keeps', () => {
            expect(initial.head.querySelector('script:not([src])')?.textContent).toContain(
                `localStorage.getItem('${LS_KEY_BOOT_SHELL}')`,
            );
        });

        it('picks the page skeleton from the address below the base path', () => {
            expect(bootShellFor('/dashboard', '/dashboard')).toBe('home');
            expect(bootShellFor('/dashboard/', '/dashboard')).toBe('home');
            expect(bootShellFor('/dashboard/products', '/dashboard')).toBe('list');
            expect(bootShellFor('/dashboard/products?page=2#top', '/dashboard')).toBe('list');
            expect(bootShellFor('/dashboard/products/1', '/dashboard')).toBe('detail');
            expect(bootShellFor('/dashboard/global-settings', '/dashboard')).toBe('detail');
            expect(bootShellFor('/dashboard/profile', '/dashboard')).toBe('detail');
        });

        it('works with the app at the root', () => {
            expect(bootShellFor('/', '')).toBe('home');
            expect(bootShellFor('/products/1/variants', '')).toBe('detail');
            expect(bootShellFor('/login', '')).toBeNull();
        });

        it('keeps the spinner without the hint, outside the base path and on the sign-in pages', () => {
            expect(bootShellFor('/dashboard/products', null)).toBeNull();
            expect(bootShellFor('/admin/products', '/dashboard')).toBeNull();
            expect(bootShellFor('/dashboard-old/products', '/dashboard')).toBeNull();
            expect(bootShellFor('/dashboard/login', '/dashboard')).toBeNull();
            expect(bootShellFor('/dashboard/forgot-password', '/dashboard')).toBeNull();
            expect(bootShellFor('/dashboard/reset-password', '/dashboard')).toBeNull();
        });

        it('keeps the spinner when the hint cannot be read', () => {
            localStorage.setItem(LS_KEY_BOOT_SHELL, '{not json');
            vi.stubGlobal('matchMedia', () => ({ matches: false }));
            window.history.replaceState(null, '', '/dashboard/products');
            new Function(initial.head.querySelector('script:not([src])')?.textContent ?? '')();
            expect(root.getAttribute('data-boot-shell')).toBeNull();
        });

        it('sets the text direction of the last load, so a right-to-left shell does not mirror', () => {
            bootShellFor('/dashboard/products', '/dashboard', 'rtl');
            expect(root.getAttribute('dir')).toBe('rtl');
            bootShellFor('/dashboard/products', '/dashboard', 'ltr');
            expect(root.getAttribute('dir')).toBe('ltr');
        });

        // The Insights filters of extensions sit above the widgets on a narrow screen
        it('draws a select per Insights filter on the home page, up to three', () => {
            const filtersFor = (href: string, filters: unknown) => {
                bootShellFor(href, '/dashboard', 'ltr', filters);
                return root.getAttribute('data-boot-filters');
            };
            expect(filtersFor('/dashboard', 1)).toBe('1');
            expect(filtersFor('/dashboard', 2)).toBe('2');
            expect(filtersFor('/dashboard', 7)).toBe('3');
            expect(filtersFor('/dashboard', 0)).toBeNull();
            expect(filtersFor('/dashboard', undefined)).toBeNull();
            expect(filtersFor('/dashboard', 'x')).toBeNull();
            expect(filtersFor('/dashboard/products', 2)).toBeNull();
            const home = initial.querySelector('#boot-splash .boot-home > .boot-filters');
            expect(home?.querySelectorAll('.boot-date')).toHaveLength(1);
            expect(home?.querySelectorAll('.boot-select')).toHaveLength(3);
        });

        it('knows every page outside the shell', () => {
            const script = initial.head.querySelector('script:not([src])')?.textContent ?? '';
            const signInPages = script.match(/SIGN_IN_PAGES = \[([^\]]*)\]/)?.[1] ?? '';
            const outsideShell = fs
                .readdirSync(path.join(import.meta.dirname, 'routes'))
                .filter(file => /^[a-z][\w-]*\.tsx$/.test(file))
                .map(file => file.replace(/\.tsx$/, ''));
            expect(outsideShell.length).toBeGreaterThan(0);
            for (const page of outsideShell) {
                expect(signInPages).toContain(`'${page}'`);
            }
        });

        it('hides the shell from assistive technology; the boot screen is the status', () => {
            const shell = initial.querySelector('#boot-splash .boot-shell');
            expect(shell?.getAttribute('aria-hidden')).toBe('true');
        });

        it('has no inline style attributes, so a strict style policy keeps the shell', () => {
            expect(initial.querySelectorAll('#boot-splash [style]')).toHaveLength(0);
        });
    });

    // OSS-1777 — a reload of a list draws its rows and footer where the page draws them
    describe('boot list', () => {
        const listScript = () => {
            const scripts = Array.from(initial.body.querySelectorAll('script:not([src])'));
            expect(scripts).toHaveLength(1);
            return scripts[0].textContent ?? '';
        };

        const productsHint = {
            v: 1,
            width: 1173,
            head: [{ x: 40, y: 14.3, w: 84.9, h: 10, r: 4 }],
            row: 66,
            cells: [
                { x: 40, y: 8, w: 50, h: 50, r: 2 },
                { x: 140.9, y: 25, w: 560.8, h: 16, r: 4 },
            ],
            rows: 10,
            body: 659.5,
        };

        // Runs the head script, then the script after the list, as the parser does.
        function bootList(href: string, hint: unknown, raw?: string) {
            document.body.innerHTML = initial.body.innerHTML;
            root.removeAttribute('data-boot-shell');
            root.style.removeProperty('--boot-list-rows');
            root.style.removeProperty('--boot-list-body');
            localStorage.setItem(
                LS_KEY_BOOT_SHELL,
                JSON.stringify({ base: '/dashboard', dir: 'ltr', filters: 0 }),
            );
            localStorage.setItem(LS_KEY_BOOT_LISTS, raw ?? JSON.stringify({ products: hint }));
            vi.stubGlobal('matchMedia', () => ({ matches: false }));
            window.history.replaceState(null, '', href);
            expect(() =>
                new Function(initial.head.querySelector('script:not([src])')?.textContent ?? '')(),
            ).not.toThrow();
            expect(() => new Function(listScript())()).not.toThrow();
            const list = document.querySelector('#boot-splash .boot-list')!;
            const body = list.querySelector<HTMLElement>('.boot-body')!;
            return {
                head: list.querySelectorAll('.boot-row-head > .boot-bone').length,
                rows: body.querySelectorAll('.boot-row').length,
                height: root.style.getPropertyValue('--boot-list-body'),
                rowHeight: body.querySelector<HTMLElement>('.boot-row')?.style.getPropertyValue('height'),
                cells: body.querySelector('.boot-row')?.querySelectorAll('.boot-bone').length ?? 0,
            };
        }

        afterEach(() => {
            localStorage.removeItem(LS_KEY_BOOT_SHELL);
            localStorage.removeItem(LS_KEY_BOOT_LISTS);
            root.removeAttribute('data-boot-shell');
            root.removeAttribute('dir');
            root.style.removeProperty('--boot-list-rows');
            root.style.removeProperty('--boot-list-body');
            document.body.innerHTML = '';
            window.history.replaceState(null, '', '/');
            vi.unstubAllGlobals();
        });

        it('reads the key that the app keeps', () => {
            expect(listScript()).toContain(`localStorage.getItem('${LS_KEY_BOOT_LISTS}')`);
        });

        it('draws no column names and no rows without a hint, in a body of the default height', () => {
            const list = initial.querySelector('#boot-splash .boot-list');
            expect(list?.querySelectorAll('.boot-row-head > *')).toHaveLength(0);
            expect(list?.querySelectorAll('.boot-body > *')).toHaveLength(0);
            expect(bootList('/dashboard/products', undefined)).toEqual({
                head: 0,
                rows: 0,
                height: '',
                rowHeight: undefined,
                cells: 0,
            });
        });

        it('draws the column names and the rows of the last visit of the list', () => {
            expect(bootList('/dashboard/products?page=1&perPage=10', productsHint)).toEqual({
                head: 1,
                rows: 10,
                height: '659.5px',
                rowHeight: '66px',
                cells: 2,
            });
        });

        it('draws only the hint of the list at the address', () => {
            expect(bootList('/dashboard/customers', productsHint).rows).toBe(0);
        });

        it('draws no more rows than the page size in the address', () => {
            expect(bootList('/dashboard/products?perPage=5', productsHint)).toMatchObject({
                rows: 5,
                height: '330px',
            });
        });

        it('draws the empty body of an empty list', () => {
            expect(bootList('/dashboard/products', { ...productsHint, rows: 0, body: 299 })).toMatchObject({
                head: 1,
                rows: 0,
                height: '299px',
            });
        });

        it('draws the empty body of a list that was empty before its loading shape was known', () => {
            expect(
                bootList(
                    '/dashboard/orders',
                    undefined,
                    JSON.stringify({ orders: { v: 1, rows: 0, body: 299 } }),
                ),
            ).toMatchObject({
                head: 0,
                rows: 0,
                height: '299px',
            });
        });

        it('ignores a hint it cannot read or of another shape', () => {
            expect(bootList('/dashboard/products', undefined, '{not json').rows).toBe(0);
            expect(bootList('/dashboard/products', { ...productsHint, v: 2 }).rows).toBe(0);
            expect(bootList('/dashboard/products', { rows: 10, body: 480 }).rows).toBe(0);
            expect(bootList('/dashboard/products', { ...productsHint, cells: 'x' }).rows).toBe(0);
            expect(bootList('/dashboard/products', 'products').rows).toBe(0);
        });

        it('draws nothing from a hint without a row count', () => {
            const { rows, ...hint } = productsHint;
            expect(bootList('/dashboard/products', hint)).toMatchObject({ head: 0, rows: 0, height: '' });
        });

        it('draws nothing on a page that is not a list', () => {
            expect(bootList('/dashboard/products/1', productsHint)).toMatchObject({
                head: 0,
                rows: 0,
                height: '',
            });
            expect(bootList('/dashboard/global-settings', productsHint)).toMatchObject({
                rows: 0,
                height: '',
            });
        });

        it('sets the body height in the head, before the list is parsed', () => {
            root.removeAttribute('data-boot-shell');
            localStorage.setItem(
                LS_KEY_BOOT_SHELL,
                JSON.stringify({ base: '/dashboard', dir: 'ltr', filters: 0 }),
            );
            localStorage.setItem(LS_KEY_BOOT_LISTS, JSON.stringify({ products: productsHint }));
            vi.stubGlobal('matchMedia', () => ({ matches: false }));
            window.history.replaceState(null, '', '/dashboard/products');
            new Function(initial.head.querySelector('script:not([src])')?.textContent ?? '')();
            expect(root.style.getPropertyValue('--boot-list-body')).toBe('659.5px');
            expect(root.style.getPropertyValue('--boot-list-rows')).toBe('10');
        });

        it('places the list script right after the list, before the rest of the boot screen', () => {
            const script = initial.querySelector('#boot-splash .boot-list + script');
            expect(script?.textContent).toBe(listScript());
        });
    });
});

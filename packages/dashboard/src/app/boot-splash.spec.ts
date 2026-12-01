import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LS_KEY_BOOT_LISTS, LS_KEY_BOOT_SHELL } from '../lib/storage-keys.js';
import {
    bootListPath,
    measureListRows,
    measureListSkeleton,
    rememberBootLists,
    rememberBootShell,
    removeBootSplash,
    removeBootSplashWhenResolved,
} from './boot-splash.js';

type Router = Parameters<typeof removeBootSplashWhenResolved>[0];

function fakeRouter(state: { status: string; resolvedLocation?: unknown }) {
    const listeners = new Set<() => void>();
    const router = {
        state,
        subscribe: (_event: string, listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    return {
        router: router as unknown as Router,
        listeners,
        resolve: () => [...listeners].forEach(listener => listener()),
    };
}

const splash = () => document.getElementById('boot-splash');

// OSS-1487 — the boot screen covers the cold load until the first page has rendered
describe('removeBootSplashWhenResolved', () => {
    beforeEach(() => {
        document.body.innerHTML = '<div id="app"></div><div id="boot-splash"></div>';
    });

    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('keeps the boot screen until the router has resolved the first page', () => {
        const { router, resolve } = fakeRouter({ status: 'pending' });

        removeBootSplashWhenResolved(router);
        expect(splash()).not.toBeNull();

        resolve();
        expect(splash()).toBeNull();
    });

    it('removes the boot screen at once when the router has already resolved', () => {
        const { router, listeners } = fakeRouter({ status: 'idle', resolvedLocation: { pathname: '/' } });

        removeBootSplashWhenResolved(router);

        expect(splash()).toBeNull();
        expect(listeners.size).toBe(0);
    });

    it('stops listening after the first page', () => {
        const { router, listeners, resolve } = fakeRouter({ status: 'pending' });

        removeBootSplashWhenResolved(router);
        resolve();

        expect(listeners.size).toBe(0);
    });

    it('stops listening on cleanup, so a remount subscribes once', () => {
        const { router, listeners } = fakeRouter({ status: 'pending' });

        removeBootSplashWhenResolved(router)();
        removeBootSplashWhenResolved(router);

        expect(listeners.size).toBe(1);
        expect(splash()).not.toBeNull();
    });
});

// OSS-1508 — the boot screen shows the app shell only for a signed-in load
describe('rememberBootShell', () => {
    const hint = () => JSON.parse(localStorage.getItem(LS_KEY_BOOT_SHELL) ?? 'null');

    afterEach(() => {
        localStorage.removeItem(LS_KEY_BOOT_SHELL);
        vi.restoreAllMocks();
    });

    it('keeps the base path, without its trailing slash, the direction and the filter count while signed in', () => {
        rememberBootShell('authenticated', '/dashboard/', 'ltr', 0);
        expect(hint()).toEqual({ base: '/dashboard', dir: 'ltr', filters: 0 });
        rememberBootShell('authenticated', '/', 'rtl', 2);
        expect(hint()).toEqual({ base: '', dir: 'rtl', filters: 2 });
    });

    it('removes it on sign-out and keeps it while the session is checked', () => {
        rememberBootShell('authenticated', '/dashboard', 'ltr', 1);
        rememberBootShell('initial', '/dashboard', 'ltr', 1);
        rememberBootShell('verifying', '/dashboard', 'ltr', 1);
        expect(hint()).toEqual({ base: '/dashboard', dir: 'ltr', filters: 1 });
        rememberBootShell('unauthenticated', '/dashboard', 'ltr', 1);
        expect(hint()).toBeNull();
    });

    it('does not throw when the storage refuses the write', () => {
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('full', 'QuotaExceededError');
        });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        expect(() => rememberBootShell('authenticated', '/dashboard', 'ltr', 0)).not.toThrow();
    });
});

describe('removeBootSplash', () => {
    it('removes the boot screen and its shell attributes', () => {
        document.body.innerHTML = '<div id="boot-splash"></div>';
        document.documentElement.setAttribute('data-boot-shell', 'home');
        document.documentElement.setAttribute('data-boot-filters', '1');
        document.documentElement.style.setProperty('--boot-list-rows', '10');
        document.documentElement.style.setProperty('--boot-list-body', '660px');
        removeBootSplash();
        expect(document.documentElement.style.getPropertyValue('--boot-list-rows')).toBe('');
        expect(document.documentElement.style.getPropertyValue('--boot-list-body')).toBe('');
        expect(document.getElementById('boot-splash')).toBeNull();
        expect(document.documentElement.hasAttribute('data-boot-shell')).toBe(false);
        expect(document.documentElement.hasAttribute('data-boot-filters')).toBe(false);
    });
});

// OSS-1777 — the boot screen of a list draws the rows and the footer where the page draws them
describe('the boot list hint', () => {
    const lists = () => JSON.parse(localStorage.getItem(LS_KEY_BOOT_LISTS) ?? 'null');

    // Elements and text take their box from `data-rect="left,top,width,height"`.
    function rectOf(node: Node | null): DOMRect {
        const element = node instanceof Element ? node : node?.parentElement;
        const [left, top, width, height] = (element?.getAttribute('data-rect') ?? '0,0,0,0')
            .split(',')
            .map(Number);
        return { left, top, width, height, right: left + width, bottom: top + height } as DOMRect;
    }

    const skeletonCard = `
        <div data-slot="app-shell-main">
            <div data-slot="data-table" data-rect="100,0,1000,700">
                <table>
                    <thead><tr data-rect="100,70,1000,40">
                        <th></th>
                        <th><span data-rect="140,82,60,16">Featured asset</span></th>
                        <th><button data-rect="240,82,40,16">Name<svg></svg></button></th>
                    </tr></thead>
                    <tbody>
                        <tr data-rect="100,110,1000,66">
                            <td></td>
                            <td><span data-slot="skeleton" data-rect="140,118,50,50" style="border-top-left-radius: 2px"></span></td>
                            <td><span data-skeleton="line"><span data-slot="skeleton" data-rect="240,135,500,16" style="border-top-left-radius: 4px"></span></span></td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </div>`;

    function loadedCard(rows: string) {
        return `<div data-slot="app-shell-main"><div data-slot="data-table"><table><tbody data-rect="100,110,1000,659.5">${rows}</tbody></table></div></div>`;
    }

    function fakeListRouter(basepath = '/dashboard') {
        const listeners = new Map<string, Set<(event: any) => void>>();
        const router = {
            basepath,
            subscribe: (event: string, listener: (event: any) => void) => {
                if (!listeners.has(event)) listeners.set(event, new Set());
                listeners.get(event)!.add(listener);
                return () => listeners.get(event)!.delete(listener);
            },
        };
        const emit = (event: string, payload: unknown = {}) =>
            listeners.get(event)?.forEach(listener => listener(payload));
        return { router: router as unknown as Parameters<typeof rememberBootLists>[0], listeners, emit };
    }

    // Every test stops the listeners it started, so a later test sees only its own.
    const cleanups: Array<() => void> = [];
    function remember(router: Parameters<typeof rememberBootLists>[0]) {
        const cleanup = rememberBootLists(router);
        cleanups.push(cleanup);
        return cleanup;
    }

    beforeEach(() => {
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            return rectOf(this);
        });
        Range.prototype.getBoundingClientRect = function (this: Range) {
            return rectOf(this.startContainer.childNodes[this.startOffset] ?? this.startContainer);
        };
        window.history.replaceState(null, '', '/dashboard/products');
    });

    afterEach(() => {
        cleanups.splice(0).forEach(cleanup => cleanup());
        localStorage.removeItem(LS_KEY_BOOT_LISTS);
        document.body.innerHTML = '';
        window.history.replaceState(null, '', '/');
        vi.restoreAllMocks();
    });

    it('takes the path one segment below the base path, as index.html does', () => {
        expect(bootListPath('/dashboard/products', '/dashboard')).toBe('products');
        expect(bootListPath('/dashboard/products/', '/dashboard/')).toBe('products');
        expect(bootListPath('/products', '')).toBe('products');
        expect(bootListPath('/dashboard', '/dashboard')).toBeNull();
        expect(bootListPath('/dashboard/products/1', '/dashboard')).toBeNull();
        expect(bootListPath('/dashboard-old/products', '/dashboard')).toBeNull();
    });

    it('measures the column names and the loading row from the padding box of the card', () => {
        document.body.innerHTML = skeletonCard;
        const card = document.querySelector<HTMLElement>('[data-slot=data-table]')!;
        expect(measureListSkeleton(card)).toEqual({
            width: 1000,
            head: [
                { x: 40, y: 15, w: 60, h: 10, r: 4 },
                { x: 140, y: 15, w: 40, h: 10, r: 4 },
            ],
            row: 66,
            cells: [
                { x: 40, y: 8, w: 50, h: 50, r: 2 },
                { x: 140, y: 25, w: 500, h: 16, r: 4 },
            ],
        });
    });

    it('measures no loading shape once the rows have loaded', () => {
        document.body.innerHTML = loadedCard('<tr><td>A</td></tr>');
        expect(
            measureListSkeleton(document.querySelector<HTMLElement>('[data-slot=data-table]')!),
        ).toBeNull();
    });

    it('counts the loaded rows, and none for an empty list', () => {
        document.body.innerHTML = loadedCard('<tr><td>A</td></tr><tr><td>B</td></tr>');
        const card = () => document.querySelector<HTMLElement>('[data-slot=data-table]')!;
        expect(measureListRows(card())).toEqual({ rows: 2, body: 659.5 });
        document.body.innerHTML = loadedCard('<tr><td colspan="3">No results</td></tr>');
        expect(measureListRows(card())).toEqual({ rows: 0, body: 659.5 });
        document.body.innerHTML = skeletonCard;
        expect(measureListRows(card())).toBeNull();
    });

    it('stores the loading shape when the page resolves and the rows when the user leaves', () => {
        const { router, emit } = fakeListRouter();
        remember(router);
        document.body.innerHTML = skeletonCard;
        emit('onResolved');
        expect(lists().products).toMatchObject({ v: 1, width: 1000, row: 66 });

        document.body.innerHTML = loadedCard('<tr><td>A</td></tr>');
        emit('onBeforeNavigate', { fromLocation: { pathname: '/dashboard/products' }, pathChanged: true });
        expect(lists().products).toMatchObject({ v: 1, row: 66, rows: 1, body: 659.5 });
    });

    it('watches the frames after the page resolves until the loading rows show', () => {
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
        vi.stubGlobal('cancelAnimationFrame', () => undefined);
        const { router, emit } = fakeListRouter();
        remember(router);
        emit('onResolved');
        expect(lists()).toBeNull();

        // The table mounts two frames later.
        frames.shift()!(0);
        document.body.innerHTML = skeletonCard;
        frames.splice(0).forEach(callback => callback(0));
        expect(lists().products).toMatchObject({ v: 1, row: 66 });
        expect(frames).toHaveLength(0);
        vi.unstubAllGlobals();
    });

    it('stops watching once the rows have loaded', () => {
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
        vi.stubGlobal('cancelAnimationFrame', () => undefined);
        const { router, emit } = fakeListRouter();
        remember(router);
        document.body.innerHTML = loadedCard('<tr><td>A</td></tr>');
        frames.splice(0);
        emit('onResolved');
        expect(frames).toHaveLength(0);
        expect(lists()).toBeNull();
        vi.unstubAllGlobals();
    });

    it('stores the rows when the page is left by a reload or a closed tab', () => {
        const { router } = fakeListRouter();
        const cleanup = remember(router);
        document.body.innerHTML = loadedCard('<tr><td>A</td></tr><tr><td>B</td></tr>');
        window.dispatchEvent(new Event('pagehide'));
        expect(lists().products).toEqual({ v: 1, rows: 2, body: 659.5 });

        cleanup();
        localStorage.removeItem(LS_KEY_BOOT_LISTS);
        window.dispatchEvent(new Event('pagehide'));
        expect(lists()).toBeNull();
    });

    it('stores nothing outside a list page', () => {
        const { router, emit } = fakeListRouter();
        remember(router);
        window.history.replaceState(null, '', '/dashboard/products/1');
        document.body.innerHTML = skeletonCard;
        emit('onResolved');
        emit('onBeforeNavigate', { fromLocation: { pathname: '/dashboard/products/1' }, pathChanged: true });
        expect(lists()).toBeNull();
    });

    it('replaces a hint it cannot read and keeps the most recent lists', () => {
        const { router } = fakeListRouter('');
        remember(router);
        localStorage.setItem(LS_KEY_BOOT_LISTS, '{not json');
        document.body.innerHTML = loadedCard('<tr><td>A</td></tr>');
        window.history.replaceState(null, '', '/products');
        window.dispatchEvent(new Event('pagehide'));
        expect(Object.keys(lists())).toEqual(['products']);

        const many = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`list-${i}`, { v: 1 }]));
        localStorage.setItem(LS_KEY_BOOT_LISTS, JSON.stringify(many));
        window.dispatchEvent(new Event('pagehide'));
        const paths = Object.keys(lists());
        expect(paths).toHaveLength(40);
        expect(paths.at(-1)).toBe('products');
        expect(paths).not.toContain('list-0');
    });

    it('does not throw when the storage refuses the write', () => {
        const { router } = fakeListRouter();
        remember(router);
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('full', 'QuotaExceededError');
        });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        document.body.innerHTML = loadedCard('<tr><td>A</td></tr>');
        expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow();
    });
});

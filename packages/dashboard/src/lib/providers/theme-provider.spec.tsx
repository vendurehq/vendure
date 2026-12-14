import { StrictMode, act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useResolvedTheme } from '../hooks/use-theme.js';

import { type Theme, ThemeProvider } from './theme-provider.js';

const userSettings = vi.hoisted(() => ({ theme: 'system', setTheme: vi.fn() }));

vi.mock('../hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { theme: userSettings.theme }, setTheme: userSettings.setTheme }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/** A system color preference that can change while the page is open. */
function stubSystemPreference(initiallyDark: boolean) {
    let dark = initiallyDark;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
        media: query,
        get matches() {
            return query === '(prefers-color-scheme: dark)' && dark;
        },
        addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }));
    return {
        listeners,
        change(nextDark: boolean) {
            dark = nextDark;
            act(() => [...listeners].forEach(listener => listener()));
        },
    };
}

// OSS-1925: the Dashboard kept the old colors until a reload when the system preference changed
describe('ThemeProvider', () => {
    let container: HTMLDivElement;
    let root: Root;
    let mounts: number;

    function ResolvedTheme() {
        const resolvedTheme = useResolvedTheme();
        useEffect(() => {
            mounts++;
        }, []);
        return <span>{resolvedTheme}</span>;
    }

    function render(theme: Theme, { defaultTheme, strict }: { defaultTheme?: Theme; strict?: boolean } = {}) {
        userSettings.theme = theme;
        const app = (
            <ThemeProvider defaultTheme={defaultTheme}>
                <ResolvedTheme />
                <ResolvedTheme />
            </ThemeProvider>
        );
        act(() => root.render(strict ? <StrictMode>{app}</StrictMode> : app));
    }

    /** The page and every `useResolvedTheme()` consumer show the same theme. */
    function expectTheme(theme: 'light' | 'dark') {
        expect(document.documentElement.className).toBe(theme);
        expect(container.textContent).toBe(theme + theme);
    }

    beforeEach(() => {
        mounts = 0;
        userSettings.setTheme.mockReset();
        // The boot script in index.html sets a class before the app runs
        document.documentElement.className = 'light';
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        document.documentElement.className = '';
        vi.unstubAllGlobals();
    });

    it('follows the system preference in both directions without remounting or saving a setting', () => {
        const system = stubSystemPreference(false);
        render('system');
        expectTheme('light');

        system.change(true);
        expectTheme('dark');

        system.change(false);
        expectTheme('light');
        expect(mounts).toBe(2);
        expect(userSettings.setTheme).not.toHaveBeenCalled();
    });

    it('starts with the current system preference', () => {
        stubSystemPreference(true);
        render('system');
        expectTheme('dark');
    });

    it.each(['light', 'dark'] as const)('keeps an explicit %s theme when the system changes', theme => {
        const system = stubSystemPreference(theme === 'light');
        render(theme);
        expectTheme(theme);

        system.change(theme !== 'light');
        expectTheme(theme);
        system.change(theme === 'light');
        expectTheme(theme);
        expect(system.listeners.size).toBe(0);
    });

    it('stops following after a switch to an explicit theme, and follows again after a switch back', () => {
        const system = stubSystemPreference(false);
        render('system');
        const staleListeners = [...system.listeners];

        render('light');
        system.change(true);
        // A change event that was already on its way when the user chose Light
        act(() => staleListeners.forEach(listener => listener()));
        expectTheme('light');

        render('system');
        expectTheme('dark');
        system.change(false);
        expectTheme('light');
    });

    it('uses one listener for the page and all consumers, and removes it on unmount', () => {
        const system = stubSystemPreference(false);
        render('system', { strict: true });
        expect(system.listeners.size).toBe(1);

        act(() => root.unmount());
        expect(system.listeners.size).toBe(0);

        system.change(true);
        root = createRoot(container);
        render('system', { strict: true });
        expectTheme('dark');
        expect(system.listeners.size).toBe(1);
    });

    it('uses a fixed defaultTheme in place of System for the page and the consumers', () => {
        const system = stubSystemPreference(true);
        render('system', { defaultTheme: 'light' });
        expectTheme('light');
        system.change(false);
        system.change(true);
        expectTheme('light');

        render('dark', { defaultTheme: 'light' });
        expectTheme('dark');
    });

    it('falls back to light where matchMedia is not available', () => {
        vi.stubGlobal('matchMedia', undefined);
        render('system');
        expectTheme('light');
    });

    it.each([
        ['System', 'system', undefined, 'light'],
        ['an explicit Dark', 'dark', undefined, 'dark'],
        ['a fixed defaultTheme', 'system', 'dark', 'dark'],
    ] as const)('renders on the server without browser APIs: %s', (_name, theme, defaultTheme, expected) => {
        vi.stubGlobal('matchMedia', undefined);
        userSettings.theme = theme;
        const html = renderToString(
            <ThemeProvider defaultTheme={defaultTheme}>
                <ResolvedTheme />
            </ThemeProvider>,
        );
        expect(html).toBe(`<span>${expected}</span>`);
    });
});

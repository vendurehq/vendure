import { createContext, useEffect, useSyncExternalStore } from 'react';

import { useUserSettings } from '../hooks/use-user-settings.js';

export type Theme = 'dark' | 'light' | 'system';
export type ResolvedTheme = Exclude<Theme, 'system'>;

type ThemeProviderProps = {
    children: React.ReactNode;
    defaultTheme?: Theme;
    storageKey?: string;
};

type ThemeProviderState = {
    theme: Theme;
    setTheme: (theme: Theme) => void;
    /** The theme on the page. Undefined outside a `ThemeProvider`. */
    resolvedTheme?: ResolvedTheme;
};

const initialState: ThemeProviderState = {
    theme: 'system',
    setTheme: () => null,
};

export const ThemeProviderContext = createContext<ThemeProviderState>(initialState);

const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)';

/** The current system preference, or light where `matchMedia` is missing, such as in jsdom. */
export function getSystemTheme(): ResolvedTheme {
    return globalThis.matchMedia?.(SYSTEM_DARK_QUERY).matches ? 'dark' : 'light';
}

function subscribeToSystemTheme(onChange: () => void) {
    const query = globalThis.matchMedia?.(SYSTEM_DARK_QUERY);
    query?.addEventListener('change', onChange);
    return () => query?.removeEventListener('change', onChange);
}

const subscribeToNothing = () => () => undefined;

export function ThemeProvider({ children, defaultTheme = 'system', ...props }: Readonly<ThemeProviderProps>) {
    const { settings, setTheme } = useUserSettings();
    const activeTheme = settings.theme === 'system' ? defaultTheme : settings.theme;
    const resolvedTheme = useSyncExternalStore(
        activeTheme === 'system' ? subscribeToSystemTheme : subscribeToNothing,
        () => (activeTheme === 'system' ? getSystemTheme() : activeTheme),
    );

    useEffect(() => {
        const root = window.document.documentElement;
        root.classList.remove('light', 'dark');
        root.classList.add(resolvedTheme);
    }, [resolvedTheme]);

    return (
        <ThemeProviderContext.Provider
            {...props}
            value={{
                theme: settings.theme,
                setTheme: setTheme,
                resolvedTheme,
            }}
        >
            {children}
        </ThemeProviderContext.Provider>
    );
}

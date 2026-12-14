import { getSystemTheme, type ResolvedTheme, ThemeProviderContext } from '@/vdb/providers/theme-provider.js';
import { useContext } from 'react';

export const useTheme = () => {
    const context = useContext(ThemeProviderContext);

    if (context === undefined) throw new Error('useTheme must be used within a ThemeProvider');

    return context;
};

/**
 * Returns the theme on the page ('dark' | 'light'). While the user's theme is 'system', it
 * changes with the OS preference.
 */
export function useResolvedTheme(): ResolvedTheme {
    return useTheme().resolvedTheme ?? getSystemTheme();
}

import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useResolvedTheme } from './use-theme.js';

function ResolvedTheme() {
    return <>{useResolvedTheme()}</>;
}

// Inside a ThemeProvider: see theme-provider.spec.tsx
describe('useResolvedTheme outside a ThemeProvider', () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each([
        ['dark', true],
        ['light', false],
    ])('returns the system preference (%s)', (theme, matches) => {
        vi.stubGlobal('matchMedia', () => ({ matches }));
        expect(renderToString(<ResolvedTheme />)).toBe(theme);
    });

    it('falls back to light where matchMedia is not available', () => {
        vi.stubGlobal('matchMedia', undefined);
        expect(renderToString(<ResolvedTheme />)).toBe('light');
    });
});

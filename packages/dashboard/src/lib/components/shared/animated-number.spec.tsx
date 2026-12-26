import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { AnimatedNumber } from './animated-number.js';

vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { displayLanguage: 'de', displayLocale: 'DE' } }),
}));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({ useServerConfig: () => undefined }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({}) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// OSS-2110 — the number follows the Dashboard language, not the language of the browser
it('formats the number in the Dashboard language, without decimals', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => root.render(<AnimatedNumber value={1234567.4} />));
    expect(container.textContent).toBe('1.234.567');

    act(() => root.unmount());
});

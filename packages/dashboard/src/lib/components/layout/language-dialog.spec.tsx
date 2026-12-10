import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { LanguageDialog } from './language-dialog.js';

const state = vi.hoisted(() => ({
    settings: { displayLanguage: 'en', displayLocale: undefined as string | undefined },
}));

vi.mock('virtual:vendure-ui-config', () => ({
    uiConfig: { i18n: { availableLanguages: ['en', 'de'], availableLocales: ['US', 'DE'] } },
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({
        settings: state.settings,
        setDisplayLanguage: vi.fn(),
        setDisplayLocale: vi.fn(),
    }),
}));
vi.mock('@/vdb/hooks/use-display-locale.js', () => ({
    useDisplayLocale: () => ({ humanReadableLanguageAndLocale: '' }),
}));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({
    useLocalFormat: () => ({
        formatCurrency: () => '',
        formatRegionName: (c: string) => c,
        formatCurrencyName: (c: string) => c,
        formatDate: () => '',
    }),
}));
vi.mock('@/vdb/hooks/use-sorted-languages.js', () => ({
    useSortedLanguages: (codes: string[]) => codes.map(code => ({ code, label: code })),
}));
vi.mock('@/vdb/hooks/use-ui-language-loader.js', () => ({
    useUiLanguageLoader: () => ({ loadAndActivateLocale: vi.fn() }),
}));
vi.mock('../ui/dialog.js', () => {
    const Part = ({ children }: any) => <div>{children}</div>;
    return {
        DialogClose: Part,
        DialogContent: Part,
        DialogDescription: Part,
        DialogFooter: Part,
        DialogHeader: Part,
        DialogTitle: Part,
    };
});

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const tree = () => (
    <I18nProvider i18n={i18n}>
        <LanguageDialog />
    </I18nProvider>
);

// OSS-1768 — Base UI logs an error when the default value of an uncontrolled Select changes
describe('LanguageDialog selects', () => {
    it('logs no console error when the language and the locale change', async () => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        const error = vi.spyOn(console, 'error');
        const root = createRoot(document.body.appendChild(document.createElement('div')));
        await act(async () => root.render(tree()));
        state.settings = { displayLanguage: 'de', displayLocale: 'DE' };
        await act(async () => root.render(tree()));
        expect(error.mock.calls.map(c => String(c[0]))).toEqual([]);
        await act(async () => root.unmount());
    });

    it('logs no console error when the currency changes', async () => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        // The test DOM has no CSS.escape, which the open Select uses
        vi.stubGlobal('CSS', { escape: (value: string) => value });
        const error = vi.spyOn(console, 'error');
        const root = createRoot(document.body.appendChild(document.createElement('div')));
        await act(async () => root.render(tree()));
        const trigger = Array.from(document.querySelectorAll<HTMLElement>('[role="combobox"]')).at(-1)!;
        await act(async () => trigger.click());
        const euro = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
            option => option.textContent === 'EUR',
        )!;
        // A Select takes an option only after the pointer moved onto it and went down there
        await act(async () => {
            for (const type of [
                'pointerover',
                'mousemove',
                'pointerdown',
                'mousedown',
                'pointerup',
                'mouseup',
            ]) {
                euro.dispatchEvent(new MouseEvent(type, { bubbles: true }));
            }
            euro.click();
        });

        expect(trigger.textContent).toContain('EUR');
        expect(error.mock.calls.map(c => String(c[0]))).toEqual([]);
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
    });
});

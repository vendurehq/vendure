import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ShownStoresNote } from './show-all-stores.js';

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

const render = (shownStores: number, totalStores: number) =>
    renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
            <ShownStoresNote shownStores={shownStores} totalStores={totalStores} />
        </I18nProvider>,
    );

describe('ShownStoresNote', () => {
    it('says how many Stores are left out, and nothing when none is', () => {
        expect(render(100, 120)).toContain('Showing 100 of 120 Stores.');
        expect(render(100, 100)).toBe('');
        expect(render(0, 0)).toBe('');
    });
});

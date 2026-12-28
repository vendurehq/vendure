import { type Messages, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';

import { useDynamicTranslations } from './use-dynamic-translations.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The real catalogs: `de` translates "Sales Channel" but not "Store", whose msgstr is empty
const catalogs = import.meta.glob<{ messages: Messages }>('../../i18n/locales/{en,de}.po');

async function fieldNamesIn(locale: 'en' | 'de', fieldIds: string[]) {
    const { messages } = await catalogs[`../../i18n/locales/${locale}.po`]();
    const i18n = setupI18n();
    i18n.loadAndActivate({ locale, messages });
    let names: string[] = [];
    function Probe() {
        const { getTranslatedFieldName } = useDynamicTranslations();
        names = fieldIds.map(getTranslatedFieldName);
        return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <Probe />
            </I18nProvider>,
        ),
    );
    act(() => root.unmount());
    return names;
}

// OSS-2005 — the column settings name the order list's Store and Sales Channel columns
describe('getTranslatedFieldName()', () => {
    it('names a field by its catalog entry', async () => {
        expect(await fieldNamesIn('en', ['storeId', 'salesChannelId'])).toEqual(['Store', 'Sales Channel']);
        expect(await fieldNamesIn('de', ['salesChannelId'])).toEqual(['Vertriebskanal']);
    });

    it('names a field by the English text when the locale has no translation', async () => {
        expect(await fieldNamesIn('de', ['storeId'])).toEqual(['Store']);
    });

    it('names a field without a catalog entry by its id in words', async () => {
        expect(await fieldNamesIn('de', ['market'])).toEqual(['Market']);
    });
});

import { createCompiledCatalog, getCatalogs } from '@lingui/cli/api';
import { type Messages, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';

import { useDynamicTranslations } from './use-dynamic-translations.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Load the shipped catalogs through Vite for the translated field names.
const catalogs = import.meta.glob<{ messages: Messages }>('../../i18n/locales/{en,de}.po');

async function fieldNamesIn(locale: 'en' | 'de', fieldIds: string[], fixture?: Messages) {
    const messages = fixture ?? (await catalogs[`../../i18n/locales/${locale}.po`]()).messages;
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
        expect(await fieldNamesIn('de', ['storeId', 'salesChannelId'])).toEqual(['Shop', 'Vertriebskanal']);
    });

    it('names a field by the English text when the locale has no translation', async () => {
        // Vite only compiles catalogs at the configured path. Use the same compiler with a test catalog.
        const root = join(__dirname, '../../..');
        // Lingui's config loader uses the CommonJS __filename.
        const { getConfig } = createRequire(import.meta.url)('@lingui/conf') as typeof import('@lingui/conf');
        const config = getConfig({ configPath: join(root, 'lingui.config.js') });
        const [catalog] = await getCatalogs({
            ...config,
            catalogs: [
                {
                    ...config.catalogs![0],
                    path: join(root, 'vite/tests/fixtures-field-names/{locale}'),
                },
            ],
        });
        const { messages, missing } = await catalog.getTranslations('de', {
            sourceLocale: config.sourceLocale!,
            fallbackLocales: config.fallbackLocales!,
        });
        expect(missing.map(message => message.id)).toEqual(['fieldName.storeId']);
        const { source, errors } = createCompiledCatalog('de', messages, { namespace: 'json' });
        expect(errors).toEqual([]);
        expect(await fieldNamesIn('de', ['storeId'], JSON.parse(source).messages)).toEqual(['Store']);
    });

    it('names a field without a catalog entry by its id in words', async () => {
        expect(await fieldNamesIn('de', ['market'])).toEqual(['Market']);
    });
});

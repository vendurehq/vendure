import { getCatalogForFile, getCatalogs } from '@lingui/cli/api';
import { getConfig } from '@lingui/conf';
import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * @description
 * Adds an `untranslated` export to the dashboard's compiled `.po` catalogs: the ids of the messages
 * that have no translation in that locale. `@lingui/vite-plugin` fills those messages with the source
 * text, so the compiled messages alone do not show which ones are translated. `loadI18nMessages`
 * needs to know that to decide between the dashboard's and a plugin's translation.
 *
 * It must come after the `lingui()` plugin, which turns the `.po` file into JavaScript.
 */
export function untranslatedMessagesPlugin(options: { packageRoot: string }): Plugin {
    const catalogFile = /\.po(?:\?.*)?$/;
    return {
        name: 'vendure:untranslated-messages',
        transform: {
            filter: { id: catalogFile },
            async handler(code, id) {
                const config = getConfig({ configPath: path.join(options.packageRoot, 'lingui.config.js') });
                const file = path.relative(options.packageRoot, id.split('?')[0]);
                const fileCatalog = getCatalogForFile(file, await getCatalogs(config));
                if (!fileCatalog) {
                    return;
                }
                const { missing } = await fileCatalog.catalog.getTranslations(fileCatalog.locale, {
                    fallbackLocales: config.fallbackLocales ?? {},
                    sourceLocale: config.sourceLocale ?? 'en',
                });
                const ids = missing.map(message => message.id);
                return {
                    code: `${code}\nexport const untranslated = ${JSON.stringify(ids)};`,
                    map: null,
                    moduleType: 'js',
                };
            },
        },
    };
}

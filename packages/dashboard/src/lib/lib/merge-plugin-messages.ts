import type { Messages } from '@lingui/core';

/**
 * A compiled catalog. A message without a translation holds its source text, so the ids of those
 * messages are listed separately.
 */
export interface CatalogMessages {
    messages: Messages;
    untranslated: readonly string[];
}

/**
 * Adds the messages of the plugins to the messages of the dashboard for one locale.
 *
 * Lingui makes a message id from the source text and its context. A plugin and the dashboard
 * therefore share an id when both use the same text. The translation of the dashboard wins, so that
 * a plugin does not change a text of the dashboard. A plugin's translation is used only when the
 * dashboard has no translation for the id.
 */
export function mergePluginMessages(dashboard: CatalogMessages, plugins: CatalogMessages): Messages {
    const merged = { ...plugins.messages, ...dashboard.messages };
    const untranslatedInPlugins = new Set(plugins.untranslated);
    for (const id of dashboard.untranslated) {
        if (id in plugins.messages && !untranslatedInPlugins.has(id)) {
            merged[id] = plugins.messages[id];
        }
    }
    return merged;
}

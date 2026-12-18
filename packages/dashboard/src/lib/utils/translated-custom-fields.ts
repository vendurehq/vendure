import type { CustomFieldConfig } from '../providers/server-config.js';

/** True if any of the custom fields has a value per content language. */
export function hasTranslatedCustomField(customFields: ReadonlyArray<Pick<CustomFieldConfig, 'type'>>) {
    return customFields.some(field => field.type === 'localeString' || field.type === 'localeText');
}

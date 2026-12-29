/** The custom fields with one value per Store (`STORE`) or without (`GLOBAL`), or all of them. */
export function filterCustomFieldsByScope<T extends { scope?: string | null }>(
    customFields: T[],
    scope: 'GLOBAL' | 'STORE' | undefined,
): T[] {
    return scope
        ? customFields.filter(field => (field.scope === 'STORE') === (scope === 'STORE'))
        : customFields;
}

import { StructCustomFieldConfig } from '../../config/custom-field/custom-field-types';

/**
 * @description
 * Shapes one stored struct value, which is one object, of a struct custom field.
 *
 * The result has exactly the fields declared in `fieldDef.fields`, and drops any other stored key.
 * A missing scalar field is `null`. A list field is always an array: a stored array is kept, a stored
 * truthy single value is wrapped in an array, and anything else gives an empty array.
 *
 * The caller decides what to return for an unset struct. For a `list` struct custom field, the caller
 * calls it once for each stored struct.
 *
 * @docsCategory custom-fields
 * @since 3.9.0
 */
export function normalizeStructCustomFieldValue(
    fieldDef: StructCustomFieldConfig,
    storedValue: unknown,
): Record<string, unknown> {
    const storedFields = storedValue as Record<string, unknown> | null | undefined;
    const result: Record<string, unknown> = {};
    for (const structField of fieldDef.fields) {
        const value = storedFields?.[structField.name];
        if (structField.list === true) {
            const valueArray = Array.isArray(value) ? value : value ? [value] : [];
            result[structField.name] = valueArray;
        } else {
            result[structField.name] = value ?? null;
        }
    }
    return result;
}

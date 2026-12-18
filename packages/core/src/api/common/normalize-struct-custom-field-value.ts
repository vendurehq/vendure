import { StructCustomFieldConfig, StructFieldConfig } from '../../config/custom-field/custom-field-types';

/**
 * @description
 * Returns the stored value of a struct custom field with exactly the fields declared in `fieldDef.fields`.
 *
 * For a `list` struct custom field the result is an array with one object per stored struct. A stored
 * array is kept, a stored truthy single struct is wrapped in an array, and anything else gives an empty
 * array. For any other struct custom field the result is one object, and a `null` or `undefined` stored
 * value gives an object with every field empty.
 *
 * Each object drops any stored key that is not declared. A missing scalar field is `null`. A list field
 * is always an array: a stored array is kept, a stored truthy single value is wrapped in an array, and
 * anything else gives an empty array.
 *
 * @docsCategory custom-fields
 * @since 3.9.0
 */
export function normalizeStructCustomFieldValue(
    fieldDef: StructCustomFieldConfig,
    storedValue: unknown,
): Record<string, unknown> | Array<Record<string, unknown>> {
    if (fieldDef.list === true) {
        return toArray(storedValue).map(storedStruct => normalizeStruct(fieldDef.fields, storedStruct));
    }
    return normalizeStruct(fieldDef.fields, storedValue);
}

function normalizeStruct(fields: StructFieldConfig[], storedStruct: unknown): Record<string, unknown> {
    const storedFields = storedStruct as Record<string, unknown> | null | undefined;
    const result: Record<string, unknown> = {};
    for (const structField of fields) {
        const value = storedFields?.[structField.name];
        if (structField.list === true) {
            result[structField.name] = toArray(value);
        } else {
            result[structField.name] = value ?? null;
        }
    }
    return result;
}

function toArray(value: unknown): unknown[] {
    return Array.isArray(value) ? value : value ? [value] : [];
}

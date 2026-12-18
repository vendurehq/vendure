import {
    FieldInfo,
    getEnumValues,
    isEnumType,
    isScalarType,
} from '@/vdb/framework/document-introspection/get-document-structure.js';
import {
    ConfigurableFieldDef,
    CustomFieldConfig,
    DateTimeCustomFieldConfig,
    FloatCustomFieldConfig,
    IntCustomFieldConfig,
    StringCustomFieldConfig,
    StructCustomFieldConfig,
    StructField,
} from '@/vdb/framework/form-engine/form-engine-types.js';
import { isStringFieldWithOptions, isStructCustomFieldConfig } from '@/vdb/framework/form-engine/utils.js';
import { z, ZodRawShape, ZodType, ZodTypeAny } from '@/vdb/lib/zod.js';

/**
 * Centralized validation messages for form schema generation.
 * Provides consistent messaging across all form validations and enables future i18n support.
 */
const VALIDATION_MESSAGES = {
    pattern: (pattern: string) => `Value must match pattern: ${pattern}`,
    min: (min: number) => `Value must be at least ${min}`,
    max: (max: number) => `Value must be at most ${max}`,
    dateAfter: (date: string) => `Date must be after ${date}`,
    dateBefore: (date: string) => `Date must be before ${date}`,
    nonBlank: 'This field cannot be blank',
} as const;

function mapGraphQLCustomFieldToConfig(field: StructField) {
    const { __typename, ...rest } = field;
    const baseConfig: CustomFieldConfig = {
        ...rest,
        list: field.list ?? false,
        readonly: false,
        requiresPermission: [],
        nullable: true, // Default to true since GraphQL fields are nullable by default
        secret: false, // struct sub-fields cannot be secret
        scope: 'global', // nor Store-scoped
    };

    switch (field.__typename) {
        case 'StringStructFieldConfig':
            return {
                ...baseConfig,
                __typename: 'StringCustomFieldConfig',
                pattern: field.pattern ?? null,
                options: [],
            } satisfies StringCustomFieldConfig;
        case 'IntStructFieldConfig':
            return {
                ...baseConfig,
                __typename: 'IntCustomFieldConfig',
                intMin: field.intMin ?? null,
                intMax: field.intMax ?? null,
                intStep: field.intStep ?? null,
            } satisfies IntCustomFieldConfig;
        case 'FloatStructFieldConfig':
            return {
                ...baseConfig,
                __typename: 'FloatCustomFieldConfig',
                floatMin: field.floatMin ?? null,
                floatMax: field.floatMax ?? null,
                floatStep: field.floatStep ?? null,
            } satisfies FloatCustomFieldConfig;
        case 'DateTimeStructFieldConfig':
            return {
                ...baseConfig,
                __typename: 'DateTimeCustomFieldConfig',
                datetimeMin: field.datetimeMin ?? null,
                datetimeMax: field.datetimeMax ?? null,
                datetimeStep: field.datetimeStep ?? null,
            } satisfies DateTimeCustomFieldConfig;
        default:
            return baseConfig;
    }
}

/**
 * Safely parses a date string into a Date object.
 * Used for parsing datetime constraints in custom field validation.
 *
 * @param dateStr - The date string to parse
 * @returns Parsed Date object or undefined if invalid
 */
function parseDate(dateStr: string | undefined | null): Date | undefined {
    if (!dateStr) return undefined;
    const date = new Date(dateStr);
    return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * Creates a Zod validation schema for datetime fields with optional min/max constraints.
 * Supports both string and Date inputs, which is common in form handling.
 *
 * @param minDate - Optional minimum date constraint
 * @param maxDate - Optional maximum date constraint
 * @returns Zod schema that validates date ranges
 */
function createDateValidationSchema(minDate: Date | undefined, maxDate: Date | undefined): ZodType {
    const baseSchema = z.union([z.string(), z.date()]);
    if (!minDate && !maxDate) return baseSchema;

    const dateMinString = minDate?.toLocaleDateString() ?? '';
    const dateMaxString = maxDate?.toLocaleDateString() ?? '';
    const dateMinMessage = minDate ? VALIDATION_MESSAGES.dateAfter(dateMinString) : '';
    const dateMaxMessage = maxDate ? VALIDATION_MESSAGES.dateBefore(dateMaxString) : '';

    return baseSchema.refine(
        val => {
            if (!val) return true;
            const date = val instanceof Date ? val : new Date(val);
            if (minDate && date < minDate) return false;
            if (maxDate && date > maxDate) return false;
            return true;
        },
        val => {
            const date = val instanceof Date ? val : new Date(val);
            if (minDate && date < minDate) return { message: dateMinMessage };
            if (maxDate && date > maxDate) return { message: dateMaxMessage };
            return { message: '' };
        },
    );
}

/**
 * Creates a Zod validation schema for string fields with optional regex pattern validation.
 * Used for string-type custom fields that may have pattern constraints.
 *
 * @param pattern - Optional regex pattern string for validation
 * @returns Zod string schema with optional pattern validation
 */
function createStringValidationSchema(pattern?: string | null): ZodType {
    let schema = z.string();
    if (pattern) {
        schema = schema.regex(new RegExp(pattern), {
            message: VALIDATION_MESSAGES.pattern(pattern),
        });
    }
    return schema;
}

/**
 * Creates a Zod validation schema for integer fields with optional min/max constraints.
 * Used for int-type custom fields that may have numeric range limits.
 *
 * @param min - Optional minimum value constraint
 * @param max - Optional maximum value constraint
 * @returns Zod number schema with optional range validation
 */
function createNumberValidationSchema(min?: number | null, max?: number | null): ZodType {
    let schema = z.number();
    if (min != null) {
        schema = schema.min(min, {
            message: VALIDATION_MESSAGES.min(min),
        });
    }
    if (max != null) {
        schema = schema.max(max, {
            message: VALIDATION_MESSAGES.max(max),
        });
    }
    return schema;
}

/**
 * Creates a Zod validation schema for a single custom field based on its type and constraints.
 * This is the main dispatcher that routes different custom field types to their specific
 * validation schema creators. Handles all standard custom field types in Vendure.
 *
 * @param customField - The custom field configuration object
 * @returns Zod schema appropriate for the custom field type
 */
function createCustomFieldValidationSchema(customField: CustomFieldConfig): ZodType {
    let zodType: ZodType;

    switch (customField.type) {
        case 'localeString':
        case 'localeText':
        case 'string':
            zodType = createStringValidationSchema((customField as StringCustomFieldConfig).pattern);
            break;
        case 'int':
            zodType = createNumberValidationSchema(
                (customField as IntCustomFieldConfig).intMin,
                (customField as IntCustomFieldConfig).intMax,
            );
            break;
        case 'float':
            zodType = createNumberValidationSchema(
                (customField as FloatCustomFieldConfig).floatMin,
                (customField as FloatCustomFieldConfig).floatMax,
            );
            break;
        case 'datetime': {
            const cf = customField as DateTimeCustomFieldConfig;
            const minDate = parseDate(cf.datetimeMin);
            const maxDate = parseDate(cf.datetimeMax);
            zodType = createDateValidationSchema(minDate, maxDate);
            break;
        }
        case 'boolean':
            zodType = z.boolean();
            break;
        default:
            zodType = z.any();
            break;
    }

    return zodType;
}

/**
 * Creates a Zod validation schema for struct-type custom fields.
 * Struct fields contain nested sub-fields, each with their own validation rules.
 * This recursively processes each sub-field to create a nested object schema.
 *
 * @param structFieldConfig - The struct custom field configuration with nested fields
 * @returns Zod object schema representing the struct with all sub-field validations
 */
function createStructFieldSchema(structFieldConfig: StructCustomFieldConfig): ZodType {
    if (!structFieldConfig.fields || !Array.isArray(structFieldConfig.fields)) {
        return z.object({}).passthrough();
    }

    const nestedSchema: ZodRawShape = {};
    for (const structSubField of structFieldConfig.fields) {
        const config = mapGraphQLCustomFieldToConfig(structSubField);
        let subFieldType = createCustomFieldValidationSchema(config);

        // Handle list and nullable for struct sub-fields
        if (config.list) {
            subFieldType = z.array(subFieldType);
        }
        if (config.nullable) {
            subFieldType = subFieldType.optional().nullable();
        }

        nestedSchema[config.name] = subFieldType;
    }

    return z.object(nestedSchema);
}

/**
 * Applies common list and nullable modifiers to a Zod schema based on custom field configuration.
 * Many custom fields can be configured as lists (arrays) and/or nullable, so this helper
 * centralizes that logic to avoid duplication.
 *
 * A create form also accepts an empty value for a `nullable: false` custom field (#5241). Every
 * custom field is nullable in the GraphQL input type, so such a field is seeded `null`, and the
 * create submit path strips that null from the payload (`stripNullNullableFields`). The server
 * guarantees the field has a `defaultValue` backing the column's SQL DEFAULT, so the database
 * supplies the value. The update schema keeps requiring one: the column is NOT NULL, so clearing
 * the input must keep the form invalid, exactly as the server would reject that write.
 *
 * @param zodType - The base Zod schema to modify
 * @param customField - Custom field config containing list/nullable flags
 * @param isCreateForm - Whether the schema is for a create form (no entity yet)
 * @returns Modified Zod schema with list/nullable modifiers applied
 */
function applyCustomFieldModifiers(
    zodType: ZodType,
    customField: CustomFieldConfig,
    isCreateForm: boolean,
): ZodType {
    let modifiedType = zodType;

    if (customField.list) {
        modifiedType = z.array(modifiedType);
    }
    if (customField.nullable !== false || customField.readonly || isCreateForm) {
        modifiedType = modifiedType.optional().nullable();
    }
    if (customField.readonly) {
        modifiedType = modifiedType.readonly();
    }
    return modifiedType;
}

/**
 * Processes all custom fields and creates a complete validation schema for the customFields object.
 * Handles context-aware filtering (translation vs root context) and orchestrates the creation
 * of validation schemas for all custom field types including complex struct fields.
 *
 * @param customFieldConfigs - Array of all custom field configurations
 * @param isTranslationContext - Whether we're processing fields for translation forms
 * @param isCreateForm - Whether the schema is for a create form (no entity yet)
 * @returns Zod schema shape for the entire customFields object
 */
function processCustomFieldsSchema(
    customFieldConfigs: CustomFieldConfig[],
    isTranslationContext: boolean,
    isCreateForm: boolean,
): ZodRawShape {
    const customFieldsSchema: ZodRawShape = {};
    const translatableTypes = ['localeString', 'localeText'];

    const filteredCustomFields = customFieldConfigs.filter(cf => {
        if (isTranslationContext) {
            return translatableTypes.includes(cf.type);
        } else {
            return !translatableTypes.includes(cf.type);
        }
    });

    for (const customField of filteredCustomFields) {
        let zodType: ZodType;

        if (customField.type === 'struct') {
            zodType = createStructFieldSchema(customField as StructCustomFieldConfig);
        } else {
            zodType = createCustomFieldValidationSchema(customField);
        }

        zodType = applyCustomFieldModifiers(zodType, customField, isCreateForm);
        const schemaPropertyName = getGraphQlInputName(customField);
        customFieldsSchema[schemaPropertyName] = zodType;
    }

    return customFieldsSchema;
}

/**
 * Creates the Zod schema of a form from the fields of its GraphQL input type.
 *
 * A top-level `String` field with the `@nonBlank` directive must contain a non-whitespace
 * character when it holds a string. In a list of translations, only the rows which will be
 * submitted are checked. Other nested inputs are not checked, because a form often holds a
 * seeded row for them which it never renders or submits.
 */
export function createFormSchemaFromFields(
    fields: FieldInfo[],
    customFieldConfigs?: CustomFieldConfig[],
    isTranslationContext = false,
    isCreateForm = false,
) {
    return buildFormSchema(
        fields,
        customFieldConfigs,
        isTranslationContext,
        isCreateForm,
        !isTranslationContext,
    );
}

function buildFormSchema(
    fields: FieldInfo[],
    customFieldConfigs: CustomFieldConfig[] | undefined,
    isTranslationContext: boolean,
    isCreateForm: boolean,
    checkNonBlank: boolean,
) {
    const schemaConfig: ZodRawShape = {};

    for (const field of fields) {
        const isScalar = isScalarType(field.type);
        const isEnum = isEnumType(field.type);

        if ((isScalar || isEnum) && field.name !== 'customFields') {
            schemaConfig[field.name] =
                checkNonBlank && isNonBlankStringField(field)
                    ? getNonBlankZodType(field)
                    : getZodTypeFromField(field);
        } else if (field.name === 'customFields') {
            const customFieldsSchema =
                customFieldConfigs && customFieldConfigs.length > 0
                    ? processCustomFieldsSchema(customFieldConfigs, isTranslationContext, isCreateForm)
                    : {};
            // Use .passthrough() to preserve custom field values that aren't in the schema
            // This is essential for nested entities (e.g., ProductVariantPrice) whose custom
            // field configs aren't passed to the parent form schema builder
            schemaConfig[field.name] = z.object(customFieldsSchema).passthrough().optional();
        } else if (field.typeInfo) {
            const isNestedTranslationContext = field.name === 'translations' || isTranslationContext;
            let nestedType: ZodType = buildFormSchema(
                field.typeInfo,
                customFieldConfigs,
                isNestedTranslationContext,
                isCreateForm,
                false,
            );

            if (field.nullable) {
                nestedType = nestedType.optional().nullable();
            }
            if (field.list) {
                nestedType = z.array(nestedType);
                if (checkNonBlank && isTranslationsField(field)) {
                    nestedType = refineNonBlankTranslations(nestedType, field.typeInfo);
                }
            }

            schemaConfig[field.name] = nestedType;
        }
    }

    return z.object(schemaConfig);
}

function isNonBlankStringField(field: FieldInfo): boolean {
    return !!field.nonBlank && field.type === 'String' && !field.list;
}

function isBlank(value: unknown): boolean {
    return typeof value === 'string' && !/\S/.test(value);
}

function getNonBlankZodType(field: FieldInfo): ZodTypeAny {
    const zodType = z.string().refine(value => !isBlank(value), { message: VALIDATION_MESSAGES.nonBlank });
    return field.nullable ? zodType.optional().nullable() : zodType;
}

/**
 * Detected like in `stripUntouchedTranslations`, which removes the rows this check skips.
 */
function isTranslationsField(field: FieldInfo): boolean {
    return !!field.typeInfo?.some(f => f.name === 'languageCode');
}

/**
 * A translation row is submitted when it is already saved, or when the user entered something
 * in it. The form also seeds an empty row for each other available language, and
 * `stripUntouchedTranslations` removes those before the submit.
 */
function isSubmittedTranslation(row: unknown): boolean {
    if (!row || typeof row !== 'object') {
        return false;
    }
    return Object.entries(row).some(
        ([key, value]) =>
            (key === 'id' && value != null && value !== '') ||
            (key !== 'id' && key !== 'languageCode' && typeof value === 'string' && value !== ''),
    );
}

/**
 * Checks the `@nonBlank` fields of the translation rows which will be submitted. When no row
 * will be, as in an untouched create form, `stripUntouchedTranslations` keeps every row, so all
 * of them are checked. The error then shows on the row of the language being edited.
 */
function refineNonBlankTranslations(schema: ZodType, rowFields: FieldInfo[]): ZodTypeAny {
    const nonBlankNames = rowFields.filter(isNonBlankStringField).map(f => f.name);
    if (!nonBlankNames.length) {
        return schema;
    }
    return schema.superRefine((rows, ctx) => {
        if (!Array.isArray(rows)) {
            return;
        }
        const submitted = rows.map(isSubmittedTranslation);
        const checkAll = !submitted.some(Boolean);
        rows.forEach((row, index) => {
            if (!row || !(checkAll || submitted[index])) {
                return;
            }
            for (const name of nonBlankNames) {
                if (isBlank(row[name])) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        path: [index, name],
                        message: VALIDATION_MESSAGES.nonBlank,
                    });
                }
            }
        });
    });
}

export function getDefaultValuesFromFields(
    fields: FieldInfo[],
    defaultLanguageCode?: string,
    customFieldConfigs?: CustomFieldConfig[],
) {
    const defaultValues: Record<string, any> = {};
    for (const field of fields) {
        if (field.typeInfo) {
            const nestedObjectDefaults = getDefaultValuesFromFields(field.typeInfo, defaultLanguageCode);
            if (field.list) {
                defaultValues[field.name] = [nestedObjectDefaults];
            } else {
                defaultValues[field.name] = nestedObjectDefaults;
            }
        } else {
            defaultValues[field.name] = getDefaultValueFromField(field, defaultLanguageCode);
        }
    }
    return applyNullableSelectCustomFieldDefaults(defaultValues, customFieldConfigs);
}

/**
 * Nullable string fields with options should default to `null`, not `''`.
 */
export function applyNullableSelectCustomFieldDefaults<T extends Record<string, any>>(
    values: T,
    customFieldConfigs?: CustomFieldConfig[],
): T {
    if (!customFieldConfigs?.length || values.customFields == null) return values;

    return {
        ...values,
        customFields: applyNullableSelectDefaultsToCustomFieldsObject(
            values.customFields,
            customFieldConfigs,
        ),
    };
}

function applyNullableSelectDefaultsToCustomFieldsObject(
    customFieldsDefaults: Record<string, any>,
    configs: CustomFieldConfig[],
): Record<string, any> {
    const result = { ...customFieldsDefaults };
    for (const config of configs) {
        const fieldDef = config as ConfigurableFieldDef;
        if (isStructCustomFieldConfig(fieldDef)) {
            const structValue = result[fieldDef.name];
            if (structValue && typeof structValue === 'object' && !Array.isArray(structValue)) {
                result[fieldDef.name] = applyNullableSelectDefaultsToStructFields(
                    structValue,
                    fieldDef.fields,
                );
            }
        } else if (
            config.type === 'string' &&
            isStringFieldWithOptions(config as ConfigurableFieldDef) &&
            config.nullable !== false &&
            (result[config.name] === '' || result[config.name] === undefined)
        ) {
            result[config.name] = null;
        }
    }
    return result;
}

function applyNullableSelectDefaultsToStructFields(
    structDefaults: Record<string, any>,
    fields: StructField[],
): Record<string, any> {
    const result = { ...structDefaults };
    for (const field of fields) {
        const subFieldConfig = mapGraphQLCustomFieldToConfig(field);
        if (
            subFieldConfig.type === 'string' &&
            isStringFieldWithOptions(subFieldConfig as ConfigurableFieldDef) &&
            subFieldConfig.nullable !== false &&
            (result[field.name] === '' || result[field.name] === undefined)
        ) {
            result[field.name] = null;
        }
    }
    return result;
}

export function getDefaultValueFromField(field: FieldInfo, defaultLanguageCode?: string) {
    if (field.list) {
        return [];
    }
    if (field.nullable) {
        switch (field.type) {
            case 'String':
                return '';
            case 'ID':
                return '';
            case 'LanguageCode':
                return defaultLanguageCode || 'en';
            case 'Boolean':
                return false;
            default:
                // A nullable enum may be left unset; default to null rather than {}
                // so the select renders empty instead of an invalid object value.
                if (isEnumType(field.type)) {
                    return null;
                }
                // Object-typed fields (e.g. customFields without typeInfo) should default
                // to {} to match the Zod schema which expects an object.
                // JSON scalar is used for customFields when the field structure isn't
                // known from introspection — it still represents an object at runtime.
                if (!field.isScalar || field.type === 'JSON') {
                    return {};
                }
                return null;
        }
    }
    switch (field.type) {
        case 'String':
        case 'DateTime':
            return '';
        case 'Int':
        case 'Float':
        case 'Money':
            return 0;
        case 'Boolean':
            return false;
        case 'ID':
            return '';
        case 'LanguageCode':
            return defaultLanguageCode || 'en';
        case 'JSON':
            return {};
        default:
            // A non-nullable enum must hold a valid member; default to the first one
            // rather than an empty string, which is not a valid enum value.
            if (isEnumType(field.type)) {
                return getEnumValues(field.type)?.[0] ?? '';
            }
            return '';
    }
}

export function getZodTypeFromField(field: FieldInfo): ZodTypeAny {
    let zodType: ZodType;

    // This function is only used for non-custom fields, so we don't need custom field logic here
    // Custom fields are handled separately in createFormSchemaFromFields

    switch (field.type) {
        // Required-ness cannot be inferred from the GraphQL type here, so none of these get a
        // `min(1)`. `String!` means "not null", not "not empty" — an empty string is a valid
        // value for e.g. `CollectionTranslationInput.description`. And a non-nullable `ID!` is
        // not necessarily user-supplied: `CreateFacetValueInput.facetId` is injected by the page
        // in `transformCreateInput`, so it is legitimately '' in the form.
        // Pages declare their genuinely-required fields explicitly via `extendSchema`.
        case 'String':
        case 'ID':
        case 'DateTime':
            zodType = z.string();
            break;
        case 'Int':
        case 'Float':
        case 'Money':
            zodType = z.number();
            break;
        case 'Boolean':
            zodType = z.boolean();
            break;
        default:
            zodType = z.any();
    }

    if (field.list) {
        zodType = z.array(zodType);
    }
    if (field.nullable) {
        zodType = zodType.optional().nullable();
    }
    return zodType;
}

export function getGraphQlInputName(config: { name: string; type: string; list?: boolean }): string {
    if (config.type === 'relation') {
        return config.list === true ? `${config.name}Ids` : `${config.name}Id`;
    } else {
        return config.name;
    }
}

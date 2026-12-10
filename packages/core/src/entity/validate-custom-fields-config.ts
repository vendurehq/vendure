import { Type } from '@vendure/common/lib/shared-types';
import { getGraphQlInputName } from '@vendure/common/lib/shared-utils';
import { DataSourceOptions, getMetadataArgsStorage } from 'typeorm';

import {
    CustomFieldConfig,
    CustomFields,
    getStoreScopedCustomFields,
    isLocalizedCustomFieldType,
    isStoreScopedCustomField,
} from '../config/custom-field/custom-field-types';

import { VendureEntity } from './base/base.entity';
import { getChannelAssignmentEntities } from './channel-assignment/channel-assignment-registry';

function validateCustomFieldsForEntity(
    entity: Type<VendureEntity>,
    customFields: CustomFieldConfig[],
    dbEngine: DataSourceOptions['type'],
): string[] {
    return [
        ...assertValidFieldNames(entity.name, customFields),
        ...assertNoNameConflictsWithEntity(entity, customFields),
        ...assertNoDuplicatedCustomFieldNames(entity.name, customFields),
        ...assertNoRelationIdNameConflicts(entity.name, customFields),
        ...assetNonNullablesHaveDefaults(entity.name, customFields),
        ...assertNoEagerSelfRelations(entity.name, customFields),
        ...assertValidIndexConfiguration(entity.name, customFields, dbEngine),
        ...(isTranslatable(entity) ? [] : assertNoLocalizedFields(entity.name, customFields)),
        ...assertValidScopes(entity.name, customFields),
        ...assertValidStoreScopedFields(entity, customFields),
    ];
}

/**
 * Assert that every `scope` is `'global'` or `'store'`. Another value would read as `'global'`,
 * moving the column and losing the per-Store values, and `'channel'` is the old name of `'store'`.
 */
function assertValidScopes(entityName: string, customFields: CustomFieldConfig[]): string[] {
    const errors: string[] = [];
    for (const field of customFields) {
        const scope: unknown = field.scope;
        if (scope === undefined || scope === 'global' || scope === 'store') {
            continue;
        }
        const prefix = `${entityName} entity custom field "${field.name}" has scope ${JSON.stringify(scope)}`;
        errors.push(
            scope === 'channel'
                ? `${prefix}, which has been renamed to "store"`
                : `${prefix}, but the scope must be "global" or "store"`,
        );
    }
    return errors;
}

/**
 * Assert that Store-scoped custom fields are only declared on entities with a channel assignment
 * entity, and only with the field types and options which are supported there.
 */
function assertValidStoreScopedFields(entity: Type<any>, customFields: CustomFieldConfig[]): string[] {
    const storeScoped = customFields.filter(isStoreScopedCustomField);
    if (!storeScoped.length) {
        return [];
    }
    const hasAssignmentEntity = Array.from(getChannelAssignmentEntities().values()).some(
        options => options.entity() === entity,
    );
    if (!hasAssignmentEntity) {
        const names = storeScoped.map(f => JSON.stringify(f.name)).join(', ');
        return [
            `${entity.name} entity custom field(s) ${names} ` +
                'have scope "store", but the entity has no channel assignment entity (declared with @ChannelAssignmentEntity or @StoreAssignmentEntity)',
        ];
    }
    const errors: string[] = [];
    for (const field of storeScoped) {
        const prefix = `${entity.name} entity custom field "${field.name}" has scope "store"`;
        if (isLocalizedCustomFieldType(field.type)) {
            errors.push(`${prefix}, which does not support type "${field.type}"`);
        }
        // A channel assignment row is created with only its key columns, and the values are written
        // later, so a NOT NULL column needs a database default. Lists (on MySQL) and relations have
        // none.
        if (field.nullable === false && (field.list || field.type === 'relation')) {
            errors.push(
                `${prefix}, which does not support "nullable: false" on a list or relation field, because ` +
                    'its value is set after the entity is assigned to a Channel',
            );
        }
        // The foreign key actions of a Store-scoped relation apply to the channel assignment row,
        // not to the entity.
        if (field.type === 'relation') {
            if (field.list && field.onDelete && field.onDelete !== 'CASCADE') {
                errors.push(
                    `${prefix}, which only supports "onDelete: 'CASCADE'" on a list relation, so that the ` +
                        'entity can be removed from a Channel',
                );
            }
            if (!field.list && field.onDelete === 'CASCADE') {
                errors.push(
                    `${prefix}, which does not support "onDelete: 'CASCADE'": deleting the related entity ` +
                        'would remove the entity from the Channel',
                );
            }
        }
    }
    return errors;
}

/**
 * Assert that database indexes are only configured for column types supported by the
 * selected database engine. This runtime check also covers dynamically assembled or
 * widened custom-field configs which cannot be protected by TypeScript alone.
 */
function assertValidIndexConfiguration(
    entityName: string,
    customFields: CustomFieldConfig[],
    dbEngine: DataSourceOptions['type'],
): string[] {
    const errors: string[] = [];
    for (const field of customFields) {
        if (field.index === true) {
            if (field.secret === true) {
                errors.push(
                    `${entityName} entity custom field "${field.name}" cannot be indexed because secret fields are stored as encrypted unbounded text`,
                );
            }
            if (field.list === true) {
                errors.push(
                    `${entityName} entity custom field "${field.name}" cannot be indexed because list fields are stored as JSON`,
                );
            }
            if (field.type === 'struct') {
                errors.push(
                    `${entityName} entity custom field "${field.name}" cannot be indexed because struct fields are stored as JSON`,
                );
            }
        }
        if (
            (field.index === true || field.unique === true) &&
            field.secret !== true &&
            (field.type === 'text' || field.type === 'localeText') &&
            (dbEngine === 'mysql' || dbEngine === 'mariadb')
        ) {
            errors.push(
                `${entityName} entity custom field "${field.name}" cannot be indexed or unique on ${dbEngine} because ${field.type} fields are stored as longtext`,
            );
        }
    }
    return errors;
}

/**
 * Assert that the custom entity names are valid
 */
function assertValidFieldNames(entityName: string, customFields: CustomFieldConfig[]): string[] {
    const errors: string[] = [];
    const validNameRe = /^[a-zA-Z_]+[a-zA-Z0-9_]*$/;
    for (const field of customFields) {
        if (!validNameRe.test(field.name)) {
            errors.push(`${entityName} entity has an invalid custom field name: "${field.name}"`);
        }
    }
    return errors;
}

function assertNoNameConflictsWithEntity(entity: Type<any>, customFields: CustomFieldConfig[]): string[] {
    const errors: string[] = [];
    for (const field of customFields) {
        const conflicts = (e: Type<any>): boolean => {
            return -1 < getAllColumnNames(e).findIndex(name => name === field.name);
        };
        const translation = getEntityTranslation(entity);
        if (conflicts(entity) || (translation && conflicts(translation))) {
            errors.push(`${entity.name} entity already has a field named "${field.name}"`);
        }
    }
    return errors;
}

/**
 * Assert that none of the custom field names conflict with one another.
 */
function assertNoDuplicatedCustomFieldNames(entityName: string, customFields: CustomFieldConfig[]): string[] {
    const nameCounts = customFields
        .map(f => f.name)
        .reduce(
            (hash, name) => {
                if (hash[name]) {
                    hash[name]++;
                } else {
                    hash[name] = 1;
                }
                return hash;
            },
            {} as { [name: string]: number },
        );
    return Object.entries(nameCounts)
        .filter(([name, count]) => 1 < count)
        .map(([name, count]) => `${entityName} entity has duplicated custom field name: "${name}"`);
}

/**
 * Relation custom fields are represented by an id property (`ownerId`/`ownerIds`) in GraphQL
 * input types and, for non-list relations, as an id column on the entity. Assert that no other
 * custom field is named in a way that would collide with those properties.
 */
function assertNoRelationIdNameConflicts(entityName: string, customFields: CustomFieldConfig[]): string[] {
    const errors: string[] = [];
    for (const field of customFields) {
        if (field.type === 'relation') {
            const idPropertyName = getGraphQlInputName(field);
            if (customFields.some(f => f !== field && f.name === idPropertyName)) {
                errors.push(
                    `${entityName} entity has a custom field "${idPropertyName}" which conflicts with the ` +
                        `id property of the relation custom field "${field.name}"`,
                );
            }
        }
    }
    return errors;
}

/**
 * For entities which are not localized (Address, Customer), we assert that none of the custom fields
 * have a localized type, i.e. "localeString" or "localeText".
 */
function assertNoLocalizedFields(entityName: string, customFields: CustomFieldConfig[]): string[] {
    const localizedField = customFields.find(f => isLocalizedCustomFieldType(f.type));
    if (localizedField) {
        return [`${entityName} entity does not support custom fields of type "${localizedField.type}"`];
    }
    return [];
}

/**
 * Assert that no eager relation custom field points at the entity it is defined on. TypeORM would
 * follow such a relation without end, and loading the entity would fail with
 * "Maximum call stack size exceeded".
 */
function assertNoEagerSelfRelations(entityName: string, customFields: CustomFieldConfig[]): string[] {
    return customFields
        .filter(f => f.type === 'relation' && f.eager === true && f.entity?.name === entityName)
        .map(
            f =>
                `${entityName} entity custom field "${f.name}" is an eager relation to ${entityName} itself, ` +
                'which TypeORM cannot load. Remove "eager: true".',
        );
}

/**
 * Assert that any non-nullable field must have a defaultValue specified.
 */
function assetNonNullablesHaveDefaults(entityName: string, customFields: CustomFieldConfig[]): string[] {
    const errors: string[] = [];
    for (const field of customFields) {
        // A relation has no column default. A non-nullable relation must be given a value instead,
        // which the GraphQL APIs check on create (see CustomFieldProcessingInterceptor).
        if (field.nullable === false && field.defaultValue === undefined && field.type !== 'relation') {
            errors.push(
                `${entityName} entity custom field "${field.name}" is non-nullable and must have a defaultValue`,
            );
        }
    }
    return errors;
}

function isTranslatable(entity: Type<any>): boolean {
    return !!getEntityTranslation(entity);
}

function getEntityTranslation(entity: Type<any>): Type<any> | undefined {
    const metadata = getMetadataArgsStorage();
    const translation = metadata.filterRelations(entity).find(r => r.propertyName === 'translations');
    if (translation) {
        const type = translation.type;
        if (typeof type === 'function') {
            // See https://github.com/microsoft/TypeScript/issues/37663
            return (type as any)();
        }
    }
}

function getAllColumnNames(entity: Type<any>): string[] {
    const metadata = getMetadataArgsStorage();
    const ownColumns = metadata.filterColumns(entity);
    const relationColumns = metadata.filterRelations(entity);
    const embeddedColumns = metadata.filterEmbeddeds(entity);
    const baseColumns = metadata.filterColumns(VendureEntity);
    return [...ownColumns, ...relationColumns, ...embeddedColumns, ...baseColumns].map(c => c.propertyName);
}

/**
 * Custom field keys of entities which v4.0 replaced, and the key that replaces each. A base price
 * is a PriceListEntry, and the Admin API's ProductVariantPrice type shows its custom fields.
 */
const MOVED_CUSTOM_FIELD_KEYS: Record<string, string> = {
    ProductVariantPrice: 'PriceListEntry',
};

/**
 * Validates the custom fields config, e.g. by ensuring that there are no naming conflicts with the built-in fields
 * of each entity.
 */
export function validateCustomFieldsConfig(
    customFieldConfig: CustomFields,
    entities: Array<Type<any>>,
    dbEngine: DataSourceOptions['type'] = 'better-sqlite3',
): { valid: boolean; errors: string[] } {
    let errors: string[] = [];
    getMetadataArgsStorage();
    for (const [oldKey, newKey] of Object.entries(MOVED_CUSTOM_FIELD_KEYS)) {
        if ((customFieldConfig as Record<string, unknown[] | undefined>)[oldKey]?.length) {
            errors.push(
                `The custom fields of ${oldKey} have moved to ${newKey}: rename the key "${oldKey}" ` +
                    `to "${newKey}" in the customFields config`,
            );
        }
    }
    for (const key of Object.keys(customFieldConfig)) {
        const entityName = key as keyof CustomFields;
        const customEntityFields = customFieldConfig[entityName] || [];
        const entity = entities.find(e => e.name === entityName);
        if (entity && customEntityFields.length) {
            errors = errors.concat(validateCustomFieldsForEntity(entity, customEntityFields, dbEngine));
        }
    }
    errors = errors.concat(validateListingCustomFields(customFieldConfig));
    return {
        valid: errors.length === 0,
        errors,
    };
}

/**
 * A Listing's own custom fields share the `customFields` embedded of the Listing table with the
 * ProductVariant's Store-scoped custom fields, which the shop's Listing holds. So their names can't
 * overlap.
 */
function validateListingCustomFields(customFieldConfig: CustomFields): string[] {
    const listingFields = customFieldConfig.Listing ?? [];
    if (!listingFields.length) {
        return [];
    }
    const errors: string[] = [];
    const variantNames = new Set(
        getStoreScopedCustomFields(customFieldConfig, 'ProductVariant').map(field => field.name),
    );
    for (const field of listingFields) {
        if (variantNames.has(field.name)) {
            errors.push(
                `The Listing custom field "${field.name}" has the name of a Store-scoped custom field of ` +
                    'ProductVariant, whose values the Listing table holds too. Rename one of them',
            );
        }
    }
    return errors;
}

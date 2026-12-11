/* eslint-disable @typescript-eslint/no-unsafe-function-type */
import { CustomFieldType, Type } from '@vendure/common/lib/shared-types';
import { assertNever } from '@vendure/common/lib/shared-utils';
import {
    Column,
    ColumnOptions,
    ColumnType,
    getMetadataArgsStorage,
    Index,
    JoinColumn,
    JoinTable,
    ManyToMany,
    ManyToOne,
} from 'typeorm';
import { EmbeddedMetadataArgs } from 'typeorm/metadata-args/EmbeddedMetadataArgs';
import { RelationMetadataArgs } from 'typeorm/metadata-args/RelationMetadataArgs';
import { DateUtils } from 'typeorm/util/DateUtils';

import {
    CustomFieldConfig,
    CustomFields,
    getStoreScopedCustomFields,
    isLocalizedCustomFieldType,
    isStoreScopedCustomField,
} from '../config/custom-field/custom-field-types';
import { Logger } from '../config/logger/vendure-logger';
import { VendureConfig } from '../config/vendure-config';
import { getDatabaseType, VendureDatabaseType } from '../connection/database-type';
import { getTimestampColumnType } from '../connection/timezone-utils';

import { getChannelAssignmentEntities } from './channel-assignment/channel-assignment';
import { getAssignmentScopeIdProperty } from './channel-assignment/channel-assignment-registry';
import { coreEntitiesMap } from './entities';
import { EntityId } from './entity-id.decorator';
import { getScopeKeyColumns } from './owner/owner-registry';
import { EncryptedFieldTransformer } from './value-transformers';

/**
 * The maximum length of the "length" argument of a MySQL varchar column.
 */
const MAX_STRING_LENGTH = 65535;

/**
 * The relation property by which a translatable entity points at its translation entity. This is
 * the single signal used to detect translation entities: to exclude them from custom-field
 * auto-init ({@link getTranslationEntityNames}), to locate the translation type when registering
 * localized custom fields ({@link registerCustomEntityFields}), and to decide which entities get the
 * `(languageCode, base)` unique constraint (`registerTranslationEntityUniqueConstraints`).
 */
const TRANSLATIONS_RELATION_PROPERTY = 'translations';

/**
 * @description
 * Returns the names of all registered entities that support custom fields (i.e.
 * implement `HasCustomFields`). An entity supports custom fields when it declares
 * a `customFields` embedded property, so we detect them from the TypeORM metadata
 * rather than a runtime-unavailable `implements` check. Used to auto-initialise
 * `config.customFields[EntityName]` so plugins can extend any such entity without
 * a defensive guard (OSS-408).
 *
 * Translation entities are excluded: they carry their own `customFields` embedded
 * (to hold localized field values) but are never valid `config.customFields` keys —
 * localized custom fields are declared on the *base* entity. Auto-initialising an
 * entry for a translation entity would make the GraphQL schema builder emit a
 * duplicate `customFields` field on the `*TranslationInput` types (colliding with
 * the one derived from the base entity's localized fields — "Field
 * `CreateXTranslationInput.customFields` can only be defined once"). We detect
 * translation entities as the target of a `translations` relation, the same signal
 * `registerCustomEntityFields` uses to locate the translation type.
 */
export function getEntityNamesWithCustomFields(entities: Array<Type<any>>): string[] {
    // Scope to the entities actually registered with this server. The global metadata storage
    // holds every entity imported anywhere in the process — including ones not registered here
    // (a second server in the same process, or an imported-but-uninstalled plugin) — which would
    // otherwise seed phantom `config.customFields` keys.
    const registeredEntityNames = new Set(entities.map(entity => entity.name));
    const translationEntityNames = getTranslationEntityNames();
    const channelAssignmentEntityNames = new Set(
        Array.from(getChannelAssignmentEntities().keys()).map(e => e.name),
    );
    const names = getMetadataArgsStorage()
        .embeddeds.filter(embedded => embedded.propertyName === 'customFields')
        .map(embedded => (typeof embedded.target === 'string' ? embedded.target : embedded.target.name))
        .filter(name => registeredEntityNames.has(name))
        .filter(name => !translationEntityNames.has(name))
        // Channel assignment entities carry a `customFields` embedded for Store-scoped fields of
        // their owning entity; they are never a `config.customFields` key themselves.
        .filter(name => !channelAssignmentEntityNames.has(name));
    return Array.from(new Set(names));
}

/**
 * The relation-based definition of "is this a translation entity?", used by
 * {@link getEntityNamesWithCustomFields} to build its exclusion set and by
 * `registerTranslationEntityUniqueConstraints` to pick the entities to constrain. A translation
 * entity is the target of a `translations` relation; it carries its own `customFields` embedded
 * (for localized field values) but is never a valid `config.customFields` key.
 *
 * Built from the process-global metadata storage, so it may contain names of entities not
 * registered with this server. Callers filter their candidates to registered entities first, so a
 * stray name here can only ever exclude, never include.
 */
export function getTranslationEntityNames(): Set<string> {
    return new Set(
        getMetadataArgsStorage()
            .relations.filter(relation => relation.propertyName === TRANSLATIONS_RELATION_PROPERTY)
            .map(relation => getRelationTargetName(relation.type))
            .filter((name): name is string => name != null),
    );
}

/**
 * Resolves a TypeORM relation target to the target entity's name. The target may be a
 * constructor closure (`() => ProductTranslation`, the usual form), a bare string name, or a
 * closure returning a string — the latter two are both legal and commonly used to break
 * circular imports (`@OneToMany('ArticleTranslation', ...)`). Calling a non-function, as the
 * previous code did unconditionally, threw `relation.type is not a function` and aborted
 * bootstrap; a closure returning a string yielded `undefined` and silently failed to exclude
 * the translation entity.
 */
function getRelationTargetName(type: RelationMetadataArgs['type']): string | undefined {
    const resolved: unknown = typeof type === 'function' ? (type as () => unknown)() : type;
    if (typeof resolved === 'string') {
        return resolved;
    }
    if (typeof resolved === 'function') {
        return resolved.name;
    }
    // Anything else that carries a `name` (e.g. an EntitySchema-like object).
    return (resolved as { name?: string } | undefined)?.name;
}

/**
 * Dynamically add columns to the custom field entity based on the CustomFields config.
 */
export function registerCustomFieldsForEntity(
    config: VendureConfig,
    entityName: keyof CustomFields,
    // eslint-disable-next-line @typescript-eslint/prefer-function-type
    ctor: { new (): any },
    translation = false,
    storeScoped = false,
) {
    // Store-scoped fields are registered on the entity's channel assignment entity instead
    // (see registerStoreScopedCustomFields), so each call only handles one of the two sets.
    const customFields = (config.customFields?.[entityName] ?? []).filter(
        f => isStoreScopedCustomField(f) === storeScoped,
    );
    const dbEngine = getDatabaseType(config.dbConnectionOptions);
    if (customFields.length) {
        for (const customField of customFields) {
            const { name, list, defaultValue, nullable } = customField;
            const indexed = customField.index === true;
            if (customField.secret === true) {
                // Validate secret-field constraints that apply regardless of the underlying storage,
                // before branching on the field type. Otherwise an unsupported type such as
                // `relation` is silently registered without encryption or redaction.
                if (customField.type !== 'string' && customField.type !== 'text') {
                    throw new Error(
                        `ERROR: The custom field "${customField.name}" has "secret: true", which ` +
                            'is only supported on "string" and "text" fields.',
                    );
                }
                if (list) {
                    throw new Error(
                        `ERROR: The custom field "${customField.name}" cannot combine "secret: true" ` +
                            'with "list: true".',
                    );
                }
                if (defaultValue !== undefined) {
                    throw new Error(
                        `ERROR: The custom field "${customField.name}" cannot combine "secret: true" ` +
                            'with a "defaultValue", because a column default would be stored unencrypted.',
                    );
                }
            }
            const instance = new ctor();
            const registerColumn = () => {
                if (customField.type === 'relation') {
                    const { cascade, onDelete, onUpdate, eager } = customField;
                    const relatedEntityName = customField.entity.name;

                    if (onDelete === 'CASCADE' && relatedEntityName in coreEntitiesMap && list !== true) {
                        Logger.warn(
                            [
                                `WARNING: You have set "onDelete: 'CASCADE'" on the custom field relation "${String(entityName)}.${name}" to the "${relatedEntityName}" entity.`,
                                `Deleting "${relatedEntityName}" rows will also delete the "${String(entityName)}" rows that reference them.`,
                                `"${relatedEntityName}" is a core Vendure entity, so make sure this is what you intend.`,
                            ].join('\n'),
                        );
                    }
                    if (
                        (cascade === true ||
                            (Array.isArray(cascade) &&
                                (cascade.includes('remove') || cascade.includes('soft-remove')))) &&
                        relatedEntityName in coreEntitiesMap &&
                        list !== true
                    ) {
                        const cascadeSetting =
                            cascade === true
                                ? `cascade: true (which includes 'remove' and 'soft-remove')`
                                : `cascade: ${JSON.stringify(cascade)}`;
                        Logger.warn(
                            [
                                `WARNING: You have set "${cascadeSetting}" on the custom field relation "${String(entityName)}.${name}" to the "${relatedEntityName}" entity.`,
                                `Removing "${String(entityName)}" rows with TypeORM's remove() or softRemove() will also remove the "${relatedEntityName}" rows they reference.`,
                                `"${relatedEntityName}" is a core Vendure entity, so make sure this is what you intend.`,
                            ].join('\n'),
                        );
                    }
                    if (customField.list) {
                        ManyToMany(type => customField.entity, customField.inverseSide, {
                            cascade,
                            onDelete,
                            onUpdate,
                            eager,
                        })(instance, name);
                        JoinTable()(instance, name);
                    } else {
                        ManyToOne(type => customField.entity, customField.inverseSide, {
                            cascade,
                            onDelete,
                            onUpdate,
                            eager,
                            nullable: nullable !== false,
                        })(instance, name);
                        JoinColumn()(instance, name);
                        // Expose the foreign key as an id property (e.g. "ownerId"), which maps
                        // to the same database column as the relation's join column.
                        // The id column decides whether the shared column is nullable, so it must
                        // agree with the relation.
                        EntityId({ nullable: nullable !== false })(instance, `${name}Id`);
                        if (indexed) {
                            // TypeORM matches an index to a relation by its bare property name, which
                            // never matches a relation inside the customFields embedded.
                            registerIndex(instance, `${name}Id`);
                        }
                    }
                } else {
                    const options: ColumnOptions = {
                        type: getColumnType(dbEngine, customField.type, list ?? false),
                        default: getDefault(customField, dbEngine, getTimestampColumnType(config)),
                        name,
                        nullable: nullable === false ? false : true,
                        // A Store-scoped field is unique within each Store, by an index which also
                        // covers the Store, or Channel (see registerStoreScopedCustomFields)
                        unique: !storeScoped && (customField.unique ?? false),
                    };
                    if ((customField.type === 'string' || customField.type === 'localeString') && !list) {
                        const length = customField.length || 255;
                        if (MAX_STRING_LENGTH < length) {
                            throw new Error(
                                `ERROR: The "length" property of the custom field "${customField.name}" is ` +
                                    `greater than the maximum allowed value of ${MAX_STRING_LENGTH}`,
                            );
                        }
                        options.length = length;
                    }
                    if (
                        customField.type === 'float' &&
                        typeof customField.defaultValue === 'number' &&
                        (dbEngine === 'mariadb' || dbEngine === 'mysql')
                    ) {
                        // In the MySQL driver, a default float value will get rounded to the nearest integer.
                        // unless you specify the precision.
                        const defaultValueDecimalPlaces = customField.defaultValue.toString().split('.')[1];
                        if (defaultValueDecimalPlaces) {
                            options.scale = defaultValueDecimalPlaces.length;
                        }
                    }
                    if (
                        customField.type === 'datetime' &&
                        options.precision == null &&
                        // Setting precision on an sqlite datetime will cause
                        // spurious migration commands. See https://github.com/typeorm/typeorm/issues/2333
                        dbEngine !== 'sqljs' &&
                        dbEngine !== 'sqlite' &&
                        !list
                    ) {
                        options.precision = 6;
                    }
                    if (customField.secret === true) {
                        if (customField.unique === true) {
                            throw new Error(
                                `ERROR: The custom field "${customField.name}" cannot combine "secret: true" ` +
                                    'with "unique: true", because encrypted values cannot be uniquely indexed.',
                            );
                        }
                        if (customField.type === 'string' && customField.length != null) {
                            throw new Error(
                                `ERROR: The custom field "${customField.name}" cannot combine "secret: true" ` +
                                    'with an explicit "length", because encrypted values are stored as unbounded text.',
                            );
                        }
                        // Ciphertext is longer than the plaintext and variable in size, so it is
                        // stored as unbounded text and encrypted/decrypted via the configured strategy.
                        options.type = getColumnType(dbEngine, 'text', false);
                        delete options.length;
                        delete options.default;
                        options.transformer = new EncryptedFieldTransformer(
                            () => config.systemOptions?.encryptionStrategy,
                        );
                    }
                    Column(options)(instance, name);
                    if (
                        (dbEngine === 'mysql' || dbEngine === 'mariadb') &&
                        customField.unique === true &&
                        !storeScoped
                    ) {
                        // The MySQL driver seems to work differently and will only apply a unique
                        // constraint if an index is defined on the column. For postgres/sqlite it is
                        // sufficient to add the `unique: true` property to the column options.
                        registerIndex(instance, name, true);
                    } else if (indexed && customField.unique !== true) {
                        registerIndex(instance, name);
                    }
                }
            };

            if (translation) {
                if (isLocalizedCustomFieldType(customField.type)) {
                    registerColumn();
                }
            } else {
                if (!isLocalizedCustomFieldType(customField.type)) {
                    registerColumn();
                }
            }

            const relationFieldsCount = customFields.filter(f => f.type === 'relation').length;
            const nonLocaleStringFieldsCount = customFields.filter(
                f => !isLocalizedCustomFieldType(f.type) && f.type !== 'relation',
            ).length;

            if (0 < relationFieldsCount && nonLocaleStringFieldsCount === 0) {
                // if (customFields.filter(f => f.type === 'relation').length === customFields.length) {
                // If there are _only_ relational customFields defined for an Entity, then TypeORM
                // errors when attempting to load that entity ("Cannot set property <fieldName> of undefined").
                // Therefore as a work-around we will add a "fake" column to the customFields embedded type
                // to prevent this error from occurring.
                Column({
                    type: 'boolean',
                    nullable: true,
                    comment:
                        'A work-around needed when only relational custom fields are defined on an entity',
                })(instance, '__fix_relational_custom_fields__');
            }
        }
    }
}

/**
 * Custom-field metadata can be registered more than once when the test bootstrap lifecycle
 * initializes and then bootstraps the same configuration. TypeORM stores decorator metadata
 * globally, so avoid adding the same single-column index twice.
 */
function registerIndex(instance: object, propertyName: string, unique = false): void {
    const target = instance.constructor;
    const alreadyRegistered = getMetadataArgsStorage().indices.some(
        index =>
            index.target === target &&
            Array.isArray(index.columns) &&
            index.columns.length === 1 &&
            index.columns[0] === propertyName &&
            Boolean(index.unique) === unique,
    );
    if (!alreadyRegistered) {
        if (unique) {
            Index({ unique: true })(instance, propertyName);
        } else {
            Index()(instance, propertyName);
        }
    }
}

function formatDefaultDatetime(
    dbEngine: VendureDatabaseType,
    datetime: any,
    timestampColumnType: 'timestamptz' | 'timestamp',
): Date | string {
    if (!datetime) {
        return datetime;
    }
    switch (dbEngine) {
        case 'postgres':
        case 'aurora-postgres':
            return formatPostgresDefaultTimestamp(new Date(datetime), timestampColumnType);
        case 'sqlite':
        case 'sqljs':
        case 'mysql':
        default:
            return DateUtils.mixedDateToUtcDatetimeString(datetime);
    }
}

/**
 * Formats the instant as Postgres displays a column default (DateStyle ISO), because TypeORM
 * compares defaults as text: `2026-07-15 12:00:00+00`, with fractional seconds only when non-zero.
 * The `+00` makes a `timestamptz` default independent of the session timezone of the schema change.
 * It also matches Postgres' display when that session is in UTC, so that schema comparison sees no
 * change. A `timestamp` default holds UTC wall-clock time and gets no zone.
 */
function formatPostgresDefaultTimestamp(date: Date, timestampColumnType: 'timestamptz' | 'timestamp') {
    const [day, time] = date.toISOString().slice(0, -1).split('T');
    const trimmed = time.replace(/\.?0+$/, '');
    return `${day} ${trimmed}${timestampColumnType === 'timestamptz' ? '+00' : ''}`;
}

function getColumnType(
    dbEngine: VendureDatabaseType,
    type: Exclude<CustomFieldType, 'relation'>,
    isList: boolean,
): ColumnType {
    if (isList && type !== 'struct') {
        return 'simple-json';
    }
    switch (type) {
        case 'string':
        case 'localeString':
            return 'varchar';
        case 'text':
        case 'localeText':
            switch (dbEngine) {
                case 'mysql':
                case 'mariadb':
                    return 'longtext';
                default:
                    return 'text';
            }
        case 'boolean':
            switch (dbEngine) {
                case 'mysql':
                    return 'tinyint';
                case 'postgres':
                    return 'bool';
                case 'sqlite':
                case 'sqljs':
                default:
                    return 'boolean';
            }
        case 'int':
            return 'int';
        case 'float':
            return 'double precision';
        case 'datetime':
            switch (dbEngine) {
                case 'postgres':
                    // `Date` maps to `timestamp`. setTimestampColumnTypes() turns it into
                    // `timestamptz` according to EntityOptions.timestampColumnType.
                    return Date as any;
                case 'mysql':
                case 'sqlite':
                case 'sqljs':
                default:
                    return 'datetime';
            }
        case 'struct':
            switch (dbEngine) {
                case 'postgres':
                    return 'jsonb';
                case 'mysql':
                case 'mariadb':
                    return 'json';
                case 'sqlite':
                case 'sqljs':
                default:
                    return 'simple-json';
            }
        default:
            assertNever(type);
    }
    return 'varchar';
}

/**
 * Returns false when the database stores no column default for the `defaultValue` of the custom field.
 * MySQL does not support defaults on TEXT fields, which is what a list field uses ("simple-json").
 */
export function isColumnDefaultSupported(customField: CustomFieldConfig, dbEngine: VendureDatabaseType) {
    return !(customField.list && customField.defaultValue && dbEngine === 'mysql');
}

function getDefault(
    customField: CustomFieldConfig,
    dbEngine: VendureDatabaseType,
    timestampColumnType: 'timestamptz' | 'timestamp',
) {
    const { name, type, list, defaultValue, nullable } = customField;
    if (list && defaultValue) {
        if (!isColumnDefaultSupported(customField, dbEngine)) {
            // MySQL does not support defaults on TEXT fields, which is what "simple-json" uses
            // internally. See https://stackoverflow.com/q/3466872/772859
            Logger.warn(
                `MySQL does not support default values on list fields (${name}). No default will be set.`,
            );
            return undefined;
        }
        return JSON.stringify(defaultValue);
    }
    return type === 'datetime'
        ? formatDefaultDatetime(dbEngine, defaultValue, timestampColumnType)
        : defaultValue;
}

function assertLocaleFieldsNotSpecified(config: VendureConfig, entityName: keyof CustomFields) {
    const customFields = config.customFields && config.customFields[entityName];
    if (customFields) {
        for (const customField of customFields) {
            if (isLocalizedCustomFieldType(customField.type)) {
                Logger.error(
                    `Custom field "${customField.name}" on entity "${entityName}" cannot be of type "localeString" or "localeText". ` +
                        `This entity does not support localization.`,
                );
            }
        }
    }
}

/**
 * Registers the Store-scoped custom fields of an entity on its channel assignment entity
 * (e.g. `ProductStore` for `Product`), in a `customFields` embedded which is only added when
 * the entity has Store-scoped fields, so entities without any keep their schema unchanged.
 */
function registerStoreScopedCustomFields(config: VendureConfig, entityName: string) {
    const storeScoped = getStoreScopedCustomFields(config.customFields, entityName);
    if (!storeScoped.length) {
        return;
    }
    const [assignmentEntity, assignmentOptions] =
        Array.from(getChannelAssignmentEntities().entries()).find(
            ([, options]) => options.entity().name === entityName,
        ) ?? [];
    if (!assignmentEntity || !assignmentOptions) {
        // Reported by validateCustomFieldsConfig()
        return;
    }
    const metadataArgsStorage = getMetadataArgsStorage();
    let embedded = metadataArgsStorage.embeddeds.find(
        e => e.target === assignmentEntity && e.propertyName === 'customFields',
    );
    if (!embedded) {
        // Registration can run more than once in the same process (tests), so the embedded is
        // only added once.
        const className = `Custom${assignmentEntity.name}Fields`;
        const embeddedClass = { [className]: class {} }[className];
        Column(() => embeddedClass)(assignmentEntity.prototype, 'customFields');
        embedded = metadataArgsStorage.embeddeds.find(
            e => e.target === assignmentEntity && e.propertyName === 'customFields',
        );
    }
    const customFieldsClass = embedded?.type();
    if (customFieldsClass && typeof customFieldsClass !== 'string') {
        registerCustomFieldsForEntity(config, entityName, customFieldsClass as any, false, true);
    }
    // A `unique` Store-scoped field is unique within each Store (or Channel, for a Channel
    // assignment entity): the same value can be used in another one, so the unique index covers
    // the Store or Channel as well as the value. A table which also holds rows that are not
    // assignments, such as the Listings of Sellers, keys the index by the scope key of the columns
    // that tell them apart (`sellerScopeKey`), so a value of a Seller's row does not collide with
    // the shop's row in the same Store.
    const rowFilterScopeKeys = getScopeKeyColumns()
        .filter(
            c =>
                c.target === assignmentEntity &&
                c.sourceProperties.some(p => Object.keys(assignmentOptions.rowFilter ?? {}).includes(p)),
        )
        .map(c => c.propertyName);
    for (const field of storeScoped) {
        if (field.unique !== true || field.type === 'relation') {
            continue;
        }
        const columns = [
            getAssignmentScopeIdProperty(assignmentOptions),
            ...rowFilterScopeKeys,
            `customFields.${field.name}`,
        ];
        const alreadyRegistered = metadataArgsStorage.indices.some(
            index =>
                index.target === assignmentEntity &&
                Array.isArray(index.columns) &&
                index.columns.join() === columns.join(),
        );
        if (!alreadyRegistered) {
            Index(columns, { unique: true })(assignmentEntity);
        }
    }
}

/**
 * The values of Store-scoped custom fields are stored on the channel assignment row, not on the
 * entity. The TransactionalConnection sets them on `entity.customFields` when the entity is loaded
 * with a RequestContext (see `ChannelAssignmentService.applyChannelCustomFields()`). Otherwise,
 * reading `entity.customFields.<name>` would silently give `undefined`, so it throws an error which
 * says how to read the value instead.
 *
 * The getter is on the prototype of the entity's custom fields class, so it does not affect
 * spreading, `Object.keys()` or JSON serialization of the object, and writing the property still
 * stores the value on the object.
 */
function guardStoreScopedCustomFields(
    config: VendureConfig,
    entityName: string,
    customFieldsClass: Type<any>,
) {
    const storeScoped = getStoreScopedCustomFields(config.customFields, entityName);
    if (storeScoped.length && !Object.getOwnPropertyDescriptor(customFieldsClass.prototype, 'toJSON')) {
        // Serializers which read the getters of a class instance, such as the job queue's
        // (Job.ensureDataIsSerializable()), use toJSON() instead: the own values only
        Object.defineProperty(customFieldsClass.prototype, 'toJSON', {
            configurable: true,
            enumerable: false,
            value(this: object) {
                return { ...this };
            },
        });
    }
    for (const field of storeScoped) {
        const names =
            field.type === 'relation' && !field.list ? [field.name, `${field.name}Id`] : [field.name];
        for (const name of names) {
            if (Object.getOwnPropertyDescriptor(customFieldsClass.prototype, name)) {
                // Registration can run more than once in the same process (tests)
                continue;
            }
            Object.defineProperty(customFieldsClass.prototype, name, {
                configurable: true,
                enumerable: false,
                get() {
                    const variable = `${entityName.charAt(0).toLowerCase()}${entityName.slice(1)}`;
                    throw new Error(
                        `"${name}" is a Store-scoped custom field of ${entityName}, whose value is only set on ` +
                            'entities loaded with a RequestContext, e.g. with ' +
                            'TransactionalConnection.getRepository(ctx, ...) or an entity service. Load the ' +
                            `entity that way, or read the value with ${variable}.getChannelCustomFields(ctx).`,
                    );
                },
                set(value: unknown) {
                    Object.defineProperty(this, name, {
                        value,
                        writable: true,
                        enumerable: true,
                        configurable: true,
                    });
                },
            });
        }
    }
}

/**
 * Dynamically registers any custom fields with TypeORM. This function should be run at the bootstrap
 * stage of the app lifecycle, before the AppModule is initialized.
 */
export function registerCustomEntityFields(config: VendureConfig) {
    // In order to determine the classes used for the custom field embedded types, we need
    // to introspect the metadata args storage.
    const metadataArgsStorage = getMetadataArgsStorage();

    for (const [entityName, customFieldsConfig] of Object.entries(config.customFields ?? {})) {
        if (customFieldsConfig && customFieldsConfig.length) {
            const customFieldsMetadata = getCustomFieldsMetadata(entityName);
            const customFieldsClass = customFieldsMetadata.type();
            if (customFieldsClass && typeof customFieldsClass !== 'string') {
                registerCustomFieldsForEntity(config, entityName, customFieldsClass as any);
            }
            const translationsMetadata = metadataArgsStorage
                .filterRelations(customFieldsMetadata.target)
                .find(m => m.propertyName === TRANSLATIONS_RELATION_PROPERTY);
            if (translationsMetadata) {
                // This entity is translatable, which means that we should
                // also register any localized custom fields on the related
                // EntityTranslation entity. Resolve the target via the shared
                // helper so a bare-string or closure-returning-string relation
                // target (both legal, used to break circular imports) does not
                // throw `type is not a function` here — the same crash fixed in
                // getEntityNamesWithCustomFields().
                const translationEntityName = getRelationTargetName(translationsMetadata.type);
                if (translationEntityName != null) {
                    const customFieldsTranslationsMetadata = getCustomFieldsMetadata(translationEntityName);
                    const customFieldsTranslationClass = customFieldsTranslationsMetadata.type();
                    if (customFieldsTranslationClass && typeof customFieldsTranslationClass !== 'string') {
                        registerCustomFieldsForEntity(
                            config,
                            entityName,
                            customFieldsTranslationClass as any,
                            true,
                        );
                    }
                }
            } else {
                assertLocaleFieldsNotSpecified(config, entityName);
            }
            registerStoreScopedCustomFields(config, entityName);
            if (customFieldsClass && typeof customFieldsClass !== 'string') {
                guardStoreScopedCustomFields(config, entityName, customFieldsClass as Type<any>);
            }
        }
    }

    function getCustomFieldsMetadata(entity: Function | string): EmbeddedMetadataArgs {
        const entityName = typeof entity === 'string' ? entity : entity.name;
        const metadataArgs = metadataArgsStorage.embeddeds.find(item => {
            if (item.propertyName === 'customFields') {
                const targetName = typeof item.target === 'string' ? item.target : item.target.name;
                return targetName === entityName;
            }
        });

        if (!metadataArgs) {
            throw new Error(`Could not find embedded CustomFields property on entity "${entityName}"`);
        }
        return metadataArgs;
    }
}

import {
    CustomField,
    BooleanCustomFieldConfig as GraphQLBooleanCustomFieldConfig,
    BooleanStructFieldConfig as GraphQLBooleanStructFieldConfig,
    DateTimeCustomFieldConfig as GraphQLDateTimeCustomFieldConfig,
    DateTimeStructFieldConfig as GraphQLDateTimeStructFieldConfig,
    FloatCustomFieldConfig as GraphQLFloatCustomFieldConfig,
    FloatStructFieldConfig as GraphQLFloatStructFieldConfig,
    IntCustomFieldConfig as GraphQLIntCustomFieldConfig,
    IntStructFieldConfig as GraphQLIntStructFieldConfig,
    LocaleStringCustomFieldConfig as GraphQLLocaleStringCustomFieldConfig,
    LocaleTextCustomFieldConfig as GraphQLLocaleTextCustomFieldConfig,
    RelationCustomFieldConfig as GraphQLRelationCustomFieldConfig,
    StringCustomFieldConfig as GraphQLStringCustomFieldConfig,
    StringStructFieldConfig as GraphQLStringStructFieldConfig,
    StructCustomFieldConfig as GraphQLStructCustomFieldConfig,
    StructField as GraphQLStructField,
    TextCustomFieldConfig as GraphQLTextCustomFieldConfig,
    TextStructFieldConfig as GraphQLTextStructFieldConfig,
    LocalizedString,
    Permission,
} from '@vendure/common/lib/generated-types';
import {
    CustomFieldsObject,
    CustomFieldType,
    DefaultFormComponentId,
    StructFieldType,
    Type,
    UiComponentConfig,
} from '@vendure/common/lib/shared-types';
import { RelationOptions } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { Injector } from '../../common/injector';
import { VendureEntity } from '../../entity/base/base.entity';

/**
 * The suffix of every generated GraphQL input type that carries an entity's custom fields, e.g.
 * `UpdateProductCustomFieldsInput`. It is the single source of this naming convention, shared by the
 * schema generation (which produces these types) and the custom-field processing interceptor (which
 * discovers them). If this changes, both sides change together.
 */
export const CUSTOM_FIELDS_INPUT_TYPE_SUFFIX = 'CustomFieldsInput';

/**
 * @description
 * Returns `true` if the given custom field type is a localized type, i.e. one whose values are
 * stored on the entity's translation entity rather than on the entity itself.
 *
 * @docsCategory custom-fields
 * @since 3.7.4
 */
export function isLocalizedCustomFieldType(type: CustomFieldType | undefined): boolean {
    return type === 'localeString' || type === 'localeText';
}

/**
 * @description
 * Where the value of a custom field lives: `'global'` (one value for the entity) or `'store'` (a
 * separate value per Store). See the `scope` property of the custom field config.
 *
 * @docsCategory custom-fields
 * @since 4.0.0
 */
export type CustomFieldScope = 'global' | 'store';

/**
 * @description
 * Whether the custom field holds a separate value per Store (`scope: 'store'`).
 *
 * @docsCategory custom-fields
 * @since 4.0.0
 */
export function isStoreScopedCustomField(field: { scope?: CustomFieldScope }): boolean {
    return field.scope === 'store';
}

/**
 * @description
 * Returns the Store-scoped custom fields (`scope: 'store'`) of the given entity.
 *
 * @docsCategory custom-fields
 * @since 4.0.0
 */
export function getStoreScopedCustomFields(
    customFields: CustomFields | undefined,
    entityName: string,
): CustomFieldConfig[] {
    return (customFields?.[entityName as keyof CustomFields] ?? []).filter(isStoreScopedCustomField);
}

// prettier-ignore
export type DefaultValueType<T extends CustomFieldType | StructFieldType> =
    T extends 'string' | 'localeString' | 'text' | 'localeText' ? string :
    T extends 'int' | 'float' ? number :
    T extends 'boolean' ? boolean :
    T extends 'datetime' ? Date :
    T extends 'relation' ? any : never;

export type BaseTypedCustomFieldConfig<T extends CustomFieldType, C extends CustomField> = Omit<
    C,
    '__typename' | 'list' | 'requiresPermission' | 'deprecated' | 'scope'
> & {
    type: T;
    /**
     * @description
     * Whether the custom field is available via the Shop API.
     * @default true
     */
    public?: boolean;
    nullable?: boolean;
    unique?: boolean;
    /**
     * @description
     * Creates a database index for this custom field. Use this for custom fields
     * which are frequently used to filter or sort large data sets.
     *
     * Indexes are only supported for non-list, non-struct, non-secret fields. MySQL and
     * MariaDB also do not support indexes on `text` or `localeText` custom fields
     * because those values are stored as `longtext` without an index prefix length.
     * Invalid combinations are rejected during bootstrap.
     *
     * @since 3.8.0
     */
    index?: boolean;
    /**
     * @description
     * Where the value of the field lives:
     *
     * - `'global'`: one value for the entity, stored on the entity's own table.
     * - `'store'`: a separate value per {@link Store} ("Store-scoped"). Supported only on entities
     *   with a Store assignment entity (see `ChannelAssignment`), such as `Product`. Values are
     *   stored on each Store's assignment row (for example, `ProductStore` for a Product or the
     *   shop's `Listing` for a ProductVariant). The `customFields` API reads and writes the value
     *   for the active Store.
     *
     * - There is no fallback between Stores: each Store has its own value, which is never read
     *   from another Store.
     * - A `defaultValue` is the column default of the assignment row, as for an ordinary custom
     *   field, so each Store starts with it, except when an assignment copies existing values
     *   (see below). Without a `defaultValue`, an unset value reads as `null`.
     * - A global Product, ProductVariant, or Collection belongs to any Store whose `globalCatalog`
     *   is `ALL` without needing an assignment row. Setting a custom field value in such a Store
     *   creates an override row. Until then, the field reads as `defaultValue`. That override row
     *   persists; if the Store later switches `globalCatalog` to `SELECTED`, the entity remains
     *   listed in that Store.
     * - When the entity is assigned to another Store with `ChannelService.assignToChannels()`,
     *   the new Store starts with a copy of an existing assignment's values: from the active Store
     *   if assigned there, otherwise from the default Store, otherwise from any existing Store
     *   assignment. Later changes in one Store are not copied to other Stores.
     * - An entity which is not in the active Store reads `null`.
     * - Removing the entity from a Store deletes its values in that Store.
     *
     * In TypeScript code, declare their types on the entity's custom fields interface (e.g.
     * `CustomProductFields`), like other custom fields. When you load an entity through an entity
     * service or `TransactionalConnection.getRepository(ctx, ...)`, `entity.customFields` contains
     * the values for `ctx.store`. Saving the entity through that repository writes changes back to
     * `ctx.store`. To read another Store's values, relation fields, or the values of an entity
     * loaded without a RequestContext, use the entity's `getChannelCustomFields(ctx)`.
     *
     * A `unique` Store-scoped field is unique within each Store: the same value can be used in
     * different Stores.
     *
     * Not supported with the localized types (`localeString`, `localeText`).
     *
     * @since 4.0.0
     * @default 'global'
     */
    scope?: CustomFieldScope;
    /**
     * @description
     * If set to `true`, the value of this field is encrypted at rest using the configured
     * {@link EncryptionStrategy}, and is only returned in decrypted form via the API to users
     * permitted by the {@link SecretAccessStrategy} (by default, those with the `ReadSecret`
     * permission). Other users receive a redaction placeholder.
     *
     * Only supported on `string` and `text` fields, and cannot be combined with `unique` or an
     * explicit `length`.
     *
     * @since 3.8.0
     * @default false
     */
    secret?: boolean;
    /**
     * @description
     * The permission(s) required to read or write to this field.
     * If the user has at least one of these permissions, they will be
     * able to access the field.
     *
     * @since 2.2.0
     */
    requiresPermission?: Array<Permission | string> | Permission | string;
    /**
     * @description
     * Marks the custom field as deprecated. When set to `true` or a string,
     * the field will be marked as deprecated in the GraphQL schema.
     * If a string is provided, it will be used as the deprecation reason.
     *
     * @since 3.4.0
     */
    deprecated?: boolean | string;
    /**
     * @description
     * Configuration for the UI component used to render this custom field.
     *
     * The `dashboard` property can be set to `false` to hide this custom field
     * from the Dashboard (React admin UI). The field will be excluded from the
     * Dashboard's auto-generated queries, mutations, and form controls, but will
     * remain available in the Admin and Shop GraphQL APIs.
     *
     * This is useful for fields that are set programmatically by plugins and should
     * not be displayed to admin users.
     *
     * @example
     * ```ts
     * ui: { dashboard: false }
     * ```
     */
    ui?: UiComponentConfig<DefaultFormComponentId | string> | { dashboard?: boolean };
};

/**
 * @description
 * Configures a custom field on an entity in the {@link CustomFields} config object.
 *
 * @docsCategory custom-fields
 */
export type TypedCustomSingleFieldConfig<
    T extends CustomFieldType,
    C extends CustomField,
> = BaseTypedCustomFieldConfig<T, C> & {
    list?: false;
    defaultValue?: DefaultValueType<T>;
    validate?: (
        value: DefaultValueType<T>,
        injector: Injector,
        ctx: RequestContext,
    ) => string | LocalizedString[] | void | Promise<string | LocalizedString[] | void>;
};

export type TypedCustomListFieldConfig<
    T extends CustomFieldType,
    C extends CustomField,
> = BaseTypedCustomFieldConfig<T, C> & {
    list: true;
    defaultValue?: Array<DefaultValueType<T>>;
    validate?: (
        value: Array<DefaultValueType<T>>,
        injector: Injector,
        ctx: RequestContext,
    ) => string | LocalizedString[] | void | Promise<string | LocalizedString[] | void>;
};

export type TypedCustomFieldConfig<
    T extends CustomFieldType,
    C extends CustomField,
> = BaseTypedCustomFieldConfig<T, C> &
    (TypedCustomSingleFieldConfig<T, C> | TypedCustomListFieldConfig<T, C>);

// Type-safe custom field type definitions
export type StringCustomFieldConfig = TypedCustomFieldConfig<'string', GraphQLStringCustomFieldConfig>;
export type LocaleStringCustomFieldConfig = TypedCustomFieldConfig<
    'localeString',
    GraphQLLocaleStringCustomFieldConfig
>;
export type TextCustomFieldConfig = TypedCustomFieldConfig<'text', GraphQLTextCustomFieldConfig>;
export type LocaleTextCustomFieldConfig = TypedCustomFieldConfig<
    'localeText',
    GraphQLLocaleTextCustomFieldConfig
>;
export type IntCustomFieldConfig = TypedCustomFieldConfig<'int', GraphQLIntCustomFieldConfig>;
export type FloatCustomFieldConfig = TypedCustomFieldConfig<'float', GraphQLFloatCustomFieldConfig>;
export type BooleanCustomFieldConfig = TypedCustomFieldConfig<'boolean', GraphQLBooleanCustomFieldConfig>;
export type DateTimeCustomFieldConfig = TypedCustomFieldConfig<'datetime', GraphQLDateTimeCustomFieldConfig>;
export type RelationCustomFieldConfig = TypedCustomFieldConfig<
    'relation',
    Omit<GraphQLRelationCustomFieldConfig, 'entity' | 'scalarFields'>
> & {
    entity: Type<VendureEntity>;
    graphQLType?: string;
    inverseSide?: string | ((object: any) => any);
    /**
     * @description
     * The TypeORM [cascade options](https://typeorm.io/docs/relations/relations#cascade-options) for the relation.
     * Cascaded operations act on the related entity when the owning entity is saved or removed.
     *
     * @since 3.7.0
     */
    cascade?: RelationOptions['cascade'];
    /**
     * @description
     * The foreign key `ON DELETE` action for the relation. If not set, the database default (`NO ACTION`) applies.
     *
     * @since 3.7.0
     */
    onDelete?: RelationOptions['onDelete'];
    /**
     * @description
     * The foreign key `ON UPDATE` action for the relation. If not set, the database default (`NO ACTION`) applies.
     *
     * @since 3.7.0
     */
    onUpdate?: RelationOptions['onUpdate'];
    /**
     * @description
     * Whether the relation is always loaded together with the owning entity.
     *
     * Not allowed on a relation to the entity the field is defined on, such as a Product field
     * pointing at Product: TypeORM would follow it without end, so config validation rejects it at
     * startup. A longer cycle of eager relations, such as A → B → A, is not detected.
     */
    eager?: RelationOptions['eager'];
};

// Struct field definitions
export type BaseTypedStructFieldConfig<T extends StructFieldType, C extends GraphQLStructField> = Omit<
    C,
    '__typename' | 'list'
> & {
    type: T;
    ui?: UiComponentConfig<DefaultFormComponentId | string>;
};
export type TypedStructSingleFieldConfig<
    T extends StructFieldType,
    C extends GraphQLStructField,
> = BaseTypedStructFieldConfig<T, C> & {
    list?: false;
    validate?: (
        value: DefaultValueType<T>,
        injector: Injector,
        ctx: RequestContext,
    ) => string | LocalizedString[] | void | Promise<string | LocalizedString[] | void>;
};

export type TypedStructListFieldConfig<
    T extends StructFieldType,
    C extends GraphQLStructField,
> = BaseTypedStructFieldConfig<T, C> & {
    list: true;
    validate?: (
        value: Array<DefaultValueType<T>>,
        injector: Injector,
        ctx: RequestContext,
    ) => string | LocalizedString[] | void | Promise<string | LocalizedString[] | void>;
};

export type TypedStructFieldConfig<
    T extends StructFieldType,
    C extends GraphQLStructField,
> = BaseTypedStructFieldConfig<T, C> &
    (TypedStructSingleFieldConfig<T, C> | TypedStructListFieldConfig<T, C>);

export type StringStructFieldConfig = TypedStructFieldConfig<'string', GraphQLStringStructFieldConfig>;
export type TextStructFieldConfig = TypedStructFieldConfig<'text', GraphQLTextStructFieldConfig>;
export type IntStructFieldConfig = TypedStructFieldConfig<'int', GraphQLIntStructFieldConfig>;
export type FloatStructFieldConfig = TypedStructFieldConfig<'float', GraphQLFloatStructFieldConfig>;
export type BooleanStructFieldConfig = TypedStructFieldConfig<'boolean', GraphQLBooleanStructFieldConfig>;
export type DateTimeStructFieldConfig = TypedStructFieldConfig<'datetime', GraphQLDateTimeStructFieldConfig>;

/**
 * @description
 * Configures an individual field of a "struct" custom field. The individual fields share
 * the same API as the top-level custom fields, with the exception that they do not support the
 * `readonly`, `internal`, `nullable`, `unique` and `requiresPermission` options.
 *
 * @example
 * ```ts
 * const customFields: CustomFields = {
 *   Product: [
 *     {
 *       name: 'specifications',
 *       type: 'struct',
 *       fields: [
 *         { name: 'processor', type: 'string' },
 *         { name: 'ram', type: 'string' },
 *         { name: 'screenSize', type: 'float' },
 *       ],
 *     },
 *   ],
 * };
 * ```
 *
 *
 * @docsCategory custom-fields
 * @since 3.1.0
 */
export type StructFieldConfig =
    | StringStructFieldConfig
    | TextStructFieldConfig
    | IntStructFieldConfig
    | FloatStructFieldConfig
    | BooleanStructFieldConfig
    | DateTimeStructFieldConfig;

/**
 * @description
 * Configures a "struct" custom field.
 *
 * @docsCategory custom-fields
 * @since 3.1.0
 */
export type StructCustomFieldConfig = TypedCustomFieldConfig<
    'struct',
    Omit<GraphQLStructCustomFieldConfig, 'fields'>
> & {
    fields: StructFieldConfig[];
};

/**
 * @description
 * An object used to configure a custom field.
 *
 * @docsCategory custom-fields
 */
export type CustomFieldConfig =
    | StringCustomFieldConfig
    | LocaleStringCustomFieldConfig
    | TextCustomFieldConfig
    | LocaleTextCustomFieldConfig
    | IntCustomFieldConfig
    | FloatCustomFieldConfig
    | BooleanCustomFieldConfig
    | DateTimeCustomFieldConfig
    | RelationCustomFieldConfig
    | StructCustomFieldConfig;

/**
 * @description
 * Most entities can have additional fields added to them by defining an array of {@link CustomFieldConfig}
 * objects on against the corresponding key.
 *
 * @example
 * ```ts
 * bootstrap({
 *     // ...
 *     customFields: {
 *         Product: [
 *             { name: 'infoUrl', type: 'string' },
 *             { name: 'downloadable', type: 'boolean', defaultValue: false },
 *             { name: 'shortName', type: 'localeString' },
 *         ],
 *         User: [
 *             { name: 'socialLoginToken', type: 'string', public: false },
 *         ],
 *     },
 * })
 * ```
 *
 * @docsCategory custom-fields
 */
export type CustomFields = {
    Address?: CustomFieldConfig[];
    Administrator?: CustomFieldConfig[];
    ApiKey?: CustomFieldConfig[];
    Asset?: CustomFieldConfig[];
    Channel?: CustomFieldConfig[];
    Collection?: CustomFieldConfig[];
    Customer?: CustomFieldConfig[];
    CustomerGroup?: CustomFieldConfig[];
    Facet?: CustomFieldConfig[];
    FacetValue?: CustomFieldConfig[];
    Fulfillment?: CustomFieldConfig[];
    GlobalSettings?: CustomFieldConfig[];
    HistoryEntry?: CustomFieldConfig[];
    Listing?: CustomFieldConfig[];
    Market?: CustomFieldConfig[];
    Order?: CustomFieldConfig[];
    OrderLine?: CustomFieldConfig[];
    Payment?: CustomFieldConfig[];
    PaymentMethod?: CustomFieldConfig[];
    PriceList?: CustomFieldConfig[];
    PriceListEntry?: CustomFieldConfig[];
    Product?: CustomFieldConfig[];
    ProductOption?: CustomFieldConfig[];
    ProductOptionGroup?: CustomFieldConfig[];
    ProductVariant?: CustomFieldConfig[];
    Promotion?: CustomFieldConfig[];
    Refund?: CustomFieldConfig[];
    Region?: CustomFieldConfig[];
    Role?: CustomFieldConfig[];
    SalesChannel?: CustomFieldConfig[];
    Seller?: CustomFieldConfig[];
    Session?: CustomFieldConfig[];
    ShippingLine?: CustomFieldConfig[];
    ShippingMethod?: CustomFieldConfig[];
    StockLevel?: CustomFieldConfig[];
    StockLocation?: CustomFieldConfig[];
    StockMovement?: CustomFieldConfig[];
    Store?: CustomFieldConfig[];
    TaxCategory?: CustomFieldConfig[];
    TaxRate?: CustomFieldConfig[];
    User?: CustomFieldConfig[];
    Zone?: CustomFieldConfig[];
} & { [entity: string]: CustomFieldConfig[] };

/**
 * This interface should be implemented by any entity which can be extended
 * with custom fields.
 */
export interface HasCustomFields {
    customFields: CustomFieldsObject;
}

/**
 * Returns true for non-list relation custom fields, i.e. those which also expose a
 * `<name>Id` property on the entity and in the GraphQL APIs.
 */
export function isNonListRelationCustomField(config: CustomFieldConfig): config is RelationCustomFieldConfig {
    return config.type === 'relation' && config.list !== true;
}

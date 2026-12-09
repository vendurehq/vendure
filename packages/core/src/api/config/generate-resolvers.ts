import { IFieldResolver, IResolvers } from '@graphql-tools/utils';
import { StockMovementType } from '@vendure/common/lib/generated-types';
import { REDACTED_SECRET_PLACEHOLDER } from '@vendure/common/lib/shared-constants';
import { GraphQLSchema } from 'graphql';
import { GraphQLDateTime, GraphQLJSON } from 'graphql-scalars';

import { InternalServerError } from '../../common/error/errors';
import {
    adminErrorOperationTypeResolvers,
    ErrorResult,
} from '../../common/error/generated-graphql-admin-errors';
import { shopErrorOperationTypeResolvers } from '../../common/error/generated-graphql-shop-errors';
import { Translatable } from '../../common/types/locale-types';
import { ConfigService } from '../../config/config.service';
import {
    CustomFieldConfig,
    isStoreScopedCustomField,
    RelationCustomFieldConfig,
    StructCustomFieldConfig,
} from '../../config/custom-field/custom-field-types';
import { Logger } from '../../config/logger/vendure-logger';
import { Region } from '../../entity/region/region.entity';
import { getPluginAPIExtensions } from '../../plugin/plugin-metadata';
import { ChannelAssignmentService } from '../../service/helpers/channel-assignment/channel-assignment.service';
import { CustomFieldRelationResolverService } from '../common/custom-field-relation-resolver.service';
import { ApiType } from '../common/get-api-type';
import { internal_getRequestContext } from '../common/request-context';
import { userHasPermissionsOnCustomField } from '../common/user-has-permissions-on-custom-field';

import { getCustomFieldsConfigWithoutInterfaces } from './get-custom-fields-config-without-interfaces';
import { GraphQLMoney } from './money-scalar';

/**
 * @description
 * Generates additional resolvers required for things like resolution of union types,
 * custom scalars and "relation"-type custom fields.
 */
export async function generateResolvers(
    configService: ConfigService,
    customFieldRelationResolverService: CustomFieldRelationResolverService,
    channelAssignmentService: ChannelAssignmentService,
    apiType: ApiType,
    schema: GraphQLSchema,
) {
    // Prevent `Type "Node" is missing a "resolveType" resolver.` warnings.
    // See https://github.com/apollographql/apollo-server/issues/1075
    const dummyResolveType = {
        __resolveType() {
            return null;
        },
    };

    const stockMovementResolveType = {
        __resolveType(value: any) {
            switch (value.type) {
                case StockMovementType.ADJUSTMENT:
                    return 'StockAdjustment';
                case StockMovementType.ALLOCATION:
                    return 'Allocation';
                case StockMovementType.SALE:
                    return 'Sale';
                case StockMovementType.CANCELLATION:
                    return 'Cancellation';
                case StockMovementType.RETURN:
                    return 'Return';
                case StockMovementType.RELEASE:
                    return 'Release';
            }
        },
    };

    const regionResolveType = {
        __resolveType(value: Region) {
            switch (value.type) {
                case 'country':
                    return 'Country';
                case 'province':
                    return 'Province';
                default: {
                    throw new InternalServerError(`No __resolveType defined for Region type "${value.type}"`);
                }
            }
        },
    };

    const customFieldsConfigResolveType = {
        __resolveType(value: any) {
            switch (value.type) {
                case 'string':
                    return 'StringCustomFieldConfig';
                case 'localeString':
                    return 'LocaleStringCustomFieldConfig';
                case 'text':
                    return 'TextCustomFieldConfig';
                case 'localeText':
                    return 'LocaleTextCustomFieldConfig';
                case 'int':
                    return 'IntCustomFieldConfig';
                case 'float':
                    return 'FloatCustomFieldConfig';
                case 'boolean':
                    return 'BooleanCustomFieldConfig';
                case 'datetime':
                    return 'DateTimeCustomFieldConfig';
                case 'relation':
                    return 'RelationCustomFieldConfig';
                case 'struct':
                    return 'StructCustomFieldConfig';
            }
        },
    };

    const structFieldConfigResolveType = {
        __resolveType(value: any) {
            switch (value.type) {
                case 'string':
                    return 'StringStructFieldConfig';
                case 'text':
                    return 'TextStructFieldConfig';
                case 'int':
                    return 'IntStructFieldConfig';
                case 'float':
                    return 'FloatStructFieldConfig';
                case 'boolean':
                    return 'BooleanStructFieldConfig';
                case 'datetime':
                    return 'DateTimeStructFieldConfig';
            }
        },
    };

    // @ts-ignore
    const { default: GraphQLUpload } = await import('graphql-upload/GraphQLUpload.mjs');

    const commonResolvers = {
        JSON: GraphQLJSON,
        DateTime: GraphQLDateTime,
        Money: GraphQLMoney,
        Node: dummyResolveType,
        PaginatedList: dummyResolveType,
        Upload: GraphQLUpload || dummyResolveType,
        SearchResultPrice: {
            __resolveType(value: any) {
                return value.hasOwnProperty('value') ? 'SinglePrice' : 'PriceRange';
            },
        },
        CustomFieldConfig: customFieldsConfigResolveType,
        CustomField: customFieldsConfigResolveType,
        StructFieldConfig: structFieldConfigResolveType,
        ErrorResult: {
            __resolveType(value: ErrorResult) {
                return value.__typename;
            },
        },
        Region: regionResolveType,
        PriceAdjustment: {
            __resolveType: priceAdjustmentResolveType,
        },
        // The Order stores the status in lowercase
        OrderPricingStatus: {
            ESTIMATE: 'estimate',
            FINAL: 'final',
        },
    };

    const customFieldResolvers = generateCustomFieldResolvers(
        configService,
        customFieldRelationResolverService,
        channelAssignmentService,
        schema,
    );

    const adminResolvers = {
        StockMovementItem: stockMovementResolveType,
        StockMovement: stockMovementResolveType,
        ...adminErrorOperationTypeResolvers,
        ...customFieldResolvers.adminResolvers,
    };

    const shopResolvers = {
        ...shopErrorOperationTypeResolvers,
        ...customFieldResolvers.shopResolvers,
    };

    const resolvers =
        apiType === 'admin'
            ? { ...commonResolvers, ...adminResolvers, ...getCustomScalars(configService, 'admin') }
            : { ...commonResolvers, ...shopResolvers, ...getCustomScalars(configService, 'shop') };
    return resolvers;
}

/**
 * @description
 * Based on the CustomFields config, this function dynamically creates resolver functions to handle
 * the resolution of more complex custom field types:
 *
 * - `relation` type custom fields: These are resolved by querying the database for the related entity.
 * - `struct` type custom fields: These are resolved by iterating over the fields of the struct and
 *   resolving each field individually.
 *
 * This function also performs additional checks to ensure that only users with the correct permissions
 * are able to access custom fields, and that custom field data is not being leaked via the JSON type.
 */
function generateCustomFieldResolvers(
    configService: ConfigService,
    customFieldRelationResolverService: CustomFieldRelationResolverService,
    channelAssignmentService: ChannelAssignmentService,
    schema: GraphQLSchema,
) {
    const ENTITY_ID_KEY = '__entityId__';
    const ENTITY_KEY = '__entity__';
    const adminResolvers: IResolvers = {};
    const shopResolvers: IResolvers = {};

    const customFieldsConfig = getCustomFieldsConfigWithoutInterfaces(configService.customFields, schema);
    for (const [entityName, customFields] of customFieldsConfig) {
        if (!schema.getType(entityName)) {
            continue;
        }
        const customFieldTypeName = `${entityName}CustomFields`;

        // Some types are not exposed in the Shop API and therefore defining resolvers
        // for them would lead to an Apollo error on bootstrap.
        const excludeFromShopApi = ['GlobalSettings'].includes(entityName);

        // The custom field values which an API exposes. A field resolver cannot hide a value when
        // `customFields` has the `JSON` type (an entity whose custom fields are all hidden from the
        // API), so the result only holds these keys. An entity with no configured custom fields
        // passes its `customFields` through: a plugin entity may declare its own.
        const exposedKeys = (fields: CustomFieldConfig[]) =>
            customFields.length === 0
                ? undefined
                : fields.flatMap(f =>
                      isRelationalType(f) && f.list !== true ? [f.name, `${f.name}Id`] : [f.name],
                  );
        const adminKeys = exposedKeys(customFields.filter(f => f.internal !== true));
        const shopKeys = exposedKeys(customFields.filter(f => f.internal !== true && f.public !== false));

        // In order to resolve the relations in the CustomFields type, we need
        // access to the entity id. Therefore, we attach it to the resolved value
        // so that it is available to the `relationResolver` below.
        // Store-scoped custom fields are stored on the entity's assignment row, so their values
        // for the active Store are merged in. Relation fields resolve via relationResolver.
        // Including the `<name>Id` of single relations, which relationResolver resolves the relation of
        const storeScopedFieldNames = customFields
            .filter(isStoreScopedCustomField)
            .flatMap(f => (isRelationalType(f) ? (f.list ? [] : [`${f.name}Id`]) : [f.name]));
        const resolveCustomFields = (
            keys: string[] | undefined,
            source: any,
            storeScopedValues?: Record<string, unknown>,
        ) => {
            // A spread copies only own values, never the throwing getters which Store-scoped names
            // have on an entity's customFields (see guardStoreScopedCustomFields)
            const values: Record<string, unknown> = { ...source.customFields, ...storeScopedValues };
            const result: Record<string, unknown> = keys ? {} : values;
            for (const key of keys ?? []) {
                if (Object.prototype.hasOwnProperty.call(values, key)) {
                    result[key] = values[key];
                }
            }
            // Both keys are internal. They are non-enumerable, so field resolvers can read them
            // but the `JSON` scalar leaves them out of the response.
            Object.defineProperty(result, ENTITY_ID_KEY, { value: source.id, enumerable: false });
            // Retain the owning entity so that field resolvers (e.g. secret-field redaction) can
            // pass the real VendureEntity to strategies, rather than this customFields wrapper.
            Object.defineProperty(result, ENTITY_KEY, { value: source, enumerable: false });
            return result;
        };
        // Only types with Store-scoped fields need an async resolver. An entity loaded with a
        // RequestContext already has their values on its customFields (see
        // ChannelAssignmentService.applyChannelCustomFields()), so they are only read otherwise.
        const hasStoreScopedValues = (source: any) =>
            source.customFields != null &&
            storeScopedFieldNames.every(name =>
                Object.prototype.hasOwnProperty.call(source.customFields, name),
            );
        const customFieldResolver = (keys: string[] | undefined): IFieldResolver<any, any> =>
            storeScopedFieldNames.length
                ? async (source: any, args: any, context: any) =>
                      hasStoreScopedValues(source)
                          ? resolveCustomFields(keys, source)
                          : resolveCustomFields(
                                keys,
                                source,
                                await channelAssignmentService.getCustomFieldValues(
                                    internal_getRequestContext(context.req),
                                    entityName,
                                    // The entity, so that a row loaded with it is reused
                                    source,
                                    storeScopedFieldNames,
                                ),
                            )
                : (source: any) => resolveCustomFields(keys, source);
        adminResolvers[entityName] = { customFields: customFieldResolver(adminKeys) };
        if (!excludeFromShopApi) {
            const shopResolverObject = { customFields: customFieldResolver(shopKeys) };
            shopResolvers[entityName] = shopResolverObject;
            if (entityName === 'ShippingMethod') {
                shopResolvers.ShippingMethodQuote = shopResolverObject;
            }
            if (entityName === 'PaymentMethod') {
                shopResolvers.PaymentMethodQuote = shopResolverObject;
            }
        }
        for (const fieldDef of customFields) {
            if (fieldDef.internal === true) {
                // Do not create any resolvers for internal relations
                continue;
            }
            let resolver: IFieldResolver<any, any>;
            if (isRelationalType(fieldDef)) {
                resolver = async (source: any, args: any, context: any) => {
                    const ctx = internal_getRequestContext(context.req);
                    if (!userHasPermissionsOnCustomField(ctx, fieldDef)) {
                        return null;
                    }
                    const eagerEntity = source[fieldDef.name];
                    // If the relation was loaded with the entity (eager, or joined by the query), reuse it and
                    // translate it. The load applied no Channel, soft-deletion or `enabled` filter, so the
                    // value is first filtered to what the caller may see.
                    if (eagerEntity != null) {
                        try {
                            return await customFieldRelationResolverService.translateEntity(
                                ctx,
                                await customFieldRelationResolverService.filterPreloadedValue(
                                    ctx,
                                    fieldDef,
                                    eagerEntity,
                                    entityName,
                                ),
                                fieldDef,
                            );
                        } catch (e: any) {
                            Logger.debug(
                                `Error resolving eager-loaded custom field entity relation "${entityName}.${fieldDef.name}": ${e.message as string}`,
                            );
                        }
                    }
                    const entityId = source[ENTITY_ID_KEY];
                    return customFieldRelationResolverService.resolveRelation({
                        ctx,
                        fieldDef,
                        entityName,
                        entityId,
                    });
                };
            } else if (isStructType(fieldDef)) {
                resolver = async (source: any) => {
                    const fields = fieldDef.fields;
                    function buildStructObject(valueFromDb: any) {
                        const result: Record<string, any> = {};
                        for (const structField of fields) {
                            const value = valueFromDb?.[structField.name];
                            if (structField.list === true) {
                                const valueArray = Array.isArray(value) ? value : value ? [value] : [];
                                result[structField.name] = valueArray;
                            } else {
                                result[structField.name] = value ?? null;
                            }
                        }
                        return result;
                    }
                    if (fieldDef.list === true) {
                        const structArray = Array.isArray(source[fieldDef.name])
                            ? source[fieldDef.name]
                            : source[fieldDef.name]
                              ? [source[fieldDef.name]]
                              : [];
                        source[fieldDef.name] = structArray.map(buildStructObject);
                    } else {
                        source[fieldDef.name] = buildStructObject(source[fieldDef.name]);
                    }

                    return source[fieldDef.name];
                };
                adminResolvers[customFieldTypeName] = {
                    ...adminResolvers[customFieldTypeName],
                    [fieldDef.name]: resolver,
                } as any;

                if (fieldDef.public !== false && !excludeFromShopApi) {
                    shopResolvers[customFieldTypeName] = {
                        ...shopResolvers[customFieldTypeName],
                        [fieldDef.name]: resolver,
                    } as any;
                }
            } else {
                resolver = async (source: any, args: any, context: any) => {
                    const ctx = internal_getRequestContext(context.req);
                    if (!userHasPermissionsOnCustomField(ctx, fieldDef)) {
                        return null;
                    }
                    const value = source[fieldDef.name];
                    if (fieldDef.secret === true && value != null) {
                        const secretAccessStrategy = configService.systemOptions.secretAccessStrategy;
                        const canReveal = secretAccessStrategy
                            ? await secretAccessStrategy.canAccessSecret(ctx, {
                                  kind: 'customField',
                                  entityType: entityName,
                                  fieldName: fieldDef.name,
                                  entity: source[ENTITY_KEY],
                              })
                            : false;
                        return canReveal ? value : REDACTED_SECRET_PLACEHOLDER;
                    }
                    return value;
                };
            }

            adminResolvers[customFieldTypeName] = {
                ...adminResolvers[customFieldTypeName],
                [fieldDef.name]: resolver,
            } as any;

            if (fieldDef.public !== false && !excludeFromShopApi) {
                shopResolvers[customFieldTypeName] = {
                    ...shopResolvers[customFieldTypeName],
                    [fieldDef.name]: resolver,
                } as any;
            }

            if (isRelationalType(fieldDef) && fieldDef.list !== true) {
                // Non-list relation custom fields also expose a `<name>Id` field, which is
                // subject to the same permissions as the relation field itself.
                const idResolver: IFieldResolver<any, any> = (source: any, args: any, context: any) => {
                    const ctx = internal_getRequestContext(context.req);
                    if (!userHasPermissionsOnCustomField(ctx, fieldDef)) {
                        return null;
                    }
                    return source[`${fieldDef.name}Id`];
                };
                adminResolvers[customFieldTypeName] = {
                    ...adminResolvers[customFieldTypeName],
                    [`${fieldDef.name}Id`]: idResolver,
                } as any;
                if (fieldDef.public !== false && !excludeFromShopApi) {
                    shopResolvers[customFieldTypeName] = {
                        ...shopResolvers[customFieldTypeName],
                        [`${fieldDef.name}Id`]: idResolver,
                    } as any;
                }
            }
        }
        const allCustomFieldsAreNonPublic =
            customFields.length && customFields.every(f => f.public === false || f.internal === true);
        if (allCustomFieldsAreNonPublic) {
            // When an entity has only non-public custom fields, the GraphQL type used for the
            // customFields field is `JSON`. This type will simply return the full object, which
            // will cause a leak of private data unless we force a `null` return value in the case
            // that there are no public fields.
            // See https://github.com/vendurehq/vendure/issues/3049
            shopResolvers[entityName] = { customFields: () => null };
        }
    }
    return { adminResolvers, shopResolvers };
}

function getCustomScalars(configService: ConfigService, apiType: 'admin' | 'shop') {
    return getPluginAPIExtensions(configService.plugins, apiType)
        .map(e => (typeof e.scalars === 'function' ? e.scalars() : (e.scalars ?? {})))
        .reduce(
            (all, scalarMap) => ({
                ...all,
                ...scalarMap,
            }),
            {},
        );
}

function isRelationalType(input: CustomFieldConfig): input is RelationCustomFieldConfig {
    return input.type === 'relation';
}

function isStructType(input: CustomFieldConfig): input is StructCustomFieldConfig {
    return input.type === 'struct';
}

function isTranslatable(input: unknown): input is Translatable {
    return typeof input === 'object' && input != null && input.hasOwnProperty('translations');
}

/**
 * Resolves a PriceAdjustment: a Discount has an AdjustmentType, a Charge doesn't.
 */
export function priceAdjustmentResolveType(value: { type?: unknown }): 'Discount' | 'Charge' {
    return value.type != null ? 'Discount' : 'Charge';
}

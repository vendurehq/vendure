import { Args, Info, Mutation, Query, ResolveField, Resolver } from '@nestjs/graphql';
import {
    EntityCustomFields,
    CustomFieldConfig as GraphQLCustomFieldConfig,
    CustomFields as GraphQLCustomFields,
    PermissionScope as GraphQLPermissionScope,
    RelationCustomFieldConfig as GraphQLRelationCustomFieldConfig,
    StructCustomFieldConfig as GraphQLStructCustomFieldConfig,
    MutationUpdateGlobalSettingsArgs,
    Permission,
    ServerConfig,
    UpdateGlobalSettingsResult,
} from '@vendure/common/lib/generated-types';
import { notNullOrUndefined } from '@vendure/common/lib/shared-utils';
import {
    GraphQLOutputType,
    GraphQLResolveInfo,
    isEnumType,
    isInterfaceType,
    isListType,
    isNonNullType,
    isObjectType,
    isScalarType,
} from 'graphql';

import { getAllPermissionsMetadata } from '../../../common/constants';
import { ErrorResultUnion } from '../../../common/error/error-result';
import { ChannelDefaultLanguageError } from '../../../common/error/generated-graphql-admin-errors';
import { PermissionScope } from '../../../common/permission-definition';
import { ConfigService } from '../../../config/config.service';
import {
    CustomFieldConfig,
    CustomFields,
    RelationCustomFieldConfig,
    StructCustomFieldConfig,
} from '../../../config/custom-field/custom-field-types';
import { getMoneyPrecision } from '../../../config/entity/money-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { GlobalSettings } from '../../../entity/global-settings/global-settings.entity';
import { Market } from '../../../entity/market/market.entity';
import { Store } from '../../../entity/store/store.entity';
import { CustomerPoolService } from '../../../service/services/customer-pool.service';
import { GlobalSettingsService } from '../../../service/services/global-settings.service';
import { OrderService } from '../../../service/services/order.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

const graphQLScopes = {
    global: GraphQLPermissionScope.GLOBAL,
    store: GraphQLPermissionScope.STORE,
    seller: GraphQLPermissionScope.SELLER,
} satisfies Record<PermissionScope, GraphQLPermissionScope>;

@Resolver('GlobalSettings')
export class GlobalSettingsResolver {
    constructor(
        private configService: ConfigService,
        private globalSettingsService: GlobalSettingsService,
        private connection: TransactionalConnection,
        private orderService: OrderService,
        private customerPoolService: CustomerPoolService,
    ) {}

    @Query()
    @Allow(Permission.Authenticated)
    async globalSettings(@Ctx() ctx: RequestContext) {
        return this.globalSettingsService.getSettings(ctx);
    }

    /**
     * Exposes a subset of the VendureConfig which may be of use to clients.
     */
    @ResolveField()
    async serverConfig(@Ctx() ctx: RequestContext, @Info() info: GraphQLResolveInfo): Promise<ServerConfig> {
        const permissions = getAllPermissionsMetadata(this.configService.authOptions.customPermissions)
            .filter(p => !p.internal)
            .map(p => ({ ...p, scopes: p.scopes.map(scope => graphQLScopes[scope]) }));
        return {
            customFieldConfig: this.generateCustomFieldConfig(info),
            entityCustomFields: this.generateEntityCustomFieldConfig(info),
            orderProcess: this.orderService.getOrderProcessStates(),
            permittedAssetTypes: this.configService.assetOptions.permittedFileTypes,
            permissions,
            moneyStrategyPrecision: getMoneyPrecision(this.configService.entityOptions.moneyStrategy),
            customerPoolCount: await this.customerPoolService.count(ctx),
        };
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateSettings, Permission.UpdateGlobalSettings)
    async updateGlobalSettings(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationUpdateGlobalSettingsArgs,
    ): Promise<ErrorResultUnion<UpdateGlobalSettingsResult, GlobalSettings>> {
        // This validation is performed here in the resolver rather than at the service
        // layer to avoid a circular dependency with Store/Market services
        const { availableLanguages } = args.input;
        if (availableLanguages) {
            const [stores, markets] = await Promise.all([
                this.connection.getRepository(ctx, Store).find(),
                this.connection.getRepository(ctx, Market).find(),
            ]);
            const unavailableDefaults = [
                ...stores.filter(s => !availableLanguages.includes(s.defaultLanguageCode)),
                ...markets.filter(
                    m =>
                        !availableLanguages.includes(m.defaultLanguageCode) &&
                        !stores.some(
                            s =>
                                s.code === m.code && s.defaultLanguageCode === m.defaultLanguageCode,
                        ),
                ),
            ];
            if (unavailableDefaults.length) {
                return new ChannelDefaultLanguageError({
                    language: unavailableDefaults.map(c => c.defaultLanguageCode).join(', '),
                    channelCode: unavailableDefaults.map(c => c.code).join(', '),
                });
            }
        }
        return this.globalSettingsService.updateSettings(ctx, args.input);
    }

    // TODO: Remove in v3
    private generateCustomFieldConfig(info: GraphQLResolveInfo): GraphQLCustomFields {
        const exposedCustomFieldConfig: CustomFields = {};
        for (const [entityType, customFields] of Object.entries(this.configService.customFields)) {
            exposedCustomFieldConfig[entityType as keyof CustomFields] = customFields
                // Do not expose custom fields marked as "internal".
                ?.filter(c => !c.internal)
                .map(c => ({ ...c, list: !!c.list as any, scope: c.scope ?? 'global' }))
                .map((c: any) => {
                    // In the VendureConfig, the relation entity is specified
                    // as the class, but the GraphQL API exposes it as a string.
                    if (c.type === 'relation') {
                        c.entity = c.entity.name;
                        c.scalarFields = this.getScalarFieldsOfType(info, c.graphQLType || c.entity);
                    }
                    if (c.type === 'struct') {
                        c.fields = c.fields.map((f: any) => ({ ...f, list: !!f.list }));
                    }
                    return c;
                });
        }

        return exposedCustomFieldConfig as unknown as GraphQLCustomFields;
    }

    private generateEntityCustomFieldConfig(info: GraphQLResolveInfo): EntityCustomFields[] {
        return Object.entries(this.configService.customFields)
            .map(([entityType, customFields]) => {
                if (!customFields || !customFields.length) {
                    return;
                }
                const customFieldsConfig = customFields
                    // Do not expose custom fields marked as "internal" or hidden from the dashboard.
                    .filter(c => !c.internal && (c as any).ui?.dashboard !== false)
                    .map(c => ({ ...c, list: !!c.list as any, scope: c.scope ?? 'global' }))
                    .map(c => {
                        const { requiresPermission, deprecated } = c;
                        const result: any = { ...c };
                        result.requiresPermission = Array.isArray(requiresPermission)
                            ? requiresPermission
                            : !!requiresPermission
                              ? [requiresPermission]
                              : [];

                        // Handle deprecation
                        if (deprecated !== undefined) {
                            result.deprecated = !!deprecated;
                            result.deprecationReason =
                                typeof deprecated === 'string' ? deprecated : undefined;
                        } else {
                            result.deprecated = false;
                            result.deprecationReason = undefined;
                        }
                        return result;
                    })
                    .map(c => {
                        // In the VendureConfig, the relation entity is specified
                        // as the class, but the GraphQL API exposes it as a string.
                        const customFieldConfig: GraphQLCustomFieldConfig = { ...c };
                        if (this.isRelationGraphQLType(customFieldConfig) && this.isRelationConfigType(c)) {
                            customFieldConfig.entity = c.entity.name;
                            customFieldConfig.scalarFields = this.getScalarFieldsOfType(
                                info,
                                c.graphQLType || c.entity.name,
                            );
                        }
                        if (this.isStructGraphQLType(customFieldConfig) && this.isStructConfigType(c)) {
                            customFieldConfig.fields = c.fields.map(f => ({ ...f, list: !!f.list as any }));
                        }
                        return customFieldConfig;
                    });
                if (!customFieldsConfig.length) {
                    // All custom fields were filtered out (e.g. all marked as internal
                    // or hidden from the dashboard), so skip this entity entirely.
                    return;
                }
                return { entityName: entityType, customFields: customFieldsConfig };
            })
            .filter(notNullOrUndefined);
    }

    private isRelationGraphQLType(
        config: GraphQLCustomFieldConfig,
    ): config is GraphQLRelationCustomFieldConfig {
        return config.type === 'relation';
    }

    private isStructGraphQLType(config: GraphQLCustomFieldConfig): config is GraphQLStructCustomFieldConfig {
        return config.type === 'struct';
    }

    private isRelationConfigType(config: CustomFieldConfig): config is RelationCustomFieldConfig {
        return config.type === 'relation';
    }

    private isStructConfigType(config: CustomFieldConfig): config is StructCustomFieldConfig {
        return config.type === 'struct';
    }

    private getScalarFieldsOfType(info: GraphQLResolveInfo, typeName: string): string[] {
        const type = info.schema.getType(typeName);

        if (type && (isObjectType(type) || isInterfaceType(type))) {
            return Object.values(type.getFields())
                .filter(field => {
                    const namedType = this.getNamedType(field.type);
                    return isScalarType(namedType) || isEnumType(namedType);
                })
                .map(field => field.name);
        } else {
            return [];
        }
    }

    private getNamedType(type: GraphQLOutputType): GraphQLOutputType {
        if (isNonNullType(type) || isListType(type)) {
            return this.getNamedType(type.ofType);
        } else {
            return type;
        }
    }
}

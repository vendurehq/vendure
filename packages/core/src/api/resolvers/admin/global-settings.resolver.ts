import { Args, Info, Mutation, Query, ResolveField, Resolver } from '@nestjs/graphql';
import {
    EntityCustomFields,
    CustomFieldConfig as GraphQLCustomFieldConfig,
    CustomFieldScope as GraphQLCustomFieldScope,
    CustomFields as GraphQLCustomFields,
    PermissionScope as GraphQLPermissionScope,
    RelationCustomFieldConfig as GraphQLRelationCustomFieldConfig,
    StructCustomFieldConfig as GraphQLStructCustomFieldConfig,
    MutationUpdateGlobalSettingsArgs,
    Permission,
    ServerConfig,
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
import { UserInputError } from '../../../common/error/errors';
import { PermissionScope } from '../../../common/permission-definition';
import { ConfigService } from '../../../config/config.service';
import {
    CustomFieldConfig,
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
            adminAuthenticationStrategies: this.configService.authOptions.adminAuthenticationStrategy.map(
                strategy => ({
                    name: strategy.name,
                    canInviteAdministrators: typeof strategy.inviteAdministrator === 'function',
                }),
            ),
        };
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateSettings, Permission.UpdateGlobalSettings)
    async updateGlobalSettings(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationUpdateGlobalSettingsArgs,
    ): Promise<GlobalSettings> {
        // The default languages of the Stores and Markets must stay available
        const { availableLanguages } = args.input;
        if (availableLanguages) {
            const holders = [
                ...(await this.connection.getRepository(ctx, Store).find({
                    select: { code: true, defaultLanguageCode: true },
                })),
                ...(await this.connection.getRepository(ctx, Market).find({
                    select: { code: true, defaultLanguageCode: true },
                })),
            ].filter(holder => !availableLanguages.includes(holder.defaultLanguageCode));
            if (holders.length) {
                throw new UserInputError('error.default-language-in-use', {
                    language: [...new Set(holders.map(h => h.defaultLanguageCode))].join(', '),
                    codes: [...new Set(holders.map(h => h.code))].join(', '),
                });
            }
        }
        return this.globalSettingsService.updateSettings(ctx, args.input);
    }

    // TODO: Remove in v3
    private generateCustomFieldConfig(info: GraphQLResolveInfo): GraphQLCustomFields {
        // The GraphQL shape differs from the config: the relation entity is a name, and the scope
        // is the upper-case enum
        const exposedCustomFieldConfig: Partial<Omit<GraphQLCustomFields, '__typename'>> = {};
        for (const [entityType, customFields] of Object.entries(this.configService.customFields)) {
            exposedCustomFieldConfig[entityType as keyof typeof exposedCustomFieldConfig] = customFields
                // Do not expose custom fields marked as "internal".
                ?.filter(c => !c.internal)
                .map(c => ({ ...c, list: !!c.list as any, scope: toGraphQLCustomFieldScope(c.scope) }))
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

        return exposedCustomFieldConfig as GraphQLCustomFields;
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
                    .map(c => ({ ...c, list: !!c.list as any, scope: toGraphQLCustomFieldScope(c.scope) }))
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

/**
 * The config option says `scope: 'store'`, as the other string options of a custom field do; the
 * GraphQL enum is upper case, as every enum of the schema is.
 */
function toGraphQLCustomFieldScope(scope: CustomFieldConfig['scope']): GraphQLCustomFieldScope {
    return scope === 'store' ? GraphQLCustomFieldScope.STORE : GraphQLCustomFieldScope.GLOBAL;
}

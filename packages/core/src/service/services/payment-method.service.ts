import { Injectable } from '@nestjs/common';
import { PaymentMethodQuote } from '@vendure/common/lib/generated-shop-types';
import {
    AssignPaymentMethodsToChannelInput,
    ConfigurableOperationDefinition,
    CreatePaymentMethodInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    RemovePaymentMethodsFromChannelInput,
    UpdatePaymentMethodInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { FindOptionsWhere, In, IsNull } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { EntityNotFoundError, ForbiddenError, UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { Translated } from '../../common/types/locale-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { Logger } from '../../config/logger/vendure-logger';
import { PaymentMethodEligibilityChecker } from '../../config/payment/payment-method-eligibility-checker';
import { PaymentMethodHandler } from '../../config/payment/payment-method-handler';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Channel } from '../../entity/channel/channel.entity';
import { Market } from '../../entity/market/market.entity';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { PaymentMethodTranslation } from '../../entity/payment-method/payment-method-translation.entity';
import { PaymentMethod } from '../../entity/payment-method/payment-method.entity';
import { EventBus } from '../../event-bus/event-bus';
import { PaymentMethodEvent } from '../../event-bus/events/payment-method-event';
import { ConfigArgService } from '../helpers/config-arg/config-arg.service';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker } from '../helpers/owner-access-checker/owner-access-checker';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import { assignToOwnerChannel } from '../helpers/utils/owner-assignment';
import { getReadableOwners, isReadableOwned, isVisibleInStore } from '../helpers/utils/owner-scope';

import { ChannelService } from './channel.service';
import { RoleService } from './role.service';

/**
 * @description
 * Contains methods relating to {@link PaymentMethod} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class PaymentMethodService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private roleService: RoleService,
        private listQueryBuilder: ListQueryBuilder,
        private eventBus: EventBus,
        private configArgService: ConfigArgService,
        private channelService: ChannelService,
        private customFieldRelationService: CustomFieldRelationService,
        private translatableSaver: TranslatableSaver,
        private translator: TranslatorService,
        private ownerAccessChecker: OwnerAccessChecker,
    ) {}

    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<PaymentMethod>,
        relations: RelationPaths<PaymentMethod> = [],
    ): Promise<PaginatedList<PaymentMethod>> {
        return this.listQueryBuilder
            .build(PaymentMethod, options, {
                ctx,
                relations: unique([...relations, 'markets']),
                owners: getReadableOwners(ctx),
            })
            .getManyAndCount()
            .then(([methods, totalItems]) => {
                const items = methods.map(m => this.translator.translate(m, ctx));
                return {
                    items,
                    totalItems,
                };
            });
    }

    findOne(
        ctx: RequestContext,
        paymentMethodId: ID,
        relations: RelationPaths<PaymentMethod> = [],
    ): Promise<PaymentMethod | undefined> {
        return this.connection
            .getRepository(ctx, PaymentMethod)
            .findOne({
                where: { id: paymentMethodId },
                relations: findOptionsArrayToObject<PaymentMethod>(unique([...relations, 'markets'])),
            })
            .then(paymentMethod => {
                if (paymentMethod && isReadableOwned(ctx, paymentMethod)) {
                    return this.translator.translate(paymentMethod, ctx);
                }
            });
    }

    /**
     * @description
     * The Markets which the PaymentMethod is restricted to. Empty means every Market of its Store.
     *
     * @since 4.0.0
     */
    async getMarkets(ctx: RequestContext, paymentMethod: PaymentMethod): Promise<Market[]> {
        if (paymentMethod.markets) {
            return paymentMethod.markets;
        }
        const loaded = await this.connection.getRepository(ctx, PaymentMethod).findOne({
            where: { id: paymentMethod.id },
            relations: { markets: true },
        });
        return loaded?.markets ?? [];
    }

    /**
     * @description
     * Whether the PaymentMethod's Market restriction allows the Market of the Order, or of the
     * context when no Order is given. A seller Order has the Market of its aggregate Order. The
     * method must have its `markets` relation loaded.
     *
     * @since 4.0.0
     */
    isAvailableInMarket(ctx: RequestContext, paymentMethod: PaymentMethod, order?: Order): boolean {
        const marketId = order?.marketId ?? ctx.market?.id;
        return (
            !paymentMethod.markets?.length ||
            paymentMethod.markets.some(market => marketId != null && idsAreEqual(market.id, marketId))
        );
    }

    async create(ctx: RequestContext, input: CreatePaymentMethodInput): Promise<PaymentMethod> {
        // A PaymentMethod is always owned by a Store: the context's, which throws in a global
        // context without one (several Stores)
        const storeId = ctx.storeId;
        const savedPaymentMethod = await this.translatableSaver.create({
            ctx,
            input,
            entityType: PaymentMethod,
            translationType: PaymentMethodTranslation,
            beforeSave: async pm => {
                pm.handler = this.configArgService.parseInput('PaymentMethodHandler', input.handler);
                if (input.checker) {
                    pm.checker = this.configArgService.parseInput(
                        'PaymentMethodEligibilityChecker',
                        input.checker,
                    );
                }
                pm.ownerStoreId = storeId;
                pm.ownerSellerId = null;
                if (input.marketIds) {
                    pm.markets = await this.getMarketsOfStore(ctx, input.marketIds, storeId);
                }
                await assignToOwnerChannel(ctx, this.eventBus, pm, {
                    ownerStoreId: storeId,
                    ownerSellerId: null,
                });
            },
        });
        await this.customFieldRelationService.updateRelations(ctx, PaymentMethod, input, savedPaymentMethod);
        await this.eventBus.publish(new PaymentMethodEvent(ctx, savedPaymentMethod, 'created', input));
        return assertFound(this.findOne(ctx, savedPaymentMethod.id));
    }

    async update(ctx: RequestContext, input: UpdatePaymentMethodInput): Promise<PaymentMethod> {
        // Ensure the entity is readable in the context before updating. The loaded entity also
        // provides the previously-stored (encrypted) handler/checker values, which are needed to
        // preserve `secret` args that were not re-entered by the caller.
        const existing = await this.connection.getEntityOrThrow(ctx, PaymentMethod, input.id, {
            owners: getReadableOwners(ctx),
        });
        await this.ownerAccessChecker.getEditableOrThrow(ctx, existing, [
            Permission.UpdateSettings,
            Permission.UpdatePaymentMethod,
        ]);
        const updatedPaymentMethod = await this.translatableSaver.update({
            ctx,
            input,
            entityType: PaymentMethod,
            translationType: PaymentMethodTranslation,
            beforeSave: async pm => {
                if (input.marketIds) {
                    const storeId = existing.ownerStoreId ?? ctx.storeId;
                    pm.markets = await this.getMarketsOfStore(ctx, input.marketIds, storeId);
                }
                if (input.checker) {
                    pm.checker = this.configArgService.parseInput(
                        'PaymentMethodEligibilityChecker',
                        input.checker,
                        existing.checker ?? undefined,
                    );
                }
                if (input.checker === null) {
                    pm.checker = null;
                }
                if (input.handler) {
                    pm.handler = this.configArgService.parseInput(
                        'PaymentMethodHandler',
                        input.handler,
                        existing.handler,
                    );
                }
            },
        });
        await this.customFieldRelationService.updateRelations(
            ctx,
            PaymentMethod,
            input,
            updatedPaymentMethod,
        );
        // The reloaded entity, as `updatedPaymentMethod` has `null` for every nullable column the
        // input left out (see TranslatableSaver.update()).
        const paymentMethod = await assertFound(
            this.findOne(
                ctx,
                updatedPaymentMethod.id,
                this.customFieldRelationService.getRelationPathsInInput(
                    PaymentMethod,
                    input,
                ) as RelationPaths<PaymentMethod>,
            ),
        );
        await this.eventBus.publish(new PaymentMethodEvent(ctx, paymentMethod, 'updated', input));
        return paymentMethod;
    }

    /**
     * @description
     * Deletes the PaymentMethod. Since 4.0.0, a PaymentMethod belongs to the Store which owns it,
     * so no other Store uses it, and `force` has no effect.
     */
    async delete(
        ctx: RequestContext,
        paymentMethodId: ID,
        force: boolean = false,
    ): Promise<DeletionResponse> {
        const paymentMethod = await this.connection.getEntityOrThrow(ctx, PaymentMethod, paymentMethodId, {
            owners: getReadableOwners(ctx),
        });
        // A method without an owner, like a global one, needs a global administrator
        await this.ownerAccessChecker.getEditableOrThrow(ctx, paymentMethod, [
            Permission.DeleteSettings,
            Permission.DeletePaymentMethod,
        ]);
        try {
            const deletedPaymentMethod = new PaymentMethod(paymentMethod);
            await this.connection.getRepository(ctx, PaymentMethod).remove(paymentMethod);
            await this.eventBus.publish(
                new PaymentMethodEvent(ctx, deletedPaymentMethod, 'deleted', paymentMethodId),
            );
            return { result: DeletionResult.DELETED };
        } catch (e: any) {
            return { result: DeletionResult.NOT_DELETED, message: e.message || String(e) };
        }
    }

    /**
     * Logs the methods which `migratePaymentMethodOwners()` has not migrated yet.
     *
     * @internal
     */
    async warnAboutMethodsWithoutOwner(): Promise<void> {
        let methods: PaymentMethod[];
        try {
            methods = await this.connection.rawConnection.getRepository(PaymentMethod).find({
                where: { ownerStoreId: IsNull(), ownerSellerId: IsNull() },
                select: { id: true, code: true },
            });
        } catch (e: any) {
            // A database which is behind the entities has no owner columns yet
            Logger.warn(`Could not check for PaymentMethods without an owner: ${String(e.message)}`);
            return;
        }
        if (methods.length) {
            Logger.warn(
                `PaymentMethods without an owner are offered wherever they are assigned: ${methods
                    .map(m => m.code)
                    .join(', ')}. Call migratePaymentMethodOwners() in a migration.`,
            );
        }
    }

    /**
     * @description
     * Writes the Channel rows of the PaymentMethods.
     *
     * @deprecated Since 4.0 the owner Store decides where a PaymentMethod applies, so the rows have no effect.
     */
    async assignPaymentMethodsToChannel(
        ctx: RequestContext,
        input: AssignPaymentMethodsToChannelInput,
    ): Promise<Array<Translated<PaymentMethod>>> {
        const hasPermission = await this.roleService.userHasAnyPermissionsOn(
            ctx,
            { storeId: input.channelId },
            [Permission.UpdatePaymentMethod, Permission.UpdateSettings],
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        // Source entities must be readable in the context (GHSA-422x-jq57-j238).
        const paymentMethods = await this.findReadableByIds(ctx, input.paymentMethodIds);
        for (const paymentMethod of paymentMethods) {
            await this.channelService.assignToChannels(ctx, PaymentMethod, paymentMethod.id, [
                input.channelId,
            ]);
        }
        return paymentMethods.map(method => this.translator.translate(method, ctx));
    }

    /**
     * @description
     * Removes the Channel rows of the PaymentMethods.
     *
     * @deprecated Since 4.0 the owner Store decides where a PaymentMethod applies, so the rows have no effect.
     */
    async removePaymentMethodsFromChannel(
        ctx: RequestContext,
        input: RemovePaymentMethodsFromChannelInput,
    ): Promise<Array<Translated<PaymentMethod>>> {
        const hasPermission = await this.roleService.userHasAnyPermissionsOn(
            ctx,
            { storeId: input.channelId },
            [Permission.DeletePaymentMethod, Permission.DeleteSettings],
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        if (idsAreEqual(input.channelId, defaultChannel.id)) {
            throw new UserInputError('error.items-cannot-be-removed-from-default-channel');
        }
        // Source entities must be readable in the context (GHSA-422x-jq57-j238).
        const paymentMethods = await this.findReadableByIds(ctx, input.paymentMethodIds);
        for (const paymentMethod of paymentMethods) {
            await this.channelService.removeFromChannels(ctx, PaymentMethod, paymentMethod.id, [
                input.channelId,
            ]);
        }
        return paymentMethods.map(method => this.translator.translate(method, ctx));
    }

    getPaymentMethodEligibilityCheckers(ctx: RequestContext): ConfigurableOperationDefinition[] {
        return this.configArgService
            .getDefinitions('PaymentMethodEligibilityChecker')
            .map(x => x.toGraphQlType(ctx));
    }

    getPaymentMethodHandlers(ctx: RequestContext): ConfigurableOperationDefinition[] {
        return this.configArgService.getDefinitions('PaymentMethodHandler').map(x => x.toGraphQlType(ctx));
    }

    async getEligiblePaymentMethods(ctx: RequestContext, order: Order): Promise<PaymentMethodQuote[]> {
        const paymentMethods = await this.connection.getRepository(ctx, PaymentMethod).find({
            where: this.enabledInStoreWhere(ctx),
            relations: { markets: true },
        });
        const results: PaymentMethodQuote[] = [];
        const paymentMethodsInChannel = this.offeredInContext(ctx, paymentMethods, order).map(p =>
            this.translator.translate(p, ctx),
        );
        for (const method of paymentMethodsInChannel) {
            let isEligible = true;
            let eligibilityMessage: string | undefined;
            if (method.checker) {
                const checker = this.configArgService.getByCode(
                    'PaymentMethodEligibilityChecker',
                    method.checker.code,
                );
                const eligible = await checker.check(ctx, order, method.checker.args, method);
                if (eligible === false || typeof eligible === 'string') {
                    isEligible = false;
                    eligibilityMessage = typeof eligible === 'string' ? eligible : undefined;
                }
            }

            results.push({
                id: method.id,
                code: method.code,
                name: method.name,
                description: method.description,
                isEligible,
                eligibilityMessage,
                customFields: method.customFields,
            });
        }
        return results;
    }

    /**
     * @description
     * The enabled PaymentMethod with the code, with its handler and eligibility checker. Several
     * Stores can use the same code: with an `order`, the method of the Order's Store is picked,
     * and otherwise that of the context's Store.
     */
    async getMethodAndOperations(
        ctx: RequestContext,
        method: string,
        order?: Order,
    ): Promise<{
        paymentMethod: PaymentMethod;
        handler: PaymentMethodHandler;
        checker: PaymentMethodEligibilityChecker | null;
    }> {
        const storeId = order?.storeId ?? ctx.storeId;
        const candidates = await this.connection.getRepository(ctx, PaymentMethod).find({
            where: [
                { code: method, enabled: true, ownerStoreId: storeId },
                { code: method, enabled: true, ownerStoreId: IsNull(), ownerSellerId: IsNull() },
            ],
            relations: { markets: true },
            order: { id: 'ASC' },
        });
        // The method of the Order's Store, else one without an owner. Never another Store's method,
        // which has that Store's handler arguments.
        const paymentMethod =
            candidates.find(c => c.ownerStoreId != null) ??
            candidates.find(c => c.ownerStoreId == null && c.ownerSellerId == null);
        if (!paymentMethod) {
            throw new UserInputError('error.payment-method-not-found', { method });
        }
        const handler = this.configArgService.getByCode('PaymentMethodHandler', paymentMethod.handler.code);
        const checker =
            paymentMethod.checker &&
            this.configArgService.getByCode('PaymentMethodEligibilityChecker', paymentMethod.checker.code);
        return { paymentMethod, handler, checker };
    }

    async getActivePaymentMethods(ctx: RequestContext): Promise<PaymentMethod[]> {
        const paymentMethods = await this.getEnabledStorePaymentMethods(ctx);
        return paymentMethods.filter(method => this.isAvailableInMarket(ctx, method));
    }

    /**
     * The enabled methods of the context's Store, whichever Markets they are restricted to.
     *
     * @internal
     */
    async getEnabledStorePaymentMethods(ctx: RequestContext): Promise<PaymentMethod[]> {
        const paymentMethods = await this.connection.getRepository(ctx, PaymentMethod).find({
            where: this.enabledInStoreWhere(ctx),
            relations: { customFields: true, markets: true },
        });
        return paymentMethods.map(p => this.translator.translate(p, ctx));
    }

    /**
     * The methods which the context's Store owns, and which are not restricted to Markets other than
     * the Order's.
     */
    private offeredInContext(
        ctx: RequestContext,
        paymentMethods: PaymentMethod[],
        order: Order,
    ): PaymentMethod[] {
        return paymentMethods.filter(
            method => isVisibleInStore(method, ctx.store?.id) && this.isAvailableInMarket(ctx, method, order),
        );
    }

    /**
     * The enabled methods of the context's Store: its own, and those without an owner which
     * `migratePaymentMethodOwners()` has not migrated yet.
     */
    private enabledInStoreWhere(ctx: RequestContext): Array<FindOptionsWhere<PaymentMethod>> {
        return [
            { enabled: true, ownerStoreId: ctx.storeId },
            { enabled: true, ownerStoreId: IsNull(), ownerSellerId: IsNull() },
        ];
    }

    /** The PaymentMethods with the ids which the context reads. */
    private async findReadableByIds(ctx: RequestContext, ids: ID[]): Promise<PaymentMethod[]> {
        const methods = await this.connection
            .getRepository(ctx, PaymentMethod)
            .find({ where: { id: In(unique(ids)) } });
        return methods.filter(method => isReadableOwned(ctx, method));
    }

    private async getMarketsOfStore(ctx: RequestContext, marketIds: ID[], storeId: ID): Promise<Market[]> {
        const ids = unique(marketIds);
        const markets = await this.connection
            .getRepository(ctx, Market)
            .find({ where: { id: In(ids), storeId } });
        const missing = ids.find(id => !markets.some(market => idsAreEqual(market.id, id)));
        if (missing != null) {
            throw new EntityNotFoundError('Market', missing);
        }
        return markets;
    }
}

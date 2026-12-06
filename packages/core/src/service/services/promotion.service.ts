import { Injectable } from '@nestjs/common';
import { ApplyCouponCodeResult } from '@vendure/common/lib/generated-shop-types';
import {
    AssignPromotionsToChannelInput,
    ConfigurableOperation,
    ConfigurableOperationDefinition,
    CreatePromotionInput,
    CreatePromotionResult,
    DeletionResponse,
    DeletionResult,
    OrderType,
    Permission,
    RemovePromotionsFromChannelInput,
    UpdatePromotionInput,
    UpdatePromotionResult,
} from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { Brackets, IsNull, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { ErrorResultUnion, JustErrorResults } from '../../common/error/error-result';
import { ForbiddenError, UserInputError } from '../../common/error/errors';
import {
    DuplicateCouponCodeError,
    MissingConditionsError,
} from '../../common/error/generated-graphql-admin-errors';
import {
    CouponCodeExpiredError,
    CouponCodeInvalidError,
    CouponCodeLimitError,
} from '../../common/error/generated-graphql-shop-errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { PromotionAction } from '../../config/promotion/promotion-action';
import { PromotionCondition } from '../../config/promotion/promotion-condition';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Listing, ListingStatus } from '../../entity/listing/listing.entity';
import { Order } from '../../entity/order/order.entity';
import { PromotionTranslation } from '../../entity/promotion/promotion-translation.entity';
import { Promotion } from '../../entity/promotion/promotion.entity';
import { EventBus } from '../../event-bus';
import { PromotionEvent } from '../../event-bus/events/promotion-event';
import { ConfigArgService } from '../helpers/config-arg/config-arg.service';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OrderState } from '../helpers/order-state-machine/order-state';
import {
    OwnerAccessChecker,
    STORE_OR_SELLER_OWNED,
} from '../helpers/owner-access-checker/owner-access-checker';
import { getStoreIdsOfSeller } from '../helpers/seller-access/seller-store-ids';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import { assignToOwnerChannel, changeOwner, findOwnedForAssignment } from '../helpers/utils/owner-assignment';
import { getAdminReadChannelId, OwnerColumnValues } from '../helpers/utils/owner-scope';

import { ChannelService } from './channel.service';
import { RoleService } from './role.service';

/**
 * @description
 * Contains methods relating to {@link Promotion} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class PromotionService {
    availableConditions: PromotionCondition[] = [];
    availableActions: PromotionAction[] = [];

    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private channelService: ChannelService,
        private listQueryBuilder: ListQueryBuilder,
        private configArgService: ConfigArgService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private translatableSaver: TranslatableSaver,
        private translator: TranslatorService,
        private roleService: RoleService,
        private ownerAccessChecker: OwnerAccessChecker,
        private requestCache: RequestContextCacheService,
    ) {
        this.availableConditions = this.configService.promotionOptions.promotionConditions || [];
        this.availableActions = this.configService.promotionOptions.promotionActions || [];
    }

    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<Promotion>,
        relations: RelationPaths<Promotion> = [],
    ): Promise<PaginatedList<Promotion>> {
        return this.listQueryBuilder
            .build(Promotion, options, {
                where: { deletedAt: IsNull() },
                channelId: getAdminReadChannelId(ctx),
                // A list which is not limited to a Channel has no order of its own
                orderBy: options?.sort ? undefined : { createdAt: 'ASC' },
                relations,
                ctx,
            })
            .getManyAndCount()
            .then(([promotions, totalItems]) => {
                const items = promotions.map(promotion => this.translator.translate(promotion, ctx));
                return {
                    items,
                    totalItems,
                };
            });
    }

    async findOne(
        ctx: RequestContext,
        adjustmentSourceId: ID,
        relations: RelationPaths<Promotion> = [],
    ): Promise<Promotion | undefined> {
        const channelId = getAdminReadChannelId(ctx);
        const promotion =
            channelId == null
                ? await this.connection.getRepository(ctx, Promotion).findOne({
                      where: { id: adjustmentSourceId, deletedAt: IsNull() },
                      relations: findOptionsArrayToObject<Promotion>(relations),
                  })
                : await this.connection.findOneInChannel(ctx, Promotion, adjustmentSourceId, channelId, {
                      where: { deletedAt: IsNull() },
                      relations,
                  });
        return (promotion && this.translator.translate(promotion, ctx)) ?? undefined;
    }

    getPromotionConditions(ctx: RequestContext): ConfigurableOperationDefinition[] {
        return this.availableConditions.map(x => x.toGraphQlType(ctx));
    }

    getPromotionActions(ctx: RequestContext): ConfigurableOperationDefinition[] {
        return this.availableActions.map(x => x.toGraphQlType(ctx));
    }

    async createPromotion(
        ctx: RequestContext,
        input: CreatePromotionInput,
    ): Promise<ErrorResultUnion<CreatePromotionResult, Promotion>> {
        const conditions = input.conditions.map(c =>
            this.configArgService.parseInput('PromotionCondition', c),
        );
        const actions = input.actions.map(a => this.configArgService.parseInput('PromotionAction', a));
        this.validateRequiredConditions(conditions, actions);
        if (conditions.length === 0 && !input.couponCode) {
            return new MissingConditionsError();
        }
        const owner = await this.ownerAccessChecker.resolveCreateOwner(
            ctx,
            input.owner,
            [Permission.CreatePromotion],
            STORE_OR_SELLER_OWNED,
        );
        const duplicate = await this.checkCouponCodeIsFree(ctx, input.couponCode, owner);
        if (duplicate) {
            return duplicate;
        }
        const newPromotion = await this.translatableSaver.create({
            ctx,
            input: omit(input, ['owner']),
            entityType: Promotion,
            translationType: PromotionTranslation,
            beforeSave: async p => {
                p.priorityScore = this.calculatePriorityScore(input.conditions, input.actions);
                p.conditions = conditions;
                p.actions = actions;
                p.ownerStoreId = owner.ownerStoreId;
                p.ownerSellerId = owner.ownerSellerId;
                await assignToOwnerChannel(ctx, this.eventBus, p, owner);
            },
        });
        const promotionWithRelations = await this.customFieldRelationService.updateRelations(
            ctx,
            Promotion,
            input,
            newPromotion,
        );
        await this.eventBus.publish(new PromotionEvent(ctx, promotionWithRelations, 'created', input));
        return this.findSaved(ctx, newPromotion.id);
    }

    async updatePromotion(
        ctx: RequestContext,
        input: UpdatePromotionInput,
    ): Promise<ErrorResultUnion<UpdatePromotionResult, Promotion>> {
        const promotion = await this.connection.getEntityOrThrow(ctx, Promotion, input.id, {
            channelId: getAdminReadChannelId(ctx),
        });
        await this.ownerAccessChecker.assertCanUpdate(ctx, {
            owner: promotion,
            entityType: Promotion,
            entity: promotion,
            input: omit(input, ['owner']),
            storeFields: [],
            permissions: [Permission.UpdatePromotion],
        });
        if (input.owner) {
            await this.ownerAccessChecker.assertCanEdit(ctx, promotion, [Permission.UpdatePromotion]);
        }

        const hasConditions = input.conditions
            ? input.conditions.length > 0
            : promotion.conditions.length > 0;
        const hasCouponCode = input.couponCode != null ? !!input.couponCode : !!promotion.couponCode;
        if (!hasConditions && !hasCouponCode) {
            return new MissingConditionsError();
        }
        if (input.couponCode || input.owner) {
            const owner = input.owner
                ? await this.ownerAccessChecker.resolveCreateOwner(
                      ctx,
                      input.owner,
                      [Permission.UpdatePromotion],
                      STORE_OR_SELLER_OWNED,
                  )
                : promotion;
            const duplicate = await this.checkCouponCodeIsFree(
                ctx,
                input.couponCode ?? promotion.couponCode,
                owner,
                promotion.id,
            );
            if (duplicate) {
                return duplicate;
            }
        }
        const conditions = input.conditions
            ? this.configArgService.parseInputList(
                  'PromotionCondition',
                  input.conditions,
                  promotion.conditions,
              )
            : promotion.conditions;
        const actions = input.actions
            ? this.configArgService.parseInputList('PromotionAction', input.actions, promotion.actions)
            : promotion.actions;
        // Skipped when neither is sent, so a promotion stored without a required condition can still be disabled
        if (input.conditions || input.actions) {
            this.validateRequiredConditions(conditions, actions);
        }
        const updatedPromotion = await this.translatableSaver.update({
            ctx,
            input: omit(input, ['owner']),
            entityType: Promotion,
            translationType: PromotionTranslation,
            beforeSave: async p => {
                // Rescored only when the operations change, and from the merged operations, so that an
                // update which omits `conditions` or `actions` keeps their share of the score.
                if (input.conditions || input.actions) {
                    p.priorityScore = this.calculatePriorityScore(conditions, actions);
                }
                if (input.conditions) {
                    p.conditions = conditions;
                }
                if (input.actions) {
                    p.actions = actions;
                }
            },
        });
        await this.customFieldRelationService.updateRelations(ctx, Promotion, input, updatedPromotion);
        const previousOwner = await changeOwner(
            ctx,
            {
                connection: this.connection,
                channelService: this.channelService,
                ownerAccessChecker: this.ownerAccessChecker,
            },
            Promotion,
            promotion,
            input.owner,
            [Permission.UpdatePromotion],
        );
        await this.eventBus.publish(
            new PromotionEvent(ctx, updatedPromotion, 'updated', input, previousOwner),
        );
        return this.findSaved(ctx, updatedPromotion.id);
    }

    async softDeletePromotion(ctx: RequestContext, promotionId: ID): Promise<DeletionResponse> {
        const promotion = await this.connection.getEntityOrThrow(ctx, Promotion, promotionId, {
            channelId: getAdminReadChannelId(ctx),
        });
        await this.ownerAccessChecker.assertCanEdit(ctx, promotion, [Permission.DeletePromotion]);
        await this.connection
            .getRepository(ctx, Promotion)
            .update({ id: promotionId }, { deletedAt: new Date() });
        await this.eventBus.publish(new PromotionEvent(ctx, promotion, 'deleted', promotionId));

        return {
            result: DeletionResult.DELETED,
        };
    }

    async assignPromotionsToChannel(
        ctx: RequestContext,
        input: AssignPromotionsToChannelInput,
    ): Promise<Promotion[]> {
        const hasPermission = await this.roleService.userHasAnyPermissionsOn(
            ctx,
            { storeId: input.channelId },
            [Permission.UpdatePromotion],
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        const promotions = await findOwnedForAssignment(ctx, this.connection, Promotion, input.promotionIds);
        for (const promotion of promotions) {
            // Each Promotion is checked against the Channel's codes after the ones before it are
            // assigned, so two Promotions with the same code cannot be assigned together.
            // TODO(v4-channels P6-4): under the shim the Channel is the Store whose coupon codes it checks.
            const duplicate = await this.checkCouponCodeIsFree(
                ctx,
                promotion.couponCode,
                { ownerStoreId: input.channelId, ownerSellerId: null },
                promotion.id,
            );
            if (duplicate) {
                throw new UserInputError('error.promotion-coupon-code-taken-in-channel', {
                    couponCode: duplicate.couponCode,
                });
            }
            await this.channelService.assignToChannels(ctx, Promotion, promotion.id, [input.channelId]);
        }
        return promotions.map(p => this.translator.translate(p, ctx));
    }

    async removePromotionsFromChannel(ctx: RequestContext, input: RemovePromotionsFromChannelInput) {
        const hasPermission = await this.roleService.userHasAnyPermissionsOn(
            ctx,
            { storeId: input.channelId },
            [Permission.UpdatePromotion],
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        if (idsAreEqual(input.channelId, defaultChannel.id)) {
            throw new UserInputError('error.items-cannot-be-removed-from-default-channel');
        }
        const promotions = await findOwnedForAssignment(ctx, this.connection, Promotion, input.promotionIds);
        for (const promotion of promotions) {
            await this.channelService.removeFromChannels(ctx, Promotion, promotion.id, [input.channelId]);
        }
        return promotions.map(p => this.translator.translate(p, ctx));
    }

    /** The saved Promotion, even if its owner has taken it out of the context's Channel. */
    private async findSaved(ctx: RequestContext, id: ID): Promise<Promotion> {
        const visible = await this.findOne(ctx, id);
        if (visible) {
            return visible;
        }
        const promotion = await this.connection.getRepository(ctx, Promotion).findOneOrFail({
            where: { id },
        });
        return this.translator.translate(promotion, ctx);
    }

    /**
     * @description
     * Checks the validity of a coupon code, by checking that it is associated with an existing,
     * enabled and non-expired Promotion. The comparison is case-insensitive, so e.g. "SUMMER20"
     * and "summer20" are treated as the same code. Additionally, if there is a usage limit on the
     * coupon code, this method will enforce that limit against the specified Customer.
     *
     * Since 4.0.0, the code is looked up among the coupon codes of the context's Store: those of its
     * own Promotions, and of the Promotions of the Sellers with an approved Listing in it.
     */
    async validateCouponCode(
        ctx: RequestContext,
        couponCode: string,
        customerId?: ID,
        excludeOrderId?: ID,
    ): Promise<JustErrorResults<ApplyCouponCodeResult> | Promotion> {
        const matches = ctx.storeId
            ? await this.couponCodeQuery(ctx, couponCode, { storeIds: [ctx.storeId] })
                  .andWhere('promotion.enabled = :enabled', { enabled: true })
                  .getMany()
            : [];
        // Only a Seller approved in the Store after its code was taken can share it: the Store's own
        // Promotion is preferred then
        const promotion = matches.find(p => p.ownerSellerId == null) ?? matches[0];
        if (!promotion) {
            return new CouponCodeInvalidError({ couponCode });
        }
        if (promotion.endsAt && +promotion.endsAt < +new Date()) {
            return new CouponCodeExpiredError({ couponCode });
        }
        if (customerId && promotion.perCustomerUsageLimit != null) {
            const usageCount = await this.countPromotionUsagesForCustomer(
                ctx,
                promotion.id,
                customerId,
                excludeOrderId,
            );
            if (promotion.perCustomerUsageLimit <= usageCount) {
                return new CouponCodeLimitError({ couponCode, limit: promotion.perCustomerUsageLimit });
            }
        }
        if (promotion.usageLimit !== null) {
            const usageCount = await this.countPromotionUsages(ctx, promotion.id, excludeOrderId);
            if (promotion.usageLimit <= usageCount) {
                return new CouponCodeLimitError({ couponCode, limit: promotion.usageLimit });
            }
        }
        return promotion;
    }

    getActivePromotionsInChannel(ctx: RequestContext) {
        return this.connection
            .getRepository(ctx, Promotion)
            .createQueryBuilder('promotion')
            .leftJoin('promotion.channels', 'channel')
            .leftJoinAndSelect('promotion.translations', 'translation')
            .where('channel.id = :channelId', { channelId: ctx.storeId })
            .andWhere('promotion.deletedAt IS NULL')
            .andWhere('promotion.enabled = :enabled', { enabled: true })
            .orderBy('promotion.priorityScore', 'ASC')
            .getMany()
            .then(promotions => promotions.map(p => this.translator.translate(p, ctx)));
    }

    /**
     * @description
     * The enabled Promotions which can apply to the Order, sorted by their `priorityScore`: those of
     * the context's Store, and those of each Seller with a line on the Order. A Seller's Promotion
     * tests and discounts only that Seller's lines (see {@link Promotion.viewOfOrder}).
     *
     * @since 4.0.0
     */
    async getActivePromotionsForOrder(ctx: RequestContext, order: Order): Promise<Promotion[]> {
        const storePromotions = await this.getActivePromotionsInChannel(ctx);
        const sellerIds = unique(
            (order.lines ?? []).map(line => line.sellerId).filter((id): id is ID => id != null),
        );
        if (!sellerIds.length) {
            return storePromotions;
        }
        const sellerPromotions = await this.connection
            .getRepository(ctx, Promotion)
            .createQueryBuilder('promotion')
            .leftJoinAndSelect('promotion.translations', 'translation')
            .where('promotion.ownerSellerId IN (:...sellerIds)', { sellerIds })
            .andWhere('promotion.deletedAt IS NULL')
            .andWhere('promotion.enabled = :enabled', { enabled: true })
            .getMany();
        return [...storePromotions, ...sellerPromotions.map(p => this.translator.translate(p, ctx))].sort(
            (a, b) => a.priorityScore - b.priorityScore,
        );
    }

    async getActivePromotionsOnOrder(ctx: RequestContext, orderId: ID): Promise<Promotion[]> {
        const order = await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .leftJoinAndSelect('order.promotions', 'promotions')
            .where('order.id = :orderId', { orderId })
            .getOne();
        return order?.promotions ?? [];
    }

    async runPromotionSideEffects(ctx: RequestContext, order: Order, promotionsPre: Promotion[]) {
        const promotionsPost = order.promotions;
        for (const activePre of promotionsPre) {
            if (!promotionsPost.find(p => idsAreEqual(p.id, activePre.id))) {
                // activePre is no longer active, so call onDeactivate
                await activePre.deactivate(ctx, order);
            }
        }
        for (const activePost of promotionsPost) {
            if (!promotionsPre.find(p => idsAreEqual(p.id, activePost.id))) {
                // activePost was not previously active, so call onActivate
                await activePost.activate(ctx, order);
            }
        }
    }

    /**
     * @description
     * Returns a Set of Promotion IDs (as strings) that have exceeded their `usageLimit` or
     * `perCustomerUsageLimit`. Only checks promotions without a coupon code
     * (coupon-based promotions are validated separately in `validateCouponCode()`).
     */
    async getExhaustedPromotionIds(
        ctx: RequestContext,
        promotions: Promotion[],
        customerId?: ID,
    ): Promise<Set<string>> {
        const exhaustedIds = new Set<string>();

        const withUsageLimit = promotions.filter(p => !p.couponCode && p.usageLimit != null);

        if (withUsageLimit.length) {
            const usageCounts = await this.getUsageCountsBatch(
                ctx,
                withUsageLimit.map(p => p.id),
            );
            for (const promotion of withUsageLimit) {
                const count = usageCounts.get(promotion.id.toString()) ?? 0;
                if (promotion.usageLimit <= count) {
                    exhaustedIds.add(promotion.id.toString());
                }
            }
        }

        // perCustomerUsageLimit can only be checked if we know the customer.
        // For guest checkouts without a customer, we skip this check
        // (matching the existing behavior in validateCouponCode).
        // Skip promotions already exhausted by the global usageLimit check above.
        const withPerCustomerLimit = promotions.filter(
            p => !p.couponCode && p.perCustomerUsageLimit != null && !exhaustedIds.has(p.id.toString()),
        );
        if (customerId && withPerCustomerLimit.length) {
            const perCustomerCounts = await this.getUsageCountsBatch(
                ctx,
                withPerCustomerLimit.map(p => p.id),
                customerId,
            );
            for (const promotion of withPerCustomerLimit) {
                const count = perCustomerCounts.get(promotion.id.toString()) ?? 0;
                if (promotion.perCustomerUsageLimit <= count) {
                    exhaustedIds.add(promotion.id.toString());
                }
            }
        }

        return exhaustedIds;
    }

    /**
     * Returns a base query builder for counting promotion usages on placed orders.
     * Excludes cancelled orders, draft orders, active (un-placed) orders, and
     * seller-type orders.
     */
    private placedOrdersWithPromotionQb(ctx: RequestContext) {
        return (
            this.connection
                .getRepository(ctx, Order)
                .createQueryBuilder('order')
                .innerJoin('order.promotions', 'promotion')
                .andWhere('order.state != :state', { state: 'Cancelled' as OrderState })
                // Draft orders also have active=false, so they must be excluded explicitly,
                // otherwise a draft would count its own promotions as a consumed usage and
                // toggle them on/off on each recalculation (#4753).
                .andWhere('order.state != :draftState', { draftState: 'Draft' as OrderState })
                .andWhere('order.active = :active', { active: false })
                .andWhere('order.type != :type', { type: OrderType.Seller })
        );
    }

    private async getUsageCountsBatch(
        ctx: RequestContext,
        promotionIds: ID[],
        customerId?: ID,
    ): Promise<Map<string, number>> {
        if (!promotionIds.length) {
            return new Map();
        }
        const qb = this.placedOrdersWithPromotionQb(ctx)
            .select('promotion.id', 'promotionId')
            .addSelect('COUNT(DISTINCT order.id)', 'usageCount')
            .andWhere('promotion.id IN (:...promotionIds)', { promotionIds })
            .groupBy('promotion.id');
        if (customerId) {
            qb.andWhere('order.customer = :customerId', { customerId });
        }
        const results = await qb.getRawMany<{ promotionId: string; usageCount: string }>();
        return new Map(results.map(r => [r.promotionId.toString(), Number(r.usageCount)]));
    }

    /**
     * Counts the number of times a promotion has been used by the given
     * customer, including orders currently in the `ArrangingPayment` state
     * (excluding the given order). Mirrors `countPromotionUsages` so that
     * `perCustomerUsageLimit` is enforced under the same TOCTOU-safe
     * semantics as `usageLimit`.
     */
    private async countPromotionUsagesForCustomer(
        ctx: RequestContext,
        promotionId: ID,
        customerId: ID,
        excludeOrderId?: ID,
    ): Promise<number> {
        const completedQb = this.placedOrdersWithPromotionQb(ctx)
            .andWhere('promotion.id = :promotionId', { promotionId })
            .andWhere('order.customer = :customerId', { customerId });

        const pendingPaymentQb = this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .innerJoin('order.promotions', 'promotion')
            .where('promotion.id = :promotionId', { promotionId })
            .andWhere('order.state = :state', { state: 'ArrangingPayment' as OrderState })
            .andWhere('order.type != :type', { type: OrderType.Seller })
            .andWhere('order.customer = :customerId', { customerId });

        if (excludeOrderId) {
            completedQb.andWhere('order.id != :excludeOrderId', { excludeOrderId });
            pendingPaymentQb.andWhere('order.id != :excludeOrderId', { excludeOrderId });
        }

        const [completedCount, pendingCount] = await Promise.all([
            completedQb.getCount(),
            pendingPaymentQb.getCount(),
        ]);
        return completedCount + pendingCount;
    }

    /**
     * Counts the number of times a promotion has been used, including orders
     * currently in the ArrangingPayment state (excluding the given order).
     * The ArrangingPayment count prevents concurrent checkouts from bypassing
     * the usage limit via a TOCTOU race condition.
     * See https://github.com/vendurehq/vendure/pull/4660
     */
    private async countPromotionUsages(
        ctx: RequestContext,
        promotionId: ID,
        excludeOrderId?: ID,
    ): Promise<number> {
        const completedQb = this.placedOrdersWithPromotionQb(ctx).andWhere('promotion.id = :promotionId', {
            promotionId,
        });

        const pendingPaymentQb = this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .innerJoin('order.promotions', 'promotion')
            .where('promotion.id = :promotionId', { promotionId })
            .andWhere('order.state = :state', { state: 'ArrangingPayment' as OrderState })
            .andWhere('order.type != :type', { type: OrderType.Seller });

        if (excludeOrderId) {
            completedQb.andWhere('order.id != :excludeOrderId', { excludeOrderId });
            pendingPaymentQb.andWhere('order.id != :excludeOrderId', { excludeOrderId });
        }

        const [completedCount, pendingCount] = await Promise.all([
            completedQb.getCount(),
            pendingPaymentQb.getCount(),
        ]);
        return completedCount + pendingCount;
    }

    /**
     * A {@link DuplicateCouponCodeError} if another Promotion already has the coupon code in a Store
     * where a Promotion of this owner applies: the owner Store, or each Store the owner Seller sells
     * in. A Seller's own Promotions count too, wherever it sells. Approving a Seller's Listing does
     * not check its codes: a clash with the Store's is reported by the store check
     * (`store.channel.seller-coupon-code-clash`), and the Store's enabled Promotion wins the code.
     */
    private async checkCouponCodeIsFree(
        ctx: RequestContext,
        couponCode: string | null | undefined,
        owner: OwnerColumnValues,
        promotionId?: ID,
    ): Promise<DuplicateCouponCodeError | undefined> {
        if (!couponCode) {
            return;
        }
        // A read-then-write check, with no unique index behind it: two concurrent creates or updates with
        // the same code can both pass it.
        const storeIds =
            owner.ownerSellerId != null
                ? await getStoreIdsOfSeller(ctx, this.connection, this.requestCache, owner.ownerSellerId)
                : owner.ownerStoreId != null
                  ? [owner.ownerStoreId]
                  : [];
        const qb = this.couponCodeQuery(ctx, couponCode, {
            storeIds,
            sellerId: owner.ownerSellerId ?? undefined,
        });
        if (promotionId != null) {
            qb.andWhere('promotion.id != :promotionId', { promotionId });
        }
        return (await qb.getOne()) ? new DuplicateCouponCodeError({ couponCode }) : undefined;
    }

    /**
     * The Promotions which are not deleted and have the coupon code, compared case-insensitively,
     * among the coupon codes of the Stores: the Promotions of each Store (assigned to its Channel, or
     * owned by it), and those of the Sellers with an approved Listing in it. With `sellerId`, the
     * Promotions of that Seller too.
     */
    private couponCodeQuery(
        ctx: RequestContext,
        couponCode: string,
        scope: { storeIds: ID[]; sellerId?: ID },
    ): SelectQueryBuilder<Promotion> {
        const { storeIds, sellerId } = scope;
        const qb = this.connection
            .getRepository(ctx, Promotion)
            .createQueryBuilder('promotion')
            .leftJoinAndSelect('promotion.translations', 'translation')
            // LOWER() is supported by every database Vendure supports, so that e.g. "summer20"
            // matches a Promotion with the coupon code "SUMMER20"
            .where('LOWER(promotion.couponCode) = LOWER(:couponCode)', { couponCode })
            .andWhere('promotion.deletedAt IS NULL');
        if (!storeIds.length && sellerId == null) {
            return qb.andWhere('1 = 0');
        }
        return qb
            .andWhere(
                new Brackets(scoped => {
                    if (sellerId != null) {
                        scoped.orWhere('promotion.ownerSellerId = :sellerId', { sellerId });
                    }
                    if (storeIds.length) {
                        const channelPromotions = qb
                            .subQuery()
                            .select('channelPromotion.id')
                            .from(Promotion, 'channelPromotion')
                            .innerJoin('channelPromotion.channels', 'promotionChannel')
                            .where('promotionChannel.id IN (:...couponStoreIds)')
                            .getQuery();
                        const listedSellers = qb
                            .subQuery()
                            .select('listing.sellerId')
                            .from(Listing, 'listing')
                            .where('listing.storeId IN (:...couponStoreIds)')
                            .andWhere('listing.status = :approvedListing')
                            .getQuery();
                        scoped
                            .orWhere(`promotion.id IN ${channelPromotions}`)
                            .orWhere('promotion.ownerStoreId IN (:...couponStoreIds)')
                            .orWhere(`promotion.ownerSellerId IN ${listedSellers}`);
                    }
                }),
            )
            .setParameters({ couponStoreIds: storeIds, approvedListing: ListingStatus.APPROVED });
    }

    private calculatePriorityScore(
        conditions: Array<{ code: string }> | null | undefined,
        actions: Array<{ code: string }> | null | undefined,
    ): number {
        // Stored operations may use a code which is no longer configured (e.g. after a plugin was
        // removed). Such an operation adds nothing to the score, rather than failing the update.
        const priorityValueOf = (type: 'PromotionCondition' | 'PromotionAction', code: string) =>
            this.configArgService.getDefinitions(type).find(def => def.code === code)?.priorityValue ?? 0;
        return [
            ...(conditions ?? []).map(c => priorityValueOf('PromotionCondition', c.code)),
            ...(actions ?? []).map(a => priorityValueOf('PromotionAction', a.code)),
        ].reduce((score, value) => score + value, 0);
    }

    private validateRequiredConditions(
        conditions: ConfigurableOperation[],
        actions: ConfigurableOperation[],
    ) {
        const conditionCodes: Record<string, string> = conditions.reduce(
            (codeMap, { code }) => ({ ...codeMap, [code]: code }),
            {},
        );
        for (const { code: actionCode } of actions) {
            const actionDef = this.configArgService.getByCode('PromotionAction', actionCode);
            const actionDependencies: PromotionCondition[] = actionDef.conditions || [];
            if (!actionDependencies || actionDependencies.length === 0) {
                continue;
            }
            const missingConditions = actionDependencies.filter(condition => !conditionCodes[condition.code]);
            if (missingConditions.length) {
                throw new UserInputError('error.conditions-required-for-action', {
                    action: actionCode,
                    conditions: missingConditions.map(c => c.code).join(', '),
                });
            }
        }
    }
}

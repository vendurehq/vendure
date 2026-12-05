import { Adjustment, AdjustmentType, ConfigurableOperation } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, JoinTable, ManyToMany, OneToMany } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { roundMoney } from '../../common/round-money';
import { AdjustmentSource } from '../../common/types/adjustment-source';
import { ChannelAware, Owned, SoftDeletable } from '../../common/types/common-types';
import { LocaleString, Translatable, Translation } from '../../common/types/locale-types';
import { getConfig } from '../../config/config-helpers';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import {
    PromotionAction,
    PromotionItemAction,
    PromotionLineAction,
    PromotionOrderAction,
    PromotionShippingAction,
} from '../../config/promotion/promotion-action';
import { PromotionCondition, PromotionConditionState } from '../../config/promotion/promotion-condition';
import { couponCodesMatch } from '../../service/helpers/utils/coupon-codes-match';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { Channel } from '../channel/channel.entity';
import { CustomPromotionFields } from '../custom-entity-fields';
import { OrderLine } from '../order-line/order-line.entity';
import { Order } from '../order/order.entity';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { Seller } from '../seller/seller.entity';
import { ShippingLine } from '../shipping-line/shipping-line.entity';
import { Store } from '../store/store.entity';

import { PromotionTranslation } from './promotion-translation.entity';

export interface ApplyOrderItemActionArgs {
    orderLine: OrderLine;
}

export interface ApplyOrderLineActionArgs {
    orderLine: OrderLine;
}

export interface ApplyOrderActionArgs {
    order: Order;
}

export interface ApplyShippingActionArgs {
    shippingLine: ShippingLine;
    order: Order;
}

export interface PromotionState {
    [code: string]: PromotionConditionState;
}

export type PromotionTestResult = boolean | PromotionState;

/**
 * @description
 * A Promotion is used to define a set of conditions under which promotions actions (typically discounts)
 * will be applied to an Order.
 *
 * Each assigned {@link PromotionCondition} is checked against the Order, and if they all return `true`,
 * then each assign {@link PromotionItemAction} / {@link PromotionLineAction} / {@link PromotionOrderAction} / {@link PromotionShippingAction} is applied to the Order.
 *
 *
 * A Promotion is owned by a Store or a Seller, never globally.
 *
 * @docsCategory entities
 */
@OwnerColumns()
@Entity()
export class Promotion
    extends AdjustmentSource
    implements ChannelAware, SoftDeletable, HasCustomFields, Translatable, Owned
{
    type = AdjustmentType.PROMOTION;
    private readonly allConditions: { [code: string]: PromotionCondition } = {};
    private readonly allActions: {
        [code: string]:
            | PromotionItemAction
            | PromotionLineAction
            | PromotionOrderAction
            | PromotionShippingAction;
    } = {};

    constructor(
        input?: DeepPartial<Promotion> & {
            promotionConditions?: Array<PromotionCondition<any>>;
            promotionActions?: Array<PromotionAction<any>>;
        },
    ) {
        super(input);
        const conditions =
            (input && input.promotionConditions) || getConfig().promotionOptions.promotionConditions || [];
        const actions =
            (input && input.promotionActions) || getConfig().promotionOptions.promotionActions || [];
        this.allConditions = conditions.reduce((hash, o) => ({ ...hash, [o.code]: o }), {});
        this.allActions = actions.reduce((hash, o) => ({ ...hash, [o.code]: o }), {});
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    @Column({ type: Date, nullable: true })
    deletedAt: Date | null;

    @Column({ type: Date, nullable: true })
    startsAt: Date | null;

    @Column({ type: Date, nullable: true })
    endsAt: Date | null;

    @Column({ nullable: true })
    couponCode: string;

    @Column({ nullable: true })
    perCustomerUsageLimit: number;

    @Column({ nullable: true })
    usageLimit: number;

    name: LocaleString;

    description: LocaleString;

    @OneToMany(type => PromotionTranslation, translation => translation.base, { eager: true })
    translations: Array<Translation<Promotion>>;

    @Column() enabled: boolean;

    @ManyToMany(type => Channel, channel => channel.promotions)
    // The junction table is owned by the channel assignment entity, which manages its schema.
    @JoinTable({ synchronize: false })
    channels: Channel[];

    // Declared explicitly: TypeORM 1.1.1+ defaults an undeclared inverse junction FK rule to CASCADE (#5594).
    @ManyToMany(type => Order, order => order.promotions, { onDelete: 'NO ACTION', onUpdate: 'NO ACTION' })
    orders: Order[];

    @Column(type => CustomPromotionFields)
    customFields: CustomPromotionFields;

    /**
     * @description
     * Returns the values of the Promotion's Store-scoped custom fields in a Channel, or `undefined` if
     * it is not assigned to that Channel. A Promotion loaded with a RequestContext already has the
     * values of its Channel on `customFields`: see {@link ChannelAssignmentService.getChannelCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getChannelCustomFields(
        ctx: RequestContext,
        options?: ChannelCustomFieldsOptions<CustomPromotionFields>,
    ): Promise<Partial<CustomPromotionFields> | undefined> {
        return readChannelCustomFields(ctx, Promotion, this, options);
    }

    @Column('simple-json') conditions: ConfigurableOperation[];

    @Column('simple-json') actions: ConfigurableOperation[];

    /**
     * @description
     * The PriorityScore is used to determine the sequence in which multiple promotions are tested
     * on a given order. A higher number moves the Promotion towards the end of the sequence.
     *
     * The score is derived from the sum of the priorityValues of the PromotionConditions and
     * PromotionActions comprising this Promotion.
     *
     * An example illustrating the need for a priority is this:
     *
     *
     * Consider 2 Promotions, 1) buy 1 get one free and 2) 10% off when order total is over $50.
     * If Promotion 2 is evaluated prior to Promotion 1, then it can trigger the 10% discount even
     * if the subsequent application of Promotion 1 brings the order total down to way below $50.
     */
    @Column() priorityScore: number;

    /**
     * @description
     * Whether any of this Promotion's actions define a side effect (`onActivate` / `onDeactivate`).
     * Such a Promotion can benefit the Order without producing a price adjustment - the free gift
     * action being the canonical example - so it counts as applied even when it discounts nothing.
     *
     * @internal
     */
    get hasSideEffects(): boolean {
        return this.actions.some(action => this.allActions[action.code]?.hasSideEffects);
    }

    async apply(
        ctx: RequestContext,
        args: ApplyOrderActionArgs | ApplyOrderItemActionArgs | ApplyShippingActionArgs,
        state?: PromotionState,
    ): Promise<Adjustment | undefined> {
        let amount = 0;
        state = state || {};

        for (const action of this.actions) {
            const promotionAction = this.allActions[action.code];
            if (promotionAction instanceof PromotionItemAction) {
                if (this.isOrderItemArg(args)) {
                    const { orderLine } = args;
                    const unitAmount = await promotionAction.execute(
                        ctx,
                        orderLine,
                        action.args,
                        state,
                        this,
                    );
                    // OrderLine.getAdjustmentAmount() rounds a quoted line's discount once, on the line
                    // total and after any tax basis conversion, as the quote is rounded.
                    amount += orderLine.isQuoted()
                        ? unitAmount * orderLine.quantity
                        : roundMoney(unitAmount, orderLine.quantity);
                }
            } else if (promotionAction instanceof PromotionLineAction) {
                if (this.isOrderLineArg(args)) {
                    const { orderLine } = args;
                    const lineAmount = await promotionAction.execute(
                        ctx,
                        orderLine,
                        action.args,
                        state,
                        this,
                    );
                    amount += orderLine.isQuoted() ? lineAmount : roundMoney(lineAmount);
                }
            } else if (promotionAction instanceof PromotionOrderAction) {
                if (this.isOrderArg(args)) {
                    const { order } = args;
                    amount += roundMoney(await promotionAction.execute(ctx, order, action.args, state, this));
                }
            } else if (promotionAction instanceof PromotionShippingAction) {
                if (this.isShippingArg(args)) {
                    const { shippingLine, order } = args;
                    amount += roundMoney(
                        await promotionAction.execute(ctx, shippingLine, order, action.args, state, this),
                    );
                }
            }
        }
        if (amount !== 0) {
            return {
                amount,
                type: this.type,
                description: this.name,
                adjustmentSource: this.getSourceId(),
                data: {},
            };
        }
    }

    async test(ctx: RequestContext, order: Order): Promise<PromotionTestResult> {
        if (this.endsAt && this.endsAt < new Date()) {
            return false;
        }
        if (this.startsAt && this.startsAt > new Date()) {
            return false;
        }
        if (this.couponCode && !order.couponCodes.some(cc => couponCodesMatch(cc, this.couponCode))) {
            return false;
        }
        const promotionState: PromotionState = {};
        for (const condition of this.conditions) {
            const promotionCondition = this.allConditions[condition.code];
            if (!promotionCondition) {
                return false;
            }
            const applicableOrConditionState = await promotionCondition.check(
                ctx,
                order,
                condition.args,
                this,
            );
            if (!applicableOrConditionState) {
                return false;
            }
            if (typeof applicableOrConditionState === 'object') {
                promotionState[condition.code] = applicableOrConditionState;
            }
        }
        return promotionState;
    }

    async activate(ctx: RequestContext, order: Order) {
        for (const action of this.actions) {
            const promotionAction = this.allActions[action.code];
            await promotionAction.onActivate(ctx, order, action.args, this);
        }
    }

    async deactivate(ctx: RequestContext, order: Order) {
        for (const action of this.actions) {
            const promotionAction = this.allActions[action.code];
            await promotionAction.onDeactivate(ctx, order, action.args, this);
        }
    }

    private isShippingAction(
        value: PromotionItemAction | PromotionOrderAction | PromotionShippingAction,
    ): value is PromotionItemAction {
        return value instanceof PromotionShippingAction;
    }

    private isOrderArg(
        value: ApplyOrderItemActionArgs | ApplyOrderActionArgs | ApplyShippingActionArgs,
    ): value is ApplyOrderActionArgs {
        return !this.isOrderItemArg(value) && !this.isShippingArg(value);
    }

    private isOrderLineArg(
        value: ApplyOrderLineActionArgs | ApplyOrderActionArgs | ApplyShippingActionArgs,
    ): value is ApplyOrderLineActionArgs {
        return value.hasOwnProperty('orderLine');
    }

    private isOrderItemArg(
        value: ApplyOrderItemActionArgs | ApplyOrderActionArgs | ApplyShippingActionArgs,
    ): value is ApplyOrderItemActionArgs {
        return value.hasOwnProperty('orderLine');
    }

    private isShippingArg(
        value: ApplyOrderItemActionArgs | ApplyOrderActionArgs | PromotionShippingAction,
    ): value is ApplyShippingActionArgs {
        return value.hasOwnProperty('shippingLine');
    }
}

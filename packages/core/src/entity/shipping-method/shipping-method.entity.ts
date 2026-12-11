import { ConfigurableOperation } from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, JoinTable, ManyToMany, OneToMany } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { orderViewOfLines } from '../../common/order-pricing/order-lines-view';
import { roundMoney } from '../../common/round-money';
import { ChannelAware, Owned, SoftDeletable } from '../../common/types/common-types';
import { LocaleString, Translatable, Translation } from '../../common/types/locale-types';
import { idsAreEqual } from '../../common/utils';
import { getConfig } from '../../config/config-helpers';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { Logger } from '../../config/logger/vendure-logger';
import {
    ShippingCalculationResult,
    ShippingCalculator,
} from '../../config/shipping-method/shipping-calculator';
import { ShippingEligibilityChecker } from '../../config/shipping-method/shipping-eligibility-checker';
import { TaxOrigin } from '../../config/tax/tax-zone-strategy';
import { VendureEntity } from '../base/base.entity';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { Channel } from '../channel/channel.entity';
import { CustomShippingMethodFields } from '../custom-entity-fields';
import { OrderLine } from '../order-line/order-line.entity';
import { Order } from '../order/order.entity';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';

import { ShippingMethodTranslation } from './shipping-method-translation.entity';

/**
 * @description
 * A ShippingMethod is used to apply a shipping price to an {@link Order}. It is composed of a
 * {@link ShippingEligibilityChecker} and a {@link ShippingCalculator}. For a given Order,
 * the `checker` is used to determine whether this ShippingMethod can be used. If yes, then
 * the ShippingMethod can be applied and the `calculator` is used to determine the price of
 * shipping.
 *
 * A ShippingMethod is owned by a Store or a Seller, never globally. It ships the lines of its owner:
 * a Store's method the shop's own lines, and also the Sellers' lines when it is
 * `availableToSellers`; a Seller's method only that Seller's lines. Its checker and calculator see
 * a view of the Order made of those lines (see {@link ShippingMethod.viewOfOrder}), and it is not
 * eligible for an Order with none of them.
 *
 * @docsCategory entities
 */
@OwnerColumns()
@Entity()
export class ShippingMethod
    extends VendureEntity
    implements ChannelAware, SoftDeletable, HasCustomFields, Translatable, Owned
{
    private readonly allCheckers: { [code: string]: ShippingEligibilityChecker } = {};
    private readonly allCalculators: { [code: string]: ShippingCalculator } = {};

    constructor(input?: DeepPartial<ShippingMethod>) {
        super(input);
        const checkers = getConfig().shippingOptions.shippingEligibilityCheckers || [];
        const calculators = getConfig().shippingOptions.shippingCalculators || [];
        this.allCheckers = checkers.reduce((hash, o) => ({ ...hash, [o.code]: o }), {});
        this.allCalculators = calculators.reduce((hash, o) => ({ ...hash, [o.code]: o }), {});
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    @Column({ type: Date, nullable: true })
    deletedAt: Date | null;

    @Column() code: string;

    name: LocaleString;

    description: LocaleString;

    @Column('simple-json') checker: ConfigurableOperation;

    @Column('simple-json') calculator: ConfigurableOperation;

    @Column()
    fulfillmentHandlerCode: string;

    /**
     * @description
     * Whether a Store-owned method also ships the lines of Sellers, for goods that the marketplace
     * fulfils. Otherwise it ships only the shop's own lines. A Seller-owned method cannot set it.
     *
     * @since 4.0.0
     */
    @Column({ default: false })
    availableToSellers: boolean;

    @ManyToMany(type => Channel, channel => channel.shippingMethods)
    // The junction table is owned by the channel assignment entity, which manages its schema.
    @JoinTable({ synchronize: false })
    channels: Channel[];

    @OneToMany(type => ShippingMethodTranslation, translation => translation.base, { eager: true })
    translations: Array<Translation<ShippingMethod>>;

    @Column(type => CustomShippingMethodFields)
    customFields: CustomShippingMethodFields;

    /**
     * @description
     * Returns the values of the ShippingMethod's Store-scoped custom fields in a Channel, or `undefined` if
     * it is not assigned to that Channel. A ShippingMethod loaded with a RequestContext already has the
     * values of its Channel on `customFields`: see {@link ChannelAssignmentService.getChannelCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getChannelCustomFields(
        ctx: RequestContext,
        options?: ChannelCustomFieldsOptions<CustomShippingMethodFields>,
    ): Promise<Partial<CustomShippingMethodFields> | undefined> {
        return readChannelCustomFields(ctx, ShippingMethod, this, options);
    }

    /**
     * @description
     * Runs the ShippingCalculator and returns the cheapest of the ShippingOptions it returns, or
     * `undefined` if it returns none. Use {@link ShippingMethod.applyQuotes} to get every option.
     */
    async apply(
        ctx: RequestContext,
        order: Order,
        origin?: TaxOrigin,
    ): Promise<ShippingCalculationResult | undefined> {
        const quotes = await this.applyQuotes(ctx, order, origin);
        return quotes[0];
    }

    /**
     * @description
     * Runs the ShippingCalculator and returns every ShippingOption it returns, cheapest first.
     * A calculator which returns a single result yields an array of one. If a calculator returns
     * several results which do not each have a unique `code`, the chosen option could not be
     * identified when the Order is recalculated, so an error is logged and no options are returned:
     * the ShippingMethod is then unavailable for the Order, while other ShippingMethods still are.
     *
     * The `origin` is passed to the calculator: for a ShippingMethod of a {@link Seller}, the
     * Seller's {@link TaxOrigin}. `ShippingCalculator.getQuotes()` resolves it.
     *
     * @since 4.0.0
     */
    async applyQuotes(
        ctx: RequestContext,
        order: Order,
        origin?: TaxOrigin,
    ): Promise<ShippingCalculationResult[]> {
        const calculator = this.allCalculators[this.calculator.code];
        if (!calculator) {
            return [];
        }
        const response = await calculator.calculate(
            ctx,
            this.viewOfOrder(order),
            this.calculator.args,
            this,
            origin,
        );
        if (!response) {
            return [];
        }
        const results = Array.isArray(response) ? response : [response];
        if (1 < results.length) {
            const codes = results.map(result => result.code);
            if (codes.some(code => !code) || new Set(codes).size !== codes.length) {
                Logger.error(
                    `The ShippingCalculator "${this.calculator.code}" of ShippingMethod "${this.code}" returned ` +
                        `${results.length} results which do not each have a unique "code", so the ` +
                        'ShippingMethod is unavailable',
                );
                return [];
            }
        }
        return results
            .map(({ price, priceIncludesTax, taxRate, metadata, code, name }) => ({
                price: roundMoney(price),
                priceIncludesTax,
                taxRate,
                metadata,
                code,
                name,
            }))
            .sort((a, b) => a.price - b.price);
    }

    async test(ctx: RequestContext, order: Order): Promise<boolean> {
        const checker = this.allCheckers[this.checker.code];
        if (!checker) {
            return false;
        }
        const view = this.viewOfOrder(order);
        // An Order with lines needs one this method ships; a Seller's method needs one of the Seller's
        if (!view.lines?.length && (this.ownerSellerId != null || order.lines?.length)) {
            return false;
        }
        return checker.check(ctx, view, this.checker.args, this);
    }

    /**
     * @description
     * Whether this method ships the line: a Seller's method ships only that Seller's lines, and a
     * Store's method the shop's own lines, plus the Sellers' lines when it is `availableToSellers`.
     *
     * @since 4.0.0
     */
    shipsLine(line: OrderLine): boolean {
        if (this.ownerSellerId != null) {
            return idsAreEqual(line.sellerId, this.ownerSellerId);
        }
        return line.sellerId == null || this.availableToSellers;
    }

    /**
     * @description
     * The Order as this method sees it: a view of the lines it ships (see {@link orderViewOfLines}),
     * which is the Order itself when it ships every line. The checker and the calculator get this
     * view.
     *
     * @since 4.0.0
     */
    viewOfOrder(order: Order): Order {
        return orderViewOfLines(
            order,
            (order.lines ?? []).filter(line => this.shipsLine(line)),
        );
    }

    /**
     * This is a fix for https://github.com/vendurehq/vendure/issues/3277,
     * to prevent circular references which cause the JSON.stringify() to fail.
     */
    protected toJSON(): any {
        return omit(this, ['allCheckers', 'allCalculators'] as any);
    }
}

import { ConfigurableOperation } from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, JoinTable, ManyToMany, OneToMany } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { roundMoney } from '../../common/round-money';
import { ChannelAware, Owned, SoftDeletable } from '../../common/types/common-types';
import { LocaleString, Translatable, Translation } from '../../common/types/locale-types';
import { getConfig } from '../../config/config-helpers';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { Logger } from '../../config/logger/vendure-logger';
import {
    ShippingCalculationResult,
    ShippingCalculator,
} from '../../config/shipping-method/shipping-calculator';
import { ShippingEligibilityChecker } from '../../config/shipping-method/shipping-eligibility-checker';
import { VendureEntity } from '../base/base.entity';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { Channel } from '../channel/channel.entity';
import { CustomShippingMethodFields } from '../custom-entity-fields';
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
 * A ShippingMethod is owned by a Store or a Seller, never globally.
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
     * Whether a Store-owned method also ships the lines of Sellers. Not used yet: shipping
     * eligibility does not read it. A Seller-owned method cannot set it.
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
    async apply(ctx: RequestContext, order: Order): Promise<ShippingCalculationResult | undefined> {
        const quotes = await this.applyQuotes(ctx, order);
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
     * @since 4.0.0
     */
    async applyQuotes(ctx: RequestContext, order: Order): Promise<ShippingCalculationResult[]> {
        const calculator = this.allCalculators[this.calculator.code];
        if (!calculator) {
            return [];
        }
        const response = await calculator.calculate(ctx, order, this.calculator.args, this);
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
        if (checker) {
            return checker.check(ctx, order, this.checker.args, this);
        } else {
            return false;
        }
    }

    /**
     * This is a fix for https://github.com/vendurehq/vendure/issues/3277,
     * to prevent circular references which cause the JSON.stringify() to fail.
     */
    protected toJSON(): any {
        return omit(this, ['allCheckers', 'allCalculators'] as any);
    }
}

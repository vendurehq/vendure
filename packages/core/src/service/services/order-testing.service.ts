import { Injectable } from '@nestjs/common';
import {
    CreateAddressInput,
    ShippingMethodQuote,
    TestEligibleShippingMethodsInput,
    TestShippingMethodInput,
    TestShippingMethodQuote,
    TestShippingMethodResult,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { Instrument } from '../../common/instrument-decorator';
import { ConfigService } from '../../config/config.service';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { ShippingMethod } from '../../entity/shipping-method/shipping-method.entity';
import { ConfigArgService } from '../helpers/config-arg/config-arg.service';
import { OrderPricingRunner } from '../helpers/order-pricing/order-pricing-runner';
import { ProductPriceApplicator } from '../helpers/product-price-applicator/product-price-applicator';
import {
    ShippingCalculator,
    toShippingMethodQuote,
    toShippingOptionQuote,
} from '../helpers/shipping-calculator/shipping-calculator';
import { TranslatorService } from '../helpers/translator/translator.service';
import { setOrderLinePrices } from '../helpers/utils/set-order-line-price';

/**
 * @description
 * This service is responsible for creating temporary mock Orders against which tests can be run, such as
 * testing a ShippingMethod or Promotion.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class OrderTestingService {
    constructor(
        private connection: TransactionalConnection,
        private orderPricingRunner: OrderPricingRunner,
        private shippingCalculator: ShippingCalculator,
        private configArgService: ConfigArgService,
        private configService: ConfigService,
        private productPriceApplicator: ProductPriceApplicator,
        private translator: TranslatorService,
    ) {}

    /**
     * @description
     * Runs a given ShippingMethod configuration against a mock Order to test for eligibility and resulting
     * price.
     */
    async testShippingMethod(
        ctx: RequestContext,
        input: TestShippingMethodInput,
    ): Promise<TestShippingMethodResult> {
        const shippingMethod = new ShippingMethod({
            checker: this.configArgService.parseInputForExecution(
                'ShippingEligibilityChecker',
                input.checker,
            ),
            calculator: this.configArgService.parseInputForExecution('ShippingCalculator', input.calculator),
        });
        const mockOrder = await this.buildMockOrder(ctx, input.shippingAddress, input.lines);
        const eligible = await shippingMethod.test(ctx, mockOrder);
        const options = eligible
            ? (await shippingMethod.applyQuotes(ctx, mockOrder)).map(toShippingOptionQuote)
            : [];
        const cheapest = options[0];
        const quote: TestShippingMethodQuote | undefined = cheapest && {
            price: cheapest.price,
            priceWithTax: cheapest.priceWithTax,
            metadata: cheapest.metadata,
        };
        return {
            eligible,
            quote,
            options,
        };
    }

    /**
     * @description
     * Tests all available ShippingMethods against a mock Order and return those which are eligible. This
     * is intended to simulate a call to the `eligibleShippingMethods` query of the Shop API.
     */
    async testEligibleShippingMethods(
        ctx: RequestContext,
        input: TestEligibleShippingMethodsInput,
    ): Promise<ShippingMethodQuote[]> {
        const mockOrder = await this.buildMockOrder(ctx, input.shippingAddress, input.lines);
        const eligibleMethods = await this.shippingCalculator.getEligibleShippingMethods(ctx, mockOrder);
        return eligibleMethods
            .map(result => {
                this.translator.translate(result.method, ctx);
                return result;
            })
            .map(toShippingMethodQuote);
    }

    private async buildMockOrder(
        ctx: RequestContext,
        shippingAddress: CreateAddressInput,
        lines: Array<{ productVariantId: ID; quantity: number }>,
    ): Promise<Order> {
        const { orderItemPriceCalculationStrategy } = this.configService.orderOptions;
        const mockOrder = new Order({
            lines: [],
            surcharges: [],
            modifications: [],
        });
        mockOrder.shippingAddress = shippingAddress;
        const entries: Array<{ line: OrderLine; variant: ProductVariant }> = [];
        for (const line of lines) {
            const productVariant = await this.connection.getEntityOrThrow(
                ctx,
                ProductVariant,
                line.productVariantId,
                { relations: ['taxCategory'] },
            );
            await this.productPriceApplicator.applyChannelPriceAndTax(productVariant, ctx, mockOrder);
            const orderLine = new OrderLine({
                productVariant,
                adjustments: [],
                taxLines: [],
                quantity: line.quantity,
                taxCategory: productVariant.taxCategory,
                taxCategoryId: productVariant.taxCategoryId,
            });
            mockOrder.lines.push(orderLine);
            entries.push({ line: orderLine, variant: productVariant });
        }
        await setOrderLinePrices(ctx, orderItemPriceCalculationStrategy, mockOrder, entries);
        mockOrder.shippingLines = [
            new ShippingLine({
                listPrice: 0,
                listPriceIncludesTax: ctx.channel.pricesIncludeTax,
                taxLines: [],
                adjustments: [],
            }),
        ];
        // The lines were priced above, so step 1 is skipped. The mock Order has no IDs: the
        // runner matches its parts by position.
        await this.orderPricingRunner.priceOrder(ctx, mockOrder, {
            changedLineIds: [],
            priceLines: false,
            reason: 'recalculation',
            options: {},
            promotions: [],
        });
        return mockOrder;
    }
}

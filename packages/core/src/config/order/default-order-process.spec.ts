import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { UnpurchasableOrderLinesError } from '../../common/error/errors';
import { Injector } from '../../common/injector';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { OrderService } from '../../service/services/order.service';

import { configureDefaultOrderProcess, DefaultOrderProcessOptions } from './default-order-process';

/**
 * The check of the Order's lines on the transition from AddingItems to ArrangingPayment. The
 * other checks of the transition are turned off, and the coupon check that follows the line check
 * throws, so that a test can see whether the transition got past the line check.
 */
describe('DefaultOrderProcess line check', () => {
    const outOfStock = new OrderLine({ id: 1, productVariantId: 11, notPurchasableReason: 'OUT_OF_STOCK' });
    const unavailable = new OrderLine({
        id: 2,
        productVariantId: 12,
        notPurchasableReason: 'NOT_IN_SALES_CHANNEL',
    });

    async function transition(options: DefaultOrderProcessOptions, failingLines: OrderLine[]) {
        const process = configureDefaultOrderProcess({
            checkAllVariantsExist: false,
            arrangingPaymentRequiresCustomer: false,
            arrangingPaymentRequiresShipping: false,
            ...options,
        });
        const orderService = {
            checkOrderLines: () => Promise.resolve(failingLines),
            revalidateCouponCodes: () => Promise.reject(new Error('passed the line check')),
            repriceOrder: () => Promise.reject(new Error('passed the line check')),
        };
        const injector = {
            get: (token: unknown) => (token === OrderService ? orderService : {}),
        } as unknown as Injector;
        await process.init?.(injector);
        const order = new Order({ id: 1, lines: [outOfStock, unavailable] });
        return process.onTransitionStart?.('AddingItems', 'ArrangingPayment', {
            ctx: RequestContext.empty(),
            order,
        });
    }

    it('refuses the transition with every failing line', async () => {
        const error = await transition({}, [outOfStock, unavailable]).catch(e => e);
        expect(error).toBeInstanceOf(UnpurchasableOrderLinesError);
        expect((error as UnpurchasableOrderLinesError).lines).toEqual([outOfStock, unavailable]);
    });

    it('lists only the lines that block when the stock requirement is off', async () => {
        const error = await transition({ arrangingPaymentRequiresStock: false }, [
            outOfStock,
            unavailable,
        ]).catch(e => e);
        expect(error).toBeInstanceOf(UnpurchasableOrderLinesError);
        expect((error as UnpurchasableOrderLinesError).lines).toEqual([unavailable]);
    });

    it('lets a line with no saleable stock through when the stock requirement is off', async () => {
        await expect(transition({ arrangingPaymentRequiresStock: false }, [outOfStock])).rejects.toThrow(
            'passed the line check',
        );
    });

    it('does not check the lines when the option is off', async () => {
        await expect(
            transition({ arrangingPaymentRequiresPurchasableLines: false }, [unavailable]),
        ).rejects.toThrow('passed the line check');
    });
});

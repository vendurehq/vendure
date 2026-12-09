import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { Channel } from '../../../entity/channel/channel.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { createRequestContext } from '../../../testing/order-test-utils';
import { RepriceOrderInput } from '../../services/order.service';

import { OrderSplitter } from './order-splitter';

describe('OrderSplitter', () => {
    const channelService = { getDefaultChannel: async () => new Channel({ id: 1 }) } as any;

    /**
     * A repository for every entity: `save` returns the entity with an id, the aggregate Order is in
     * the Channels 1 (default) and 2 (its Store), and Seller 5 has the legacy Channel 3.
     */
    function createConnection(save: (entity: any) => any = entity => ({ ...entity, id: 'new' })) {
        return {
            getRepository: () => ({
                save: async (entity: any) => save(entity),
                findOne: async () => ({ channels: [new Channel({ id: 1 }), new Channel({ id: 2 })] }),
                find: async (options: any) => (options.where.sellerId === 5 ? [new Channel({ id: 3 })] : []),
                createQueryBuilder: () => ({
                    relation: () => ({ of: () => ({ add: async () => undefined }) }),
                }),
            }),
        } as any;
    }

    function createConfig(partialOrder: Record<string, unknown>) {
        return {
            orderOptions: {
                orderSellerStrategy: { splitOrder: () => [{ sellerId: 5, ...partialOrder }] },
                orderCodeStrategy: { generate: () => 'CODE' },
            },
        } as any;
    }

    const aggregateOrder = () =>
        ({
            id: 'O1',
            storeId: 2,
            marketId: 7,
            salesChannelId: 8,
            currencyCode: CurrencyCode.USD,
            sellerOrders: [],
        }) as any;

    // #2649 — the chosen ShippingOption must be kept on the seller Orders
    it('copies the chosen ShippingOption onto the ShippingLines of seller Orders', async () => {
        const savedShippingLines: ShippingLine[] = [];
        const shippingLine = new ShippingLine({
            id: 'SL1',
            shippingMethodId: 'SM1',
            listPrice: 1500,
            listPriceIncludesTax: false,
            adjustments: [],
            taxLines: [],
            shippingOptionCode: 'next-day',
            shippingOptionName: 'Next day',
        });
        const splitter = new OrderSplitter(
            createConnection(entity => {
                if (entity instanceof ShippingLine) {
                    savedShippingLines.push(entity);
                }
                return { ...entity, id: `new-${savedShippingLines.length}` };
            }),
            createConfig({ state: 'ArrangingPayment', lines: [], shippingLines: [shippingLine] }),
            channelService,
            { repriceOrder: async () => undefined } as any,
        );

        await splitter.createSellerOrders(
            createRequestContext({ pricesIncludeTax: false }),
            aggregateOrder(),
        );

        expect(savedShippingLines).toHaveLength(1);
        expect(savedShippingLines[0]).toMatchObject({
            shippingMethodId: 'SM1',
            listPrice: 1500,
            shippingOptionCode: 'next-day',
            shippingOptionName: 'Next day',
        });
    });

    it('puts each seller Order in the Store, Market and SalesChannel of the aggregate, with its Seller', async () => {
        const savedOrders: Order[] = [];
        const pricedIn: RequestContext[] = [];
        const splitter = new OrderSplitter(
            createConnection(entity => {
                if (entity instanceof Order) {
                    savedOrders.push(entity);
                }
                return { ...entity, id: 'new' };
            }),
            createConfig({ state: 'ArrangingPayment', lines: [], shippingLines: [] }),
            channelService,
            {
                repriceOrder: async (ctx: RequestContext) => {
                    pricedIn.push(ctx);
                },
            } as any,
        );
        const aggregateCtx = createRequestContext({ pricesIncludeTax: false });

        await splitter.createSellerOrders(aggregateCtx, aggregateOrder());

        expect(savedOrders).toHaveLength(1);
        expect(savedOrders[0]).toMatchObject({ storeId: 2, marketId: 7, salesChannelId: 8, sellerId: 5 });
        // The aggregate's Channels, and the Seller's own
        expect(savedOrders[0].channels.map(c => c.id)).toEqual([1, 2, 3]);
        // OrderService scopes the context to the seller Order's Store and Market
        expect(pricedIn).toEqual([aggregateCtx]);
    });

    it("prices each seller Order as a split run, with the aggregate's paid lines as previous", async () => {
        const aggregateLine = new OrderLine({
            id: 'L1',
            quantity: 2,
            productVariantId: 'V1',
            listPrice: 1000,
            listPriceIncludesTax: true,
            adjustments: [],
            taxLines: [{ description: 'VAT', taxRate: 20, amount: 333 }],
            charges: [],
        });
        Object.assign(aggregateLine, {
            linePrice: 1667,
            linePriceWithTax: 2000,
            unitPrice: 833,
            unitPriceWithTax: 1000,
            discountedUnitPrice: 833,
            discountedUnitPriceWithTax: 1000,
            proratedUnitPrice: 833,
            proratedUnitPriceWithTax: 1000,
        });
        const runs: Array<{ order: any; input: RepriceOrderInput }> = [];
        const splitter = new OrderSplitter(
            createConnection(entity => ({
                ...entity,
                id: entity instanceof OrderLine ? 'L1-copy' : 'S1',
            })),
            createConfig({ state: 'PaymentSettled', lines: [aggregateLine], shippingLines: [] }),
            channelService,
            {
                repriceOrder: async (
                    _ctx: RequestContext,
                    sellerOrder: any,
                    repriceInput: RepriceOrderInput,
                ) => {
                    runs.push({ order: sellerOrder, input: repriceInput });
                },
            } as any,
        );

        await splitter.createSellerOrders(
            createRequestContext({ pricesIncludeTax: false }),
            aggregateOrder(),
        );

        expect(runs).toHaveLength(1);
        const [{ order, input }] = runs;
        expect(order.lines[0]).toMatchObject({ id: 'L1-copy', listPrice: 1000, listPriceIncludesTax: true });
        expect(input.reason).toBe('split');
        // OrderService sets the seller Order's shipping options
        expect(input.options).toBeUndefined();
        expect(input.previous?.lines).toEqual([
            {
                orderLineId: 'L1-copy',
                linePrice: 1667,
                linePriceWithTax: 2000,
                adjustments: [],
                charges: [],
                taxLines: [{ description: 'VAT', taxRate: 20, amount: 333 }],
                unitPrice: 833,
                unitPriceWithTax: 1000,
                discountedUnitPrice: 833,
                discountedUnitPriceWithTax: 1000,
                proratedUnitPrice: 833,
                proratedUnitPriceWithTax: 1000,
            },
        ]);
    });
});

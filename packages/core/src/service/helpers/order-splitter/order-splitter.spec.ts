import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { Asset } from '../../../entity/asset/asset.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { createRequestContext } from '../../../testing/order-test-utils';
import { RepriceOrderInput } from '../../services/order.service';

import { OrderSplitter } from './order-splitter';

describe('OrderSplitter', () => {
    /**
     * A repository for every entity: `save` returns the entity with an id, and `findOne` finds the
     * stored line.
     */
    function createConnection(
        save: (entity: any) => any = entity => ({ ...entity, id: 'new' }),
        findOne: () => Promise<OrderLine | null> = async () => null,
    ) {
        return {
            getRepository: () => ({
                save: async (entity: any) => save(entity),
                findOne,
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

    describe('image of a line', () => {
        async function splitLine(line: OrderLine, storedLine: OrderLine | null) {
            const savedLines: OrderLine[] = [];
            const findOne = vi.fn(async () => storedLine);
            const splitter = new OrderSplitter(
                createConnection(entity => {
                    if (entity instanceof OrderLine) {
                        savedLines.push(entity);
                    }
                    return { ...entity, id: 'new' };
                }, findOne),
                createConfig({ state: 'ArrangingPayment', lines: [line], shippingLines: [] }),
                { repriceOrder: async () => undefined } as any,
            );
            await splitter.createSellerOrders(
                createRequestContext({ pricesIncludeTax: false }),
                aggregateOrder(),
            );
            expect(savedLines).toHaveLength(1);
            return { savedLine: savedLines[0], findOne };
        }

        const featuredAsset = new Asset({ id: 'A1' });
        const createLine = (input: Partial<OrderLine> = {}) =>
            new OrderLine({ id: 'L1', quantity: 1, adjustments: [], taxLines: [], charges: [], ...input });

        it('copies a loaded image without a query', async () => {
            const { savedLine, findOne } = await splitLine(createLine({ featuredAsset }), null);
            expect(savedLine.featuredAsset).toBe(featuredAsset);
            expect(findOne).not.toHaveBeenCalled();
        });

        it('loads the image when the Order was loaded without it', async () => {
            const { savedLine } = await splitLine(createLine(), createLine({ featuredAsset }));
            expect(savedLine.featuredAsset).toBe(featuredAsset);
        });

        it('copies a line which has no image', async () => {
            const { savedLine } = await splitLine(createLine(), createLine());
            expect(savedLine.featuredAsset).toBeUndefined();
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

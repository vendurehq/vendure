import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { Channel } from '../../../entity/channel/channel.entity';
import { Market } from '../../../entity/market/market.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Store } from '../../../entity/store/store.entity';
import { createRequestContext } from '../../../testing/order-test-utils';
import { RepriceOrderInput } from '../../services/order.service';

import { RequestContextService } from '../request-context/request-context.service';

import { OrderSplitter } from './order-splitter';

describe('OrderSplitter', () => {
    // A seller Order records a Market of the seller's Store in the Order's currency
    const sellerMarketService = {
        findOrCreateForCurrency: async (_ctx: RequestContext, storeId: number, currencyCode: CurrencyCode) =>
            new Market({ id: storeId, storeId, currencyCode }),
    } as any;

    // #2649 — the chosen ShippingOption must be kept on the seller Orders
    it('copies the chosen ShippingOption onto the ShippingLines of seller Orders', async () => {
        const savedShippingLines: ShippingLine[] = [];
        const repository = {
            save: async (entity: any) => {
                if (entity instanceof ShippingLine) {
                    savedShippingLines.push(entity);
                }
                return { ...entity, id: `new-${savedShippingLines.length}` };
            },
            createQueryBuilder: () => ({
                relation: () => ({ of: () => ({ add: async () => undefined }) }),
            }),
        };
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
        const channelService = {
            getDefaultChannel: async () => ({ id: 1 }),
            getStoreMarkets: async () => [],
            findOne: async () => new Channel({ id: 2, code: 'seller' }),
            getStoreMirror: async () => ({
                store: new Store({ id: 2 }),
                market: new Market({ id: 2, currencyCode: CurrencyCode.USD }),
                salesChannel: new SalesChannel({ id: 2, storeId: 2 }),
            }),
        } as any;
        const splitter = new OrderSplitter(
            { getRepository: () => repository } as any,
            {
                orderOptions: {
                    orderSellerStrategy: {
                        splitOrder: () => [
                            {
                                channelId: 2,
                                state: 'ArrangingPayment',
                                lines: [],
                                shippingLines: [shippingLine],
                            },
                        ],
                    },
                    orderCodeStrategy: { generate: () => 'CODE' },
                },
            } as any,
            channelService,
            { repriceOrder: async () => undefined } as any,
            new RequestContextService(channelService, {} as any, {} as any, {} as any),
            sellerMarketService,
        );

        await splitter.createSellerOrders(createRequestContext({ pricesIncludeTax: false }), {
            id: 'O1',
            sellerOrders: [],
        } as any);

        expect(savedShippingLines).toHaveLength(1);
        expect(savedShippingLines[0]).toMatchObject({
            shippingMethodId: 'SM1',
            listPrice: 1500,
            shippingOptionCode: 'next-day',
            shippingOptionName: 'Next day',
        });
    });

    it('prices each seller Order in the Store and Market of its seller Channel, keeping the language and currency', async () => {
        const sellerChannel = new Channel({
            id: 2,
            code: 'seller',
            defaultLanguageCode: LanguageCode.de,
            defaultCurrencyCode: CurrencyCode.EUR,
        });
        const sellerStore = new Store({ id: 2, code: 'seller-store' });
        // The seller's Market sells in the buyer's currency
        const sellerMarket = new Market({ id: 2, code: 'seller-market', currencyCode: CurrencyCode.USD });
        const sellerSalesChannel = new SalesChannel({ id: 2, storeId: 2, code: 'seller-sales-channel' });
        const pricedIn: RequestContext[] = [];
        const channelService = {
            getDefaultChannel: async () => ({ id: 1 }),
            getStoreMarkets: async () => [],
            findOne: async () => sellerChannel,
            getStoreMirror: async (_ctx: unknown, id: unknown) =>
                id === 2
                    ? { store: sellerStore, market: sellerMarket, salesChannel: sellerSalesChannel }
                    : {},
        } as any;
        const splitter = new OrderSplitter(
            {
                getRepository: () => ({
                    save: async (entity: any) => ({ ...entity, id: 'new' }),
                    createQueryBuilder: () => ({
                        relation: () => ({ of: () => ({ add: async () => undefined }) }),
                    }),
                }),
            } as any,
            {
                orderOptions: {
                    orderSellerStrategy: {
                        splitOrder: () => [
                            { channelId: 2, state: 'ArrangingPayment', lines: [], shippingLines: [] },
                        ],
                    },
                    orderCodeStrategy: { generate: () => 'CODE' },
                },
            } as any,
            channelService,
            {
                repriceOrder: async (ctx: RequestContext) => {
                    pricedIn.push(ctx);
                },
            } as any,
            new RequestContextService(channelService, {} as any, {} as any, {} as any),
            sellerMarketService,
        );
        const aggregateCtx = createRequestContext({ pricesIncludeTax: false });

        await splitter.createSellerOrders(aggregateCtx, { id: 'O1', sellerOrders: [] } as any);

        expect(pricedIn).toHaveLength(1);
        const [sellerCtx] = pricedIn;
        expect(sellerCtx.channelId).toBe(2);
        expect(sellerCtx.store).toBe(sellerStore);
        expect(sellerCtx.storeId).toBe(2);
        expect(sellerCtx.market).toBe(sellerMarket);
        expect(sellerCtx.marketId).toBe(2);
        expect(sellerCtx.salesChannelId).toBe(2);
        expect(sellerCtx.languageCode).toBe(aggregateCtx.languageCode);
        expect(sellerCtx.currencyCode).toBe(aggregateCtx.currencyCode);
        expect(aggregateCtx.storeId).toBe(1);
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
        const channelService = {
            getDefaultChannel: async () => ({ id: 1 }),
            getStoreMarkets: async () => [],
            findOne: async () => new Channel({ id: 2, code: 'seller' }),
            getStoreMirror: async () => ({
                store: new Store({ id: 2 }),
                market: new Market({ id: 2, currencyCode: CurrencyCode.USD }),
                salesChannel: new SalesChannel({ id: 2, storeId: 2 }),
            }),
        } as any;
        const splitter = new OrderSplitter(
            {
                getRepository: () => ({
                    save: async (entity: any) => ({
                        ...entity,
                        id: entity instanceof OrderLine ? 'L1-copy' : 'S1',
                    }),
                    createQueryBuilder: () => ({
                        relation: () => ({ of: () => ({ add: async () => undefined }) }),
                    }),
                }),
            } as any,
            {
                orderOptions: {
                    orderSellerStrategy: {
                        splitOrder: () => [
                            {
                                channelId: 2,
                                state: 'PaymentSettled',
                                lines: [aggregateLine],
                                shippingLines: [],
                            },
                        ],
                    },
                    orderCodeStrategy: { generate: () => 'CODE' },
                },
            } as any,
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
            new RequestContextService(channelService, {} as any, {} as any, {} as any),
            sellerMarketService,
        );

        await splitter.createSellerOrders(createRequestContext({ pricesIncludeTax: false }), {
            id: 'O1',
            sellerOrders: [],
        } as any);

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

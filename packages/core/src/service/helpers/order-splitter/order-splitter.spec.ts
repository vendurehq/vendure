import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { Channel } from '../../../entity/channel/channel.entity';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Store } from '../../../entity/store/store.entity';
import { createRequestContext } from '../../../testing/order-test-utils';

import { RequestContextService } from '../request-context/request-context.service';

import { OrderSplitter } from './order-splitter';

describe('OrderSplitter', () => {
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
            findOne: async () => new Channel({ id: 2, code: 'seller' }),
            getStoreMirror: async () => ({
                store: new Store({ id: 2 }),
                market: new Market({ id: 2 }),
                salesChannel: new SalesChannel({ id: 2 }),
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
            { applyPriceAdjustments: async () => undefined } as any,
            new RequestContextService(channelService, {} as any, {} as any, {} as any),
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
        const sellerMarket = new Market({ id: 2, code: 'seller-market' });
        const sellerSalesChannel = new SalesChannel({ id: 2, code: 'seller-sales-channel' });
        const pricedIn: RequestContext[] = [];
        const channelService = {
            getDefaultChannel: async () => ({ id: 1 }),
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
                applyPriceAdjustments: async (ctx: RequestContext) => {
                    pricedIn.push(ctx);
                },
            } as any,
            new RequestContextService(channelService, {} as any, {} as any, {} as any),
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
});

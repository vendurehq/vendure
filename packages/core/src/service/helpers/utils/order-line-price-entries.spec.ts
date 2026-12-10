import DataLoader from 'dataloader';
import { describe, expect, it, vi } from 'vitest';

import { TransactionalConnection } from '../../../connection/transactional-connection';
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { createRequestContext } from '../../../testing/order-test-utils';

import { getOrderLinePriceEntries } from './order-line-price-entries';

describe('getOrderLinePriceEntries()', () => {
    it('fans out priceVariant across all lines and kit groups in a single tick so DataLoaders batch', async () => {
        const kitVariant = new ProductVariant({ id: 100, listPrice: 500 });
        const group = new OrderLineGroup({ id: 10, productVariant: kitVariant, sellerId: null });
        const line1 = new OrderLine({
            id: 1,
            productVariant: new ProductVariant({ id: 1 }),
            sellerId: null,
        });
        const line2 = new OrderLine({
            id: 2,
            productVariant: new ProductVariant({ id: 2 }),
            sellerId: 5,
            groupId: 10,
        });
        const line3 = new OrderLine({
            id: 3,
            productVariant: new ProductVariant({ id: 3 }),
            sellerId: null,
            groupId: 10,
        });

        const connection = {
            getRepository: () => ({
                find: vi.fn(async () => [group]),
            }),
        } as unknown as TransactionalConnection;

        const batchFn = vi.fn(async (variants: readonly ProductVariant[]) =>
            variants.map(v => new ProductVariant({ ...v, listPrice: Number(v.id) * 100 })),
        );
        const loader = new DataLoader<ProductVariant, ProductVariant>(batchFn, { cache: false });

        const entries = await getOrderLinePriceEntries(
            createRequestContext({ pricesIncludeTax: false }),
            connection,
            [line1, line2, line3],
            variant => loader.load(variant),
            line => line.id === 1,
        );

        // Kit variant + all 3 line variants loaded in ONE DataLoader batch
        expect(batchFn).toHaveBeenCalledTimes(1);
        expect(batchFn.mock.calls[0][0].map(v => v.id)).toEqual([100, 1, 2, 3]);

        // Output order and kit attachment preserved
        expect(entries.map(e => e.line.id)).toEqual([1, 2, 3]);
        expect(entries.map(e => e.variant.listPrice)).toEqual([100, 200, 300]);
        expect(entries.map(e => e.isNewLine)).toEqual([true, false, false]);
        expect(entries[0].kit).toBeUndefined();
        expect(entries[1].kit?.variant.listPrice).toBe(10000);
        expect(entries[2].kit?.variant.listPrice).toBe(10000);
    });
});

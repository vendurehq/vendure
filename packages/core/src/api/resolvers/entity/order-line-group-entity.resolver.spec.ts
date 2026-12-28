import { beforeAll, describe, expect, it, vi } from 'vitest';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { Asset } from '../../../entity/asset/asset.entity';
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { EntityLoaderService } from '../../../service/helpers/entity-loader/entity-loader.service';
import { RequestContext } from '../../common/request-context';

import { OrderLineGroupEntityResolver } from './order-line-group-entity.resolver';

describe('OrderLineGroupEntityResolver', () => {
    const resolver = new OrderLineGroupEntityResolver(null as any);
    const ctx = {} as RequestContext;

    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    function groupOf(quantity: number, linePrices: number[]) {
        return new OrderLineGroup({
            quantity,
            lines: linePrices.map(linePrice => new OrderLine({ quantity, groupQuantity: 1, linePrice })),
        });
    }

    it('rounds a unit price that ends in .5 from the exact sum of the line prices', async () => {
        // 144105 / 6 = 24017.5, but the sum of the three quotients is 24017.499999999996
        const group = groupOf(6, [91753, 13476, 38876]);

        expect(await resolver.unitPrice(ctx, group)).toBe(24018);
    });

    it('batches productVariant, featuredAsset, and lines across multiple groups via DataLoader', async () => {
        const variantFind = vi
            .fn()
            .mockResolvedValue([new ProductVariant({ id: 101 }), new ProductVariant({ id: 102 })]);
        const assetFind = vi
            .fn()
            .mockResolvedValue([
                new Asset({ id: 201, preview: 'a.jpg' }),
                new Asset({ id: 202, preview: 'b.jpg' }),
            ]);
        const groupFind = vi.fn().mockResolvedValue([
            new OrderLineGroup({
                id: 1,
                lines: [new OrderLine({ quantity: 2, groupQuantity: 1, linePrice: 200 })],
            }),
            new OrderLineGroup({
                id: 2,
                lines: [new OrderLine({ quantity: 1, groupQuantity: 1, linePrice: 500 })],
            }),
        ]);
        const connection = {
            getRepository: (_ctx: RequestContext, entity: unknown) => {
                if (entity === ProductVariant) return { find: variantFind };
                if (entity === Asset) return { find: assetFind };
                if (entity === OrderLineGroup) return { find: groupFind };
                throw new Error('unexpected entity');
            },
        };
        const batchedResolver = new OrderLineGroupEntityResolver(
            new EntityLoaderService(connection as any, new RequestContextCacheService()),
        );
        const reqCtx = {} as RequestContext;
        const g1 = new OrderLineGroup({ id: 1, productVariantId: 101, featuredAssetId: 201 });
        const g2 = new OrderLineGroup({ id: 2, productVariantId: 102, featuredAssetId: 202 });

        const [v1, v2, a1, a2, p1, p2, lp1, lp2] = await Promise.all([
            batchedResolver.productVariant(reqCtx, g1),
            batchedResolver.productVariant(reqCtx, g2),
            batchedResolver.featuredAsset(reqCtx, g1),
            batchedResolver.featuredAsset(reqCtx, g2),
            batchedResolver.unitPrice(reqCtx, g1),
            batchedResolver.unitPrice(reqCtx, g2),
            batchedResolver.linePrice(reqCtx, g1),
            batchedResolver.linePrice(reqCtx, g2),
        ]);

        expect(v1.id).toBe(101);
        expect(v2.id).toBe(102);
        expect(a1?.id).toBe(201);
        expect(a2?.id).toBe(202);
        expect(p1).toBe(100);
        expect(p2).toBe(500);
        expect(lp1).toBe(200);
        expect(lp2).toBe(500);
        expect(variantFind).toHaveBeenCalledTimes(1);
        expect(assetFind).toHaveBeenCalledTimes(1);
        expect(groupFind).toHaveBeenCalledTimes(1);
    });
});

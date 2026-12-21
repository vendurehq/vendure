import { describe, expect, it, vi } from 'vitest';

import { EntityOwner } from '../../../connection/types';
import { Order } from '../../../entity/order/order.entity';
import { RequestContext } from '../../common/request-context';

import { OrderAdminEntityResolver } from './order-entity.resolver';

describe('OrderAdminEntityResolver', () => {
    const order = new Order({ id: 1 });
    const ownSellerOrder = new Order({ id: 2, sellerId: 10, storeId: 2 });
    const otherSellerOrder = new Order({ id: 3, sellerId: 11, storeId: 3 });

    function resolverWith(sellerOrders: Order[]) {
        const orderService = { getSellerOrders: vi.fn().mockResolvedValue(sellerOrders) };
        return new OrderAdminEntityResolver(orderService as any, null as any, null as any, null as any);
    }

    function sellerCtx(userHasPermissions: (...args: unknown[]) => boolean) {
        return { isSellerContext: true, sellerId: 10, userHasPermissions } as unknown as RequestContext;
    }

    describe('sellerOrders', () => {
        it("returns a Seller context its own Seller's Orders when it holds ReadOrder for the Seller", async () => {
            const userHasPermissions = vi.fn().mockReturnValue(true);
            const result = await resolverWith([ownSellerOrder, otherSellerOrder]).sellerOrders(
                sellerCtx(userHasPermissions),
                order,
            );

            expect(result).toEqual([ownSellerOrder]);
            expect(userHasPermissions).toHaveBeenCalledWith(['ReadOrder'], { kind: 'seller', sellerId: 10 });
        });

        it('returns nothing to a Seller context without ReadOrder for the Seller', async () => {
            const result = await resolverWith([ownSellerOrder, otherSellerOrder]).sellerOrders(
                sellerCtx(() => false),
                order,
            );

            expect(result).toEqual([]);
        });

        it('returns the Orders in Stores where the user holds ReadOrder to any other context', async () => {
            const ctx = {
                isSellerContext: false,
                userHasPermissions: vi.fn(
                    (_permissions: string[], target: EntityOwner) =>
                        target.kind === 'store' && target.storeId === 3,
                ),
            } as unknown as RequestContext;
            const result = await resolverWith([ownSellerOrder, otherSellerOrder]).sellerOrders(ctx, order);

            expect(result).toEqual([otherSellerOrder]);
        });
    });
});

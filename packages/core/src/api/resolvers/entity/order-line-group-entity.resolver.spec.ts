import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../../config/config-helpers';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
import { RequestContext } from '../../common/request-context';

import { OrderLineGroupEntityResolver } from './order-line-group-entity.resolver';

describe('OrderLineGroupEntityResolver', () => {
    const resolver = new OrderLineGroupEntityResolver(null as any, null as any);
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
});

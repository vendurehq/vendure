import { describe, expect, it, vi } from 'vitest';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { createRequestContext } from '../../../testing/order-test-utils';

import { getKitUnitsByGroup, KitLines } from './kit-lines';

function kitLine(groupId: string | null, quantity: number, groupQuantity: number | null): OrderLine {
    return new OrderLine({ groupId, quantity, groupQuantity });
}

describe('getKitUnitsByGroup', () => {
    it('divides the quantity of each line by its units per kit', () => {
        const units = getKitUnitsByGroup([kitLine('g1', 2, 1), kitLine('g1', 4, 2), kitLine('g2', 3, 3)]);

        expect(units.get('g1')).toBe(2);
        expect(units.get('g2')).toBe(1);
    });

    it('counts only whole kits when units of a line are cancelled', () => {
        // 2 kits of 1 body + 2 batteries, then 1 battery cancelled
        const units = getKitUnitsByGroup([kitLine('g1', 2, 1), kitLine('g1', 3, 2)]);

        expect(units.get('g1')).toBe(1);
    });

    it('ignores lines which are not part of a kit', () => {
        expect(getKitUnitsByGroup([kitLine(null, 5, null)]).size).toBe(0);
    });
});

describe('KitLines', () => {
    const ctx = createRequestContext({ pricesIncludeTax: false });

    function createKitLines(groups: Record<string, string>) {
        const findOne = vi.fn(async ({ where }: any) =>
            groups[where.id] ? { id: where.id, productVariantId: groups[where.id] } : null,
        );
        const cache = new Map<string, unknown>();
        const injector = {
            get: (token: unknown) => {
                if (token === TransactionalConnection) {
                    return { getRepository: () => ({ findOne }) };
                }
                if (token === RequestContextCacheService) {
                    return {
                        get: (_ctx: unknown, key: string, getDefault: () => unknown) => {
                            if (!cache.has(key)) cache.set(key, getDefault());
                            return cache.get(key);
                        },
                    };
                }
            },
        };
        const kitLines = new KitLines();
        kitLines.init(injector as any);
        return { kitLines, findOne };
    }

    it('returns the ProductVariant of the kit, and loads each group once in a request', async () => {
        const { kitLines, findOne } = createKitLines({ g1: 'kit1' });

        expect(await kitLines.getKitVariantId(ctx, kitLine('g1', 1, 1))).toBe('kit1');
        expect(await kitLines.getKitVariantId(ctx, kitLine('g1', 2, 2))).toBe('kit1');
        expect(findOne).toHaveBeenCalledTimes(1);
    });

    it('returns null for a line which is not part of a kit, without a query', async () => {
        const { kitLines, findOne } = createKitLines({});

        expect(await kitLines.getKitVariantId(ctx, kitLine(null, 1, null))).toBeNull();
        expect(findOne).not.toHaveBeenCalled();
    });
});

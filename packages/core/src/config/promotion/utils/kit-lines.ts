import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { Injector } from '../../../common/injector';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';

/**
 * @description
 * Finds the kit of an {@link OrderLine} for the promotion conditions and actions. A line of a kit
 * (see {@link OrderLineGroup}) has a `groupId`, but the Order which a promotion gets does not have
 * the groups loaded. The ProductVariant of a group does not change, so the lookup is cached for
 * the request.
 */
export class KitLines {
    private connection: TransactionalConnection;
    private requestCache: RequestContextCacheService;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.requestCache = injector.get(RequestContextCacheService);
    }

    /**
     * @description
     * Returns the id of the kit's ProductVariant, or `null` for a line which is not part of a kit.
     */
    async getKitVariantId(ctx: RequestContext, line: OrderLine): Promise<ID | null> {
        const groupId = line.groupId;
        if (groupId == null) {
            return null;
        }
        return this.requestCache.get(ctx, `KitLines.variantId.${groupId}`, async () => {
            const group = await this.connection
                .getRepository(ctx, OrderLineGroup)
                .findOne({ where: { id: groupId }, select: { id: true, productVariantId: true } });
            return group?.productVariantId ?? null;
        });
    }
}

/**
 * @description
 * Returns the whole kits of each group in the lines, by `groupId`. A line has `groupQuantity`
 * units for each kit, so a kit of which some units of a line are cancelled is not counted.
 */
export function getKitUnitsByGroup(lines: OrderLine[]): Map<string, number> {
    const units = new Map<string, number>();
    for (const line of lines) {
        if (line.groupId == null) {
            continue;
        }
        const key = String(line.groupId);
        const lineUnits = Math.floor(line.quantity / (line.groupQuantity || 1));
        units.set(key, Math.min(units.get(key) ?? lineUnits, lineUnits));
    }
    return units;
}

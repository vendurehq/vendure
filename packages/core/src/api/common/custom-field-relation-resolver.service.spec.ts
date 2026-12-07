import { getMetadataArgsStorage } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { coreEntitiesMap } from '../../entity/entities';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';

import { ORDER_RECORD_ENTITIES } from './custom-field-relation-resolver.service';

/**
 * Core entities with a to-one relation to an Order or OrderLine that are not records of the Order:
 * their relation custom fields follow buyer visibility like any other entity's.
 */
const NOT_ORDER_RECORDS = new Set<string>([
    // A Session's custom fields describe the session, not its active Order
    'Session',
]);

describe('ORDER_RECORD_ENTITIES', () => {
    it('lists every core entity with a to-one relation to an Order or OrderLine', () => {
        const coreEntities = new Set<unknown>(Object.values(coreEntitiesMap));
        const withOrderRelation = new Set<string>();
        for (const relation of getMetadataArgsStorage().relations) {
            const target = relation.target as { name?: string };
            if (
                !coreEntities.has(relation.target) ||
                (relation.relationType !== 'many-to-one' && relation.relationType !== 'one-to-one')
            ) {
                continue;
            }
            const type = typeof relation.type === 'function' ? (relation.type as () => unknown)() : undefined;
            if (type === Order || type === OrderLine) {
                withOrderRelation.add(target.name as string);
            }
        }
        const unlisted = [...withOrderRelation].filter(
            name => !ORDER_RECORD_ENTITIES.has(name) && !NOT_ORDER_RECORDS.has(name),
        );
        expect(unlisted).toEqual([]);
        expect(ORDER_RECORD_ENTITIES.has(Order.name)).toBe(true);
    });
});

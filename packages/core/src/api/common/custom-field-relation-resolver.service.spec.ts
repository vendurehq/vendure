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
    'AnonymousSession',
    'AuthenticatedSession',
]);

describe('ORDER_RECORD_ENTITIES', () => {
    it('lists every core entity with a to-one relation to an Order or OrderLine', () => {
        const coreEntities = Object.values(coreEntitiesMap) as Array<{ name: string; prototype: object }>;
        const isOrderTarget = (type: unknown) => {
            // A relation can be declared with the entity class, a function returning it, or its name
            const resolved =
                typeof type === 'function' && !coreEntities.includes(type)
                    ? (type as () => unknown)()
                    : type;
            return (
                resolved === Order ||
                resolved === OrderLine ||
                resolved === Order.name ||
                resolved === OrderLine.name
            );
        };
        const withOrderRelation = new Set<string>();
        for (const relation of getMetadataArgsStorage().relations) {
            if (
                (relation.relationType !== 'many-to-one' && relation.relationType !== 'one-to-one') ||
                !isOrderTarget(relation.type)
            ) {
                continue;
            }
            // The relation can be declared on a base class which core entities extend
            const target = relation.target as { prototype: object } | string;
            for (const entity of coreEntities) {
                if (
                    target === entity ||
                    target === entity.name ||
                    (typeof target === 'function' && entity.prototype instanceof (target as any))
                ) {
                    withOrderRelation.add(entity.name);
                }
            }
        }
        const unlisted = [...withOrderRelation].filter(
            name => !ORDER_RECORD_ENTITIES.has(name) && !NOT_ORDER_RECORDS.has(name),
        );
        expect(unlisted).toEqual([]);
        expect(ORDER_RECORD_ENTITIES.has(Order.name)).toBe(true);
    });
});

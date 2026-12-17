import { describe, expect, it } from 'vitest';

import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';

import { getDryRunLineGroup, getDryRunLineGroups, setDryRunLineGroups } from './dry-run-line-groups';

describe('dry run line groups', () => {
    it('binds the lines of the result to their groups, in order', () => {
        const kitA = new OrderLineGroup({ id: 1, quantity: 3 });
        const kitB = new OrderLineGroup({ id: 2, quantity: 1 });
        const stale = new OrderLine({ id: 99 });
        kitA.lines = [stale];
        const a1 = new OrderLine({ id: 10, groupId: '1' });
        const b1 = new OrderLine({ id: 11, groupId: 2 });
        const loose = new OrderLine({ id: 12 });
        const a2 = new OrderLine({ id: 13, groupId: 1 });
        const order = new Order({ lines: [a1, b1, loose, a2] });

        setDryRunLineGroups(order, [kitA, kitB]);

        const groups = getDryRunLineGroups(order);
        expect(groups).toHaveLength(2);
        expect(groups?.[0]).toBe(kitA);
        expect(groups?.[1]).toBe(kitB);
        expect(kitA.lines).toHaveLength(2);
        expect(kitA.lines[0]).toBe(a1);
        expect(kitA.lines[1]).toBe(a2);
        expect(kitB.lines).toEqual([b1]);
        expect(getDryRunLineGroup(a1)).toBe(kitA);
        expect(getDryRunLineGroup(a2)).toBe(kitA);
        expect(getDryRunLineGroup(b1)).toBe(kitB);
        expect(getDryRunLineGroup(loose)).toBeNull();
        for (const line of order.lines) {
            expect(line.group).toBeUndefined();
        }
    });

    it('gives null for a groupId without a group, and undefined for a line of no result', () => {
        const unmatched = new OrderLine({ id: 1, groupId: 7 });
        const order = new Order({ lines: [unmatched] });

        setDryRunLineGroups(order, []);

        expect(getDryRunLineGroups(order)).toEqual([]);
        expect(getDryRunLineGroup(unmatched)).toBeNull();
        expect(getDryRunLineGroup(new OrderLine({ id: 1, groupId: 7 }))).toBeUndefined();
        expect(getDryRunLineGroups(new Order({ lines: [] }))).toBeUndefined();
    });

    it('keeps the snapshots of two results with the same ids apart', () => {
        const firstGroup = new OrderLineGroup({ id: 1, quantity: 1 });
        const secondGroup = new OrderLineGroup({ id: 1, quantity: 3 });
        const firstLine = new OrderLine({ id: 10, groupId: 1 });
        const secondLine = new OrderLine({ id: 10, groupId: 1 });
        const first = new Order({ id: 5, lines: [firstLine] });
        const second = new Order({ id: 5, lines: [secondLine] });

        setDryRunLineGroups(first, [firstGroup]);
        setDryRunLineGroups(second, [secondGroup]);

        expect(getDryRunLineGroups(first)?.[0]).toBe(firstGroup);
        expect(getDryRunLineGroups(second)?.[0]).toBe(secondGroup);
        expect(getDryRunLineGroup(firstLine)).toBe(firstGroup);
        expect(getDryRunLineGroup(secondLine)).toBe(secondGroup);
        expect(firstGroup.lines).toHaveLength(1);
        expect(firstGroup.lines[0]).toBe(firstLine);
        expect(secondGroup.lines).toHaveLength(1);
        expect(secondGroup.lines[0]).toBe(secondLine);
    });
});

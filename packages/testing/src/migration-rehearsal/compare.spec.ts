import { describe, expect, it } from 'vitest';

import { acceptGlobalWidening, acceptProductsLeavingStorefront, compareBehaviour } from './compare';
import { BehaviourSnapshot } from './types';

const storefront = (slugs: string[]) => ({
    channel: 'default',
    scope: { store: 'default', market: 'default', salesChannel: 'default' },
    totalItems: slugs.length,
    products: Object.fromEntries(slugs.map(slug => [slug, { [`${slug}-1`]: { price: 100 } }])),
});

const before: Required<BehaviourSnapshot> = {
    visibleOrders: {
        superadmin: { default: ['A', 'B'], de: ['B'] },
        'admin:head-office': { default: ['A'], de: 'forbidden' },
        'admin:dach': { default: 'forbidden', de: ['B'] },
    },
    buyerPays: { 'de ann@example.com': { lines: { mug: '100/120' }, subTotal: '100/120' } },
    orderDestinations: {
        default: {
            A: {
                type: 'Regular',
                store: 'default',
                market: 'default',
                salesChannel: 'default',
                seller: null,
                aggregateOrder: null,
                aggregateStore: null,
                lines: ['MUG-1: shop at 100'],
            },
        },
    },
    storefronts: { default: storefront(['lamp', 'mug']) },
};

const clone = <T>(snapshot: T): T => JSON.parse(JSON.stringify(snapshot));

describe('compareBehaviour()', () => {
    it('finds no difference between equal snapshots, whatever the key order', () => {
        const after = clone(before);
        after.visibleOrders = {
            'admin:dach': { de: ['B'], default: 'forbidden' },
            ...after.visibleOrders,
        };
        expect(compareBehaviour(before, after)).toEqual({ differences: [], accepted: [] });
    });

    it('names the deepest key at which the snapshots differ', () => {
        const after = clone(before);
        after.visibleOrders['admin:dach'].de = [];
        after.buyerPays['de ann@example.com'].lines.mug = '110/132';
        after.orderDestinations.default.A.store = 'de';
        expect(compareBehaviour(before, after).differences).toEqual([
            { probe: 'visibleOrders', path: ['admin:dach', 'de'], before: ['B'], after: [] },
            {
                probe: 'buyerPays',
                path: ['de ann@example.com', 'lines', 'mug'],
                before: '100/120',
                after: '110/132',
            },
            { probe: 'orderDestinations', path: ['default', 'A', 'store'], before: 'default', after: 'de' },
        ]);
    });

    it('reports keys and probes which only one snapshot has', () => {
        const after: Omit<typeof before, 'buyerPays'> & BehaviourSnapshot = clone(before);
        delete after.orderDestinations.default.A;
        after.orderDestinations.default.C = before.orderDestinations.default.A;
        delete after.buyerPays;
        const { differences } = compareBehaviour(before, after);
        expect(
            differences.map(d => [d.probe, d.path.join('/'), d.before === undefined, d.after === undefined]),
        ).toEqual([
            ['buyerPays', '', false, true],
            ['orderDestinations', 'default/A', false, true],
            ['orderDestinations', 'default/C', true, false],
        ]);
    });

    it("accepts an actor seeing what the SuperAdmin sees, as the 'global' widening", () => {
        const after = clone(before);
        after.visibleOrders['admin:head-office'] = { default: ['A', 'B'], de: ['B'] };
        after.visibleOrders['admin:dach'].default = ['A', 'B'];
        const result = compareBehaviour(before, after, {
            accepted: [acceptGlobalWidening(['admin:head-office'])],
        });
        expect(result.accepted.map(d => [d.path.join('/'), d.acceptedAs])).toEqual([
            ['admin:head-office/de', 'global widening of the default Channel administrators'],
            ['admin:head-office/default', 'global widening of the default Channel administrators'],
        ]);
        // dach is not in the list, so its widening is a difference
        expect(result.differences.map(d => d.path.join('/'))).toEqual(['admin:dach/default']);
    });

    it('does not accept a widening to less than the SuperAdmin sees', () => {
        const after = clone(before);
        after.visibleOrders['admin:head-office'].de = ['C'];
        const result = compareBehaviour(before, after, {
            accepted: [acceptGlobalWidening(['admin:head-office'])],
        });
        expect(result.differences).toEqual([
            { probe: 'visibleOrders', path: ['admin:head-office', 'de'], before: 'forbidden', after: ['C'] },
        ]);
    });

    it('accepts the named products leaving a storefront, and only those', () => {
        const after = clone(before);
        after.storefronts.default = storefront(['mug']);
        const accepted = [acceptProductsLeavingStorefront('default', ['lamp'])];
        expect(compareBehaviour(before, after, { accepted }).differences).toEqual([]);

        after.storefronts.default.products.mug['mug-1'].price = 90;
        expect(compareBehaviour(before, after, { accepted }).differences.map(d => d.path.join('/'))).toEqual([
            'default/products/mug/mug-1/price',
        ]);
        expect(
            compareBehaviour(before, after, {
                accepted: [acceptProductsLeavingStorefront('default', ['mug'])],
            }).differences.map(d => d.path.join('/')),
        ).toEqual(['default/products/lamp', 'default/products/mug/mug-1/price', 'default/totalItems']);
    });

    it('does not accept the count when the first page did not hold the whole storefront', () => {
        const base = clone(before);
        base.storefronts.default.totalItems = 3;
        const after = clone(base);
        after.storefronts.default = { ...storefront(['mug']), totalItems: 2 };
        const { differences } = compareBehaviour(base, after, {
            accepted: [acceptProductsLeavingStorefront('default', ['lamp'])],
        });
        expect(differences.map(d => d.path.join('/'))).toEqual(['default/totalItems']);
    });
});

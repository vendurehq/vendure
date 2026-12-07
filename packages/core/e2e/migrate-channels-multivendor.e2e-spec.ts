import { QueryRunner } from 'typeorm';
import { describe, expect } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { multivendor } from './fixtures/v3-channels/multivendor';
import { channelsMigrationSuite } from './utils/channels-migration-suite';

describe('migrateChannelsFromV3() with the multivendor fixture', () => {
    channelsMigrationSuite([multivendor], testConfig(), {
        multivendor: async (result, queryRunner) => {
            const q = queryHelper(queryRunner);
            // bobs-parts sells only through the marketplace; alices-wares also has its own storefront
            expect(result.preview.sellerChannels.map(c => [c.code, c.kind])).toEqual([
                ['bobs-parts', 'seller'],
                ['alices-wares', 'seller-and-store'],
            ]);
            expect(result.steps.sellerChannels?.converted).toEqual(['bobs-parts', 'alices-wares']);
            expect(result.steps.sellerChannels?.removedStores).toEqual(['bobs-parts']);
            expect(result.steps.sellerChannels?.keptStores).toEqual([]);
            expect(result.after.stores).toBe(result.preview.before.channels - 1);
            // Counted by hand from the fixture: the default Channel's order and its seller Orders
            // of bobs-parts and alices-wares, and alices-wares' own order and its seller Order
            expect(result.after.ordersByStore).toEqual({ __default_channel__: 3, 'alices-wares': 2 });
            expect(result.steps.ordersToStores?.sellerOrders).toBe(3);

            const [bob] =
                await q(`SELECT ${q.e('id')} AS ${q.e('id')}, ${q.e('sellerId')} AS ${q.e('sellerId')},
                ${q.e('token')} AS ${q.e('token')} FROM ${q.e('channel')} WHERE ${q.e('code')} = 'bobs-parts'`);
            const [alice] =
                await q(`SELECT ${q.e('id')} AS ${q.e('id')}, ${q.e('sellerId')} AS ${q.e('sellerId')}
                FROM ${q.e('channel')} WHERE ${q.e('code')} = 'alices-wares'`);
            const [defaultStore] = await q(
                `SELECT ${q.e('id')} AS ${q.e('id')} FROM ${q.e('store')} WHERE ${q.e('code')} = '__default_channel__'`,
            );

            // Bob's Products are the Seller's, with APPROVED Listings in the default Store
            const owners =
                await q(`SELECT t.${q.e('slug')} AS ${q.e('slug')}, p.${q.e('ownerStoreId')} AS ${q.e('ownerStoreId')},
                    p.${q.e('ownerSellerId')} AS ${q.e('ownerSellerId')}
                FROM ${q.e('product')} p
                INNER JOIN ${q.e('product_translation')} t ON t.${q.e('baseId')} = p.${q.e('id')}
                WHERE t.${q.e('slug')} IN ('mug', 'tshirt', 'poster') ORDER BY t.${q.e('slug')}`);
            expect(owners.map(o => [o.slug, o.ownerStoreId, String(o.ownerSellerId)])).toEqual([
                ['mug', null, String(bob.sellerId)],
                ['poster', null, String(alice.sellerId)],
                ['tshirt', null, String(bob.sellerId)],
            ]);
            const listings =
                await q(`SELECT v.${q.e('sku')} AS ${q.e('sku')}, l.${q.e('storeId')} AS ${q.e('storeId')},
                    l.${q.e('sellerId')} AS ${q.e('sellerId')}, l.${q.e('status')} AS ${q.e('status')}
                FROM ${q.e('listing')} l
                INNER JOIN ${q.e('product_variant')} v ON v.${q.e('id')} = l.${q.e('productVariantId')}
                WHERE l.${q.e('sellerId')} IS NOT NULL ORDER BY v.${q.e('sku')}, l.${q.e('storeId')}`);
            expect(listings.map(l => [l.sku, String(l.storeId), String(l.sellerId), l.status])).toEqual([
                ['MUG', String(defaultStore.id), String(bob.sellerId), 'APPROVED'],
                ['POSTER', String(defaultStore.id), String(alice.sellerId), 'APPROVED'],
                ['POSTER', String(alice.id), String(alice.sellerId), 'APPROVED'],
                ['TSHIRT', String(defaultStore.id), String(bob.sellerId), 'APPROVED'],
                ['TSHIRT-L', String(defaultStore.id), String(bob.sellerId), 'APPROVED'],
            ]);
            // Bob's base list holds the prices of his v3 Channel
            const bobPrices =
                await q(`SELECT v.${q.e('sku')} AS ${q.e('sku')}, e.${q.e('price')} AS ${q.e('price')}
                FROM ${q.e('price_list_entry')} e
                INNER JOIN ${q.e('price_list')} pl ON pl.${q.e('id')} = e.${q.e('priceListId')}
                INNER JOIN ${q.e('product_variant')} v ON v.${q.e('id')} = e.${q.e('productVariantId')}
                WHERE pl.${q.e('ownerSellerId')} = ${String(bob.sellerId)} AND pl.${q.e('isBase')} = ${q.true}
                ORDER BY v.${q.e('sku')}`);
            expect(bobPrices.map(p => [p.sku, Number(p.price)])).toEqual([
                ['MUG', 500],
                ['TSHIRT', 1000],
                ['TSHIRT-L', 1200],
            ]);

            // alice and alice-support hold one Store row and one Seller row each, and bob a Seller row
            const assignments = await q(`SELECT u.${q.e('identifier')} AS ${q.e('identifier')},
                    ra.${q.e('storeId')} AS ${q.e('storeId')}, ra.${q.e('sellerId')} AS ${q.e('sellerId')}
                FROM ${q.e('role_assignment')} ra INNER JOIN ${q.e('user')} u ON u.${q.e('id')} = ra.${q.e('userId')}
                WHERE u.${q.e('identifier')} IN ('alice@example.com', 'alice-support@example.com', 'bob@example.com')
                ORDER BY u.${q.e('identifier')}, ra.${q.e('storeId')}`);
            const scope = (a: Record<string, unknown>) =>
                a.storeId != null ? `store ${a.storeId as string}` : `seller ${a.sellerId as string}`;
            expect(assignments.map(a => `${String(a.identifier)} ${scope(a)}`).sort()).toEqual(
                [
                    `alice-support@example.com seller ${String(alice.sellerId)}`,
                    `alice-support@example.com store ${String(alice.id)}`,
                    `alice@example.com seller ${String(alice.sellerId)}`,
                    `alice@example.com store ${String(alice.id)}`,
                    `bob@example.com seller ${String(bob.sellerId)}`,
                ].sort(),
            );
            // The integration key keeps its scope: the alices-wares Store only
            const keyAssignments =
                await q(`SELECT ra.${q.e('storeId')} AS ${q.e('storeId')}, ra.${q.e('sellerId')} AS ${q.e('sellerId')}
                FROM ${q.e('role_assignment')} ra
                INNER JOIN ${q.e('api_key')} k ON k.${q.e('userId')} = ra.${q.e('userId')}`);
            expect(keyAssignments.map(scope)).toEqual([`store ${String(alice.id)}`]);

            // Bob's token is a SalesChannel of the default Store which offers only his Products
            const [salesChannel] =
                await q(`SELECT ${q.e('storeId')} AS ${q.e('storeId')}, ${q.e('assortment')} AS ${q.e('assortment')}
                FROM ${q.e('sales_channel')} WHERE ${q.e('token')} = '${String(bob.token)}'`);
            expect([String(salesChannel.storeId), salesChannel.assortment]).toEqual([
                String(defaultStore.id),
                'ONLY',
            ]);
        },
    });
});

function queryHelper(queryRunner: QueryRunner) {
    const e = (name: string) => queryRunner.connection.driver.escape(name);
    const type = queryRunner.connection.options.type;
    const q = (sql: string): Promise<Array<Record<string, unknown>>> => queryRunner.query(sql);
    return Object.assign(q, { e, true: type === 'postgres' ? 'TRUE' : '1' });
}

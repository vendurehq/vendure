import { testConfig } from '@tools/e2e/test-config';
import { DefaultSearchPlugin } from '@vendure/core';
import { QueryRunner } from 'typeorm';
import { describe, expect } from 'vitest';

import { multivendor } from './fixtures/v3-channels/multivendor';
import { reindexDocument } from './graphql/admin-definitions';
import { graphql } from './graphql/graphql-admin';
import { awaitRunningJobs } from './utils/await-running-jobs';
import { channelsMigrationSuite } from './utils/channels-migration-suite';

const storeCodesDocument = graphql(`
    query MigratedStoreCodes {
        stores {
            items {
                code
            }
            totalItems
        }
    }
`);

const updateStoreCodeDocument = graphql(`
    mutation MigratedUpdateStoreCode($input: UpdateStoreInput!) {
        updateStore(input: $input) {
            id
        }
    }
`);

const storeReadinessDocument = graphql(`
    query MigratedStoreReadiness {
        storeReadiness {
            findings {
                code
            }
        }
    }
`);

const searchJobsDocument = graphql(`
    query MigratedSearchJobs {
        jobs(options: { filter: { queueName: { eq: "update-search-index" } } }) {
            items {
                state
                error
            }
        }
    }
`);

// The search index is rebuilt after the migration, as a project does before it goes live
const fixture = {
    ...multivendor,
    config: {
        ...multivendor.config,
        plugins: [...(multivendor.config?.plugins ?? []), DefaultSearchPlugin.init({})],
    },
};

describe('migrateChannelsFromV3() with the multivendor fixture', () => {
    channelsMigrationSuite([fixture], testConfig(), {
        multivendor: async (result, queryRunner, loaded, report) => {
            const q = queryHelper(queryRunner);
            // The report leaves the Seller Channels out of the merge suggestions
            expect(report.patterns.map(p => [p.kind, p.channelCodes])).toEqual([
                ['marketplace', ['alices-wares', 'bobs-parts']],
            ]);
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
            // Alice's lists are copies of her Store's base list and of the default Store's prices.
            // Each copy keeps the public target of its original: the resolver reads only a list
            // with a target, so without it her offers had no price in either Store.
            const alicePrices =
                await q(`SELECT pl.${q.e('code')} AS ${q.e('code')}, e.${q.e('price')} AS ${q.e('price')},
                    (SELECT COUNT(*) FROM ${q.e('price_list_target')} tg
                     WHERE tg.${q.e('priceListId')} = pl.${q.e('id')} AND tg.${q.e('type')} = 'public') AS ${q.e('targets')}
                FROM ${q.e('price_list_entry')} e
                INNER JOIN ${q.e('price_list')} pl ON pl.${q.e('id')} = e.${q.e('priceListId')}
                INNER JOIN ${q.e('product_variant')} v ON v.${q.e('id')} = e.${q.e('productVariantId')}
                WHERE pl.${q.e('ownerSellerId')} = ${String(alice.sellerId)} AND v.${q.e('sku')} = 'POSTER'
                ORDER BY pl.${q.e('code')}`);
            // Sorted here as well: Postgres collations order '_' differently from SQLite and MySQL.
            const alicePriceRows = alicePrices
                .map(p => [String(p.code), Number(p.price), Number(p.targets)] as const)
                .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
            expect(alicePriceRows).toEqual([
                ['__default_channel__-usd', 2000, 1],
                ['base-usd', 2400, 1],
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
            // The Seller assignments of alices-wares hold Roles which the Seller owns: a Role which
            // the Store owned was copied, so it stays private to the Store
            const sellerRoleOwners =
                await q(`SELECT DISTINCT r.${q.e('ownerStoreId')} AS ${q.e('ownerStoreId')},
                    r.${q.e('ownerSellerId')} AS ${q.e('ownerSellerId')}
                FROM ${q.e('role_assignment')} ra INNER JOIN ${q.e('role')} r ON r.${q.e('id')} = ra.${q.e('roleId')}
                WHERE ra.${q.e('sellerId')} = ${String(alice.sellerId)}`);
            expect(sellerRoleOwners.map(r => [r.ownerStoreId, String(r.ownerSellerId)])).toEqual([
                [null, String(alice.sellerId)],
            ]);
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
            // Only the Products of Bob's variants are in its assortment
            const assortment = await q(`SELECT t.${q.e('slug')} AS ${q.e('slug')}
                FROM ${q.e('sales_channel_assortment_products_product')} a
                INNER JOIN ${q.e('product_translation')} t ON t.${q.e('baseId')} = a.${q.e('productId')}
                INNER JOIN ${q.e('sales_channel')} s ON s.${q.e('id')} = a.${q.e('salesChannelId')}
                WHERE s.${q.e('token')} = '${String(bob.token)}' ORDER BY t.${q.e('slug')}`);
            expect(assortment.map(a => a.slug)).toEqual(['mug', 'tshirt']);

            // A pure Seller's Channel has no Store, so the code which works in each Store leaves it out
            const { adminClient } = loaded;
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(null);
            const { stores } = await adminClient.query(storeCodesDocument);
            expect(stores.items.map(s => s.code)).not.toContain('bobs-parts');
            expect(stores.totalItems).toBe(stores.items.length);
            // Nor can it be updated, nor named as a Store
            const bobId = `T_${String(bob.id)}`;
            await expect(
                adminClient.query(updateStoreCodeDocument, { input: { id: bobId, code: 'renamed' } }),
            ).rejects.toThrow('No Store with the id');
            adminClient.setStoreHeader(bobId);
            try {
                await expect(adminClient.query(storeCodesDocument)).rejects.toThrow('No Store with the id');
            } finally {
                adminClient.setStoreHeader(undefined);
            }
            const { storeReadiness } = await adminClient.query(storeReadinessDocument);
            expect(storeReadiness.findings).toBeDefined();
            await adminClient.query(reindexDocument);
            await awaitRunningJobs(adminClient, 30_000);
            const { jobs } = await adminClient.query(searchJobsDocument);
            expect(jobs.items.filter(j => j.state !== 'COMPLETED')).toEqual([]);
        },
    });
});

function queryHelper(queryRunner: QueryRunner) {
    const e = (name: string) => queryRunner.connection.driver.escape(name);
    const type = queryRunner.connection.options.type;
    const q = (sql: string): Promise<Array<Record<string, unknown>>> => queryRunner.query(sql);
    return Object.assign(q, { e, true: type === 'postgres' ? 'TRUE' : '1' });
}

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CORE_JOIN_TABLES, dropLegacyChannelTables } from './v4_0_legacy_channel_tables';

const silent = { info: () => undefined, warn: () => undefined };

describe('dropLegacyChannelTables()', () => {
    let dataSource: DataSource;
    let queryRunner: QueryRunner;

    beforeEach(async () => {
        dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [] });
        await dataSource.initialize();
        queryRunner = dataSource.createQueryRunner();
        await queryRunner.query(`CREATE TABLE "channel" ("id" integer PRIMARY KEY, "code" varchar NOT NULL)`);
        await queryRunner.query(`CREATE TABLE "facet" ("id" integer PRIMARY KEY)`);
        await queryRunner.query(
            `CREATE TABLE "facet_channels_channel" (
                "facetId" integer NOT NULL REFERENCES "facet" ("id"),
                "channelId" integer NOT NULL REFERENCES "channel" ("id"),
                PRIMARY KEY ("facetId", "channelId"))`,
        );
        await queryRunner.query(`INSERT INTO "channel" VALUES (1, '__default_channel__'), (2, 'seller')`);
    });

    afterEach(async () => {
        await queryRunner?.release();
        if (dataSource?.isInitialized) {
            await dataSource.destroy();
        }
    });

    async function createJoinTable(table: string, column: string) {
        await queryRunner.query(
            `CREATE TABLE "${table}" ("${column}" integer NOT NULL,
                "channelId" integer NOT NULL REFERENCES "channel" ("id"), PRIMARY KEY ("${column}", "channelId"))`,
        );
    }

    /** The tables which migrateChannelsFromV3() writes: a Store for Channel 1, and Channel 2 a pure Seller. */
    async function migrate() {
        await queryRunner.query(`CREATE TABLE "store" ("id" integer PRIMARY KEY)`);
        await queryRunner.query(
            `CREATE TABLE "v4_seller_channel" ("channelId" integer PRIMARY KEY, "sellerId" integer, "kind" varchar(32))`,
        );
        await queryRunner.query(`INSERT INTO "store" VALUES (1)`);
        await queryRunner.query(`INSERT INTO "v4_seller_channel" VALUES (2, 1, 'seller')`);
    }

    it('drops the join tables, the Seller record and the channel table', async () => {
        await migrate();

        const result = await dropLegacyChannelTables(queryRunner, { log: silent });

        expect(result).toEqual({
            dropped: ['facet_channels_channel', 'v4_seller_channel', 'channel'],
            kept: [],
        });
        for (const table of result.dropped) {
            expect(await queryRunner.hasTable(table), table).toBe(false);
        }
        expect(await queryRunner.hasTable('facet')).toBe(true);
        // A second run finds nothing to drop
        expect(await dropLegacyChannelTables(queryRunner, { log: silent })).toEqual({
            dropped: [],
            kept: [],
        });
    });

    it('refuses to drop the channel table before the Seller detection has run', async () => {
        await expect(dropLegacyChannelTables(queryRunner, { log: silent })).rejects.toThrow(
            'Call migrateChannelsFromV3() first',
        );
        expect(await queryRunner.hasTable('facet_channels_channel')).toBe(true);
    });

    it('refuses while a Channel has no Store and is no pure Seller', async () => {
        await migrate();
        await queryRunner.query(`INSERT INTO "channel" VALUES (3, 'created-by-v3')`);

        await expect(dropLegacyChannelTables(queryRunner, { log: silent })).rejects.toThrow(
            'the Channel(s) "created-by-v3" have no Store',
        );
        expect(await queryRunner.hasTable('channel')).toBe(true);
    });

    it('keeps the channel table while another table refers to it', async () => {
        await migrate();
        await queryRunner.query(
            `CREATE TABLE "brand_links" ("id" integer PRIMARY KEY, "channelId" integer REFERENCES "channel" ("id"))`,
        );
        const warnings: string[] = [];

        const result = await dropLegacyChannelTables(queryRunner, {
            log: { info: () => undefined, warn: message => warnings.push(message) },
        });

        expect(result).toEqual({
            dropped: ['facet_channels_channel'],
            kept: [{ table: 'channel', reason: 'referenced', referencedBy: ['brand_links'] }],
        });
        expect(await queryRunner.hasTable('channel')).toBe(true);
        expect(await queryRunner.hasTable('v4_seller_channel')).toBe(true);
        expect(warnings).toEqual([
            'Kept the v3 table channel: brand_links still refer to it. Migrate or drop those, then call ' +
                'removeLegacyChannelTables() again.',
        ]);
    });

    it('refuses to drop a join table before the Seller detection has run, also while channel is kept', async () => {
        await queryRunner.query(
            `CREATE TABLE "brand_links" ("id" integer PRIMARY KEY, "channelId" integer REFERENCES "channel" ("id"))`,
        );

        await expect(dropLegacyChannelTables(queryRunner, { log: silent })).rejects.toThrow(
            'Call migrateChannelsFromV3() first',
        );
        expect(await queryRunner.hasTable('facet_channels_channel')).toBe(true);
    });

    it('keeps the join table of a StoreRecord plugin entity whose rows do not all have a Store', async () => {
        await migrate();
        await createJoinTable('shelf_channels_channel', 'shelfId');
        const warnings: string[] = [];

        const result = await dropLegacyChannelTables(queryRunner, {
            log: { info: () => undefined, warn: message => warnings.push(message) },
            pluginJoinTables: ['shelf_channels_channel'],
            withoutStoreJoinTables: ['shelf_channels_channel'],
        });

        expect(result).toEqual({
            dropped: ['facet_channels_channel'],
            kept: [
                { table: 'shelf_channels_channel', reason: 'withoutStore' },
                { table: 'channel', reason: 'referenced', referencedBy: ['shelf_channels_channel'] },
            ],
        });
        expect(await queryRunner.hasTable('shelf_channels_channel')).toBe(true);
        expect(warnings[0]).toBe(
            'Kept the v3 table shelf_channels_channel: rows of its StoreRecord entity have no Store, and it ' +
                'says which Channels they were in. Give each row its Store, then call ' +
                'removeLegacyChannelTables() again.',
        );
    });

    it('keeps the join table of a plugin entity which the entity mapping does not name', async () => {
        await migrate();
        await createJoinTable('brand_channels_channel', 'brandId');
        const warnings: string[] = [];

        const result = await dropLegacyChannelTables(queryRunner, {
            log: { info: () => undefined, warn: message => warnings.push(message) },
        });

        expect(result).toEqual({
            dropped: ['facet_channels_channel'],
            kept: [
                { table: 'brand_channels_channel', reason: 'unmigrated' },
                { table: 'channel', reason: 'referenced', referencedBy: ['brand_channels_channel'] },
            ],
        });
        expect(await queryRunner.hasTable('brand_channels_channel')).toBe(true);
        expect(warnings[0]).toContain('Kept the v3 table brand_channels_channel: no plugin entity');
    });

    it('keeps the join table and rows of a skipped plugin entity, without its foreign key to channel', async () => {
        await migrate();
        await createJoinTable('quote_channels_channel', 'quoteId');
        await queryRunner.query(`INSERT INTO "quote_channels_channel" VALUES (1, 2)`);
        const warnings: string[] = [];

        const result = await dropLegacyChannelTables(queryRunner, {
            log: { info: () => undefined, warn: message => warnings.push(message) },
            skippedJoinTables: ['quote_channels_channel'],
        });

        expect(result).toEqual({
            dropped: ['facet_channels_channel', 'v4_seller_channel', 'channel'],
            kept: [{ table: 'quote_channels_channel', reason: 'skipped' }],
        });
        expect(await queryRunner.query(`SELECT * FROM "quote_channels_channel"`)).toEqual([
            { quoteId: 1, channelId: 2 },
        ]);
        expect((await queryRunner.getTable('quote_channels_channel'))?.foreignKeys).toEqual([]);
        expect(warnings[0]).toBe(
            'Kept the v3 table quote_channels_channel: the entity mapping skips its plugin entity, so its rows ' +
                'were not migrated. Its foreign key to the channel table was dropped, so its channelId values ' +
                'name Channels which no longer exist. Drop the table once its rows are not needed.',
        );
    });

    it('drops the join tables of the migrated plugin entities, also one with a name of its own', async () => {
        await migrate();
        await createJoinTable('brand_channels_channel', 'brandId');
        await createJoinTable('banner_stores', 'bannerId');

        const result = await dropLegacyChannelTables(queryRunner, {
            log: silent,
            pluginJoinTables: ['brand_channels_channel', 'banner_stores'],
        });

        expect(result).toEqual({
            dropped: [
                'banner_stores',
                'brand_channels_channel',
                'facet_channels_channel',
                'v4_seller_channel',
                'channel',
            ],
            kept: [],
        });
    });

    it('keeps the tables which an entity maps', async () => {
        await migrate();

        const result = await dropLegacyChannelTables(queryRunner, {
            log: silent,
            isMapped: table => table === 'channel' || table === 'facet_channels_channel',
        });

        expect(result).toEqual({
            dropped: [],
            kept: [
                { table: 'facet_channels_channel', reason: 'mapped' },
                { table: 'channel', reason: 'mapped' },
            ],
        });
        expect(await queryRunner.hasTable('v4_seller_channel')).toBe(true);
    });

    it('does nothing without a channel table', async () => {
        await queryRunner.query(`DROP TABLE "facet_channels_channel"`);
        await queryRunner.query(`DROP TABLE "channel"`);

        expect(await dropLegacyChannelTables(queryRunner, { log: silent })).toEqual({
            dropped: [],
            kept: [],
        });
    });
});

describe('CORE_JOIN_TABLES', () => {
    /**
     * The `*_channels_channel` tables which the core code names, outside specs and comments. The
     * scan matches only whole names in lowercase, quoted with ', " or `: a name built from parts,
     * or with an interpolated prefix, is not found.
     */
    function joinTablesNamedInCore(): string[] {
        const root = path.join(__dirname, '..');
        const named = new Set<string>();
        const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
            file => file.endsWith('.ts') && !file.endsWith('.spec.ts') && !file.endsWith('.spec-d.ts'),
        );
        for (const file of files) {
            for (const line of readFileSync(path.join(root, file), 'utf8').split('\n')) {
                if (/^\s*(\*|\/\/|\/\*)/.test(line)) {
                    continue;
                }
                for (const match of line.matchAll(/['"`]([a-z_]+_channels_channel)['"`]/g)) {
                    named.add(match[1]);
                }
            }
        }
        return [...named].sort((a, b) => a.localeCompare(b));
    }

    // A join table which a copy step reads, or a join entity maps, but which is not listed would be
    // kept as 'unmigrated' after the migration
    it('lists every v3 join table which the core code names', () => {
        const named = joinTablesNamedInCore();
        // The scan finds the tables which it must, so an empty result cannot pass
        expect(named).toEqual(expect.arrayContaining(['order_channels_channel', 'product_channels_channel']));
        expect(named.filter(table => !CORE_JOIN_TABLES.includes(table))).toEqual([]);
    });
});

import { DataSource } from 'typeorm';
import { afterEach, describe, expect, it } from 'vitest';

import { findPureSellerChannelIds, SELLER_CHANNEL_TABLE } from './seller-channel-record';

describe('findPureSellerChannelIds()', () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        await dataSource?.destroy();
        dataSource = undefined;
    });

    async function withRecord(entityPrefix?: string): Promise<DataSource> {
        dataSource = new DataSource({
            type: 'better-sqlite3',
            database: ':memory:',
            entities: [],
            entityPrefix,
        });
        await dataSource.initialize();
        const table = `"${entityPrefix ?? ''}${SELLER_CHANNEL_TABLE}"`;
        await dataSource.query(
            `CREATE TABLE ${table} ("channelId" integer PRIMARY KEY, "sellerId" integer, "kind" varchar)`,
        );
        await dataSource.query(`INSERT INTO ${table} VALUES (11, 3, 'seller'), (12, 4, 'seller-and-store')`);
        return dataSource;
    }

    it('reads the pure Sellers that the data migration recorded', async () => {
        const db = await withRecord();

        expect(await findPureSellerChannelIds(db.manager)).toEqual(new Set(['11']));
    });

    // The data migration writes the table with the entityPrefix, as every other table
    it('reads the table with the entityPrefix of the connection', async () => {
        const db = await withRecord('shop_');

        expect(await findPureSellerChannelIds(db.manager)).toEqual(new Set(['11']));
    });

    it('is empty when the data migration has not run', async () => {
        dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [] });
        await dataSource.initialize();

        expect(await findPureSellerChannelIds(dataSource.manager)).toEqual(new Set());
    });
});

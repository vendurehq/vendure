import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { Type } from '@vendure/common/lib/shared-types';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../../config/config-helpers';
import { AutoIncrementIdStrategy } from '../../../config/entity/auto-increment-id-strategy';
import { Channel } from '../../../entity/channel/channel.entity';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { coreEntitiesMap } from '../../../entity/entities';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { setEntityIdStrategy } from '../../../entity/set-entity-id-strategy';
import { Store } from '../../../entity/store/store.entity';
import { SearchIndexItem } from '../../../plugin/default-search-plugin/entities/search-index-item.entity';

import { deleteStoreMirror, findStoreMirrorDrift, writeStoreMirror } from './store-mirror';

const entities = [...Object.values(coreEntitiesMap), SearchIndexItem] as Array<Type<any>>;

describe('store mirror', () => {
    let dataSource: DataSource;

    beforeAll(async () => {
        await ensureConfigLoaded();
        setEntityIdStrategy(new AutoIncrementIdStrategy(), entities);
        dataSource = new DataSource({ type: 'sqljs', entities, synchronize: true });
        await dataSource.initialize();
    });

    afterAll(async () => {
        await dataSource.destroy();
    });

    beforeEach(async () => {
        for (const entity of [SalesChannel, Market, Store, CustomerPool, Channel]) {
            await dataSource.getRepository(entity).clear();
        }
    });

    function saveChannel(code: string, input: Partial<Channel> = {}) {
        return dataSource.getRepository(Channel).save(
            new Channel({
                code,
                token: `${code}-token`,
                defaultLanguageCode: LanguageCode.en,
                availableLanguageCodes: [LanguageCode.en, LanguageCode.de],
                defaultCurrencyCode: CurrencyCode.EUR,
                availableCurrencyCodes: [CurrencyCode.EUR],
                pricesIncludeTax: true,
                taxCountryCode: 'DE',
                ...input,
            }),
        );
    }

    it('writes one Store, Market and SalesChannel per Channel with its id, on one pool', async () => {
        const a = await saveChannel('a');
        const b = await saveChannel('b', { trackInventory: false, outOfStockThreshold: -2 });

        expect(await writeStoreMirror(dataSource.manager)).toEqual({ created: 6, updated: 0 });

        const stores = await dataSource.getRepository(Store).find({ order: { id: 'ASC' } });
        expect(stores.map(s => [s.id, s.code, s.trackInventory, s.outOfStockThreshold])).toEqual([
            [a.id, 'a', true, 0],
            [b.id, 'b', false, -2],
        ]);
        const pools = await dataSource.getRepository(CustomerPool).find();
        expect(pools.map(p => p.code)).toEqual(['default']);
        expect(stores.every(s => s.poolId === pools[0].id)).toBe(true);

        const market = await dataSource.getRepository(Market).findOneByOrFail({ id: b.id });
        expect(market).toMatchObject({
            storeId: b.id,
            code: 'b',
            currencyCode: 'EUR',
            availableLanguageCodes: ['en', 'de'],
            pricesIncludeTax: true,
            taxCountryCode: 'DE',
        });
        const salesChannel = await dataSource.getRepository(SalesChannel).findOneByOrFail({ id: b.id });
        expect(salesChannel).toMatchObject({
            storeId: b.id,
            code: 'b',
            token: 'b-token',
            defaultMarketId: b.id,
        });
        expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
    });

    it('updates existing rows and only inserts missing ones', async () => {
        const a = await saveChannel('a');
        await writeStoreMirror(dataSource.manager);
        await dataSource
            .getRepository(Channel)
            .update(a.id, { code: 'a2', defaultCurrencyCode: CurrencyCode.GBP });
        await dataSource.getRepository(SalesChannel).delete(a.id);

        expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([
            {
                entity: 'Store',
                id: a.id,
                code: 'a2',
                kind: 'different',
                field: 'code',
                expected: 'a2',
                found: 'a',
            },
            {
                entity: 'Market',
                id: a.id,
                code: 'a2',
                kind: 'different',
                field: 'code',
                expected: 'a2',
                found: 'a',
            },
            {
                entity: 'Market',
                id: a.id,
                code: 'a2',
                kind: 'different',
                field: 'currencyCode',
                expected: 'GBP',
                found: 'EUR',
            },
            { entity: 'SalesChannel', id: a.id, code: 'a2', kind: 'missing' },
        ]);
        expect(await writeStoreMirror(dataSource.manager, [a.id])).toEqual({ created: 1, updated: 2 });
        expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
    });

    it('writes nothing when the mirror already matches', async () => {
        await saveChannel('a');
        await saveChannel('b');
        await writeStoreMirror(dataSource.manager);

        expect(await writeStoreMirror(dataSource.manager)).toEqual({ created: 0, updated: 0 });
    });

    it('deletes the mirror of a Channel, and reports rows without a Channel', async () => {
        const a = await saveChannel('a');
        const b = await saveChannel('b');
        await writeStoreMirror(dataSource.manager);

        await deleteStoreMirror(dataSource.manager, a.id);
        await dataSource.getRepository(Channel).delete(a.id);
        expect(await dataSource.getRepository(Store).count()).toBe(1);
        expect(await dataSource.getRepository(Market).count()).toBe(1);
        expect(await dataSource.getRepository(SalesChannel).count()).toBe(1);

        await dataSource.getRepository(Channel).delete(b.id);
        expect((await findStoreMirrorDrift(dataSource.manager)).map(d => [d.entity, d.id, d.kind])).toEqual([
            ['Store', b.id, 'orphaned'],
            ['Market', b.id, 'orphaned'],
            ['SalesChannel', b.id, 'orphaned'],
        ]);
    });
});

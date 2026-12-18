import { Type } from '@vendure/common/lib/shared-types';
import { DataSource, Table } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../config/config-helpers';
import { AutoIncrementIdStrategy } from '../config/entity/auto-increment-id-strategy';
import { initializeDataSource } from '../connection/initialize-data-source';
import { searchIndexEntities } from '../plugin/default-search-plugin/entities/search-index-entities';

import { coreEntitiesMap } from './entities';
import { setEntityIdStrategy } from './set-entity-id-strategy';

// Cast as in getAllEntities(): several core entities are abstract STI bases.
const entities = [...Object.values(coreEntitiesMap), ...searchIndexEntities] as Array<Type<any>>;

/**
 * TypeORM's EntityMetadataBuilder creates an index for every STI discriminator, but
 * computeEntityMetadataStep2() then rebuilds entityMetadata.indices from ownIndices and discards it
 * again for any entity with an embedded column — which is every STI base carrying a `customFields`
 * embed. An explicit `@Index` is recorded in ownIndices and survives, so the first five columns
 * below depend on one. The last two are STI bases without that embed: they keep their automatic
 * index with no `@Index` of their own, so their passing shows these assertions read the schema
 * TypeORM emits rather than the decorator metadata.
 */
const singlyIndexedColumns = [
    ['history_entry', 'discriminator'],
    ['region', 'discriminator'],
    ['session', 'type'],
    ['stock_movement', 'discriminator'],
    ['search_item', 'productVariantId'],
    ['search_item_facet', 'facetValueId'],
    ['search_item_collection', 'collectionId'],
    ['search_price', 'productVariantId'],
    ['authentication_method', 'type'],
    ['order_line_reference', 'discriminator'],
    // Foreign keys which cascade on delete, so that deleting the parent does not scan the table
    ['session', 'impersonationStoreId'],
    ['customer_impersonation_code', 'administratorId'],
    ['customer_impersonation_code', 'customerId'],
    ['customer_impersonation_code', 'storeId'],
] as const;

describe('entity indexes', () => {
    let dataSource: DataSource;
    let tables: Table[];

    beforeAll(async () => {
        await ensureConfigLoaded();
        setEntityIdStrategy(new AutoIncrementIdStrategy(), entities);
        // sqljs stands in for the supported databases here: indices are resolved by
        // EntityMetadataBuilder before any driver sees them. MySQL and MariaDB add their own index
        // for a foreign key only when no index leads with its column, and every foreign key column
        // tested below already leads one.
        // Owned entities need the owner metadata aligned before the schema is created
        dataSource = await initializeDataSource({ type: 'sqljs', entities, synchronize: true });
        const queryRunner = dataSource.createQueryRunner();
        tables = await queryRunner.getTables();
        await queryRunner.release();
    });

    afterAll(async () => {
        await dataSource.destroy();
    });

    // Only an index with the column in leading position can serve a predicate on that column, and a
    // second such index would be redundant.
    it.each(singlyIndexedColumns)('indexes %s.%s exactly once', (tableName, column) => {
        const table = tables.find(t => t.name === tableName);
        expect(table?.indices.filter(index => index.columnNames[0] === column)).toHaveLength(1);
    });

    // #5522: the unique (productVariantId, stockLocationId) key leads with productVariantId, so it
    // serves lookups by that column and backs the product_variant foreign key. A single-column
    // index on productVariantId next to it would be redundant.
    it('indexes stock_level.productVariantId only through the unique key', () => {
        const table = tables.find(t => t.name === 'stock_level');
        const leading = table?.indices.filter(index => index.columnNames[0] === 'productVariantId');
        expect(leading?.map(index => ({ columns: index.columnNames, unique: index.isUnique }))).toEqual([
            { columns: ['productVariantId', 'stockLocationId'], unique: true },
        ]);
    });
});

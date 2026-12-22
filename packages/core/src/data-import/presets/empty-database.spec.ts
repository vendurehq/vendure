import { SEED_IN_USE_TABLES } from '@vendure/common/lib/seed-sentinel';
import { DefaultNamingStrategy, getMetadataArgsStorage } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { SEED_IN_USE_ENTITIES } from './empty-database';

/** The table of an entity. A child entity, such as Country, is stored in the table of its parent. */
function tableNameOf(entity: any): string {
    const table = getMetadataArgsStorage().tables.find(t => t.target === entity);
    return table?.type === 'entity-child'
        ? tableNameOf(Object.getPrototypeOf(entity))
        : new DefaultNamingStrategy().tableName(entity.name, table?.name);
}

describe('SEED_IN_USE_ENTITIES', () => {
    it('are the entities whose tables the CLI reads', () => {
        const tables = Object.entries(SEED_IN_USE_ENTITIES).map(([name, entity]) => [
            name,
            tableNameOf(entity),
        ]);
        expect(Object.fromEntries(tables)).toEqual({
            ...SEED_IN_USE_TABLES.setup,
            ...SEED_IN_USE_TABLES.shop,
        });
    });
});

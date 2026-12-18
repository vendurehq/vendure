import { DefaultNamingStrategy, QueryRunner } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { migrateSettingsStoreScopes } from './v4_0_settings_store_scopes';

interface Row {
    id: number;
    key: string;
    scope: string;
}

function createFakeQueryRunner(rows: Row[], hasTable = true): QueryRunner {
    const store = rows.map(r => ({ ...r }));
    return {
        connection: {
            driver: {
                escape: (name: string) => `"${name}"`,
                escapeQueryWithParameters: (sql: string, params: Record<string, any>) => [sql, [params]],
                options: {},
            },
            options: {},
            namingStrategy: new DefaultNamingStrategy(),
        },
        hasTable: () => Promise.resolve(hasTable),
        query: (sql: string, [params]: [Record<string, any>], useStructuredResult?: boolean) => {
            if (sql.startsWith('SELECT')) {
                const pattern = String(params?.pattern ?? '');
                const needle = pattern.replace(/%/g, '');
                const matched = store.filter(r => r.scope.includes(needle));
                return Promise.resolve(matched.map(r => ({ ...r })));
            }
            if (sql.startsWith('UPDATE')) {
                const row = store.find(r => r.id === params.id);
                if (row) {
                    row.scope = params.scope;
                }
                return Promise.resolve(useStructuredResult ? { affected: row ? 1 : 0 } : undefined);
            }
            if (sql.startsWith('DELETE')) {
                const idx = store.findIndex(r => r.id === params.id);
                if (idx >= 0) {
                    store.splice(idx, 1);
                }
                return Promise.resolve(useStructuredResult ? { affected: idx >= 0 ? 1 : 0 } : undefined);
            }
            return Promise.reject(new Error(`Unexpected SQL: ${sql}`));
        },
        // Expose for assertions
        __rows: store,
    } as unknown as QueryRunner & { __rows: Row[] };
}

describe('migrateSettingsStoreScopes()', () => {
    it('returns zeros when settings_store_entry table does not exist', async () => {
        const qr = createFakeQueryRunner([], false);
        const result = await migrateSettingsStoreScopes(qr);
        expect(result).toEqual({ rewritten: 0, duplicatesRemoved: 0 });
    });

    it('rewrites channel: and user:...:channel: scopes to store:', async () => {
        const qr = createFakeQueryRunner([
            { id: 1, key: 'app.theme', scope: '' },
            { id: 2, key: 'app.userPref', scope: 'user:5' },
            { id: 3, key: 'app.storeTheme', scope: 'channel:1' },
            { id: 4, key: 'app.tableFilters', scope: 'user:5:channel:2' },
            { id: 5, key: 'app.custom', scope: 'mychannel:99' },
        ]) as QueryRunner & { __rows: Row[] };

        const result = await migrateSettingsStoreScopes(qr);
        expect(result).toEqual({ rewritten: 2, duplicatesRemoved: 0 });
        expect(qr.__rows).toEqual([
            { id: 1, key: 'app.theme', scope: '' },
            { id: 2, key: 'app.userPref', scope: 'user:5' },
            { id: 3, key: 'app.storeTheme', scope: 'store:1' },
            { id: 4, key: 'app.tableFilters', scope: 'user:5:store:2' },
            { id: 5, key: 'app.custom', scope: 'mychannel:99' },
        ]);

        // Idempotent on re-run
        const second = await migrateSettingsStoreScopes(qr);
        expect(second).toEqual({ rewritten: 0, duplicatesRemoved: 0 });
    });

    it('removes duplicate legacy channel: row when store: row already exists', async () => {
        const qr = createFakeQueryRunner([
            { id: 1, key: 'app.storeTheme', scope: 'store:1' },
            { id: 2, key: 'app.storeTheme', scope: 'channel:1' },
            { id: 3, key: 'app.tableFilters', scope: 'user:5:channel:1' },
        ]) as QueryRunner & { __rows: Row[] };

        const result = await migrateSettingsStoreScopes(qr);
        expect(result).toEqual({ rewritten: 1, duplicatesRemoved: 1 });
        expect(qr.__rows).toEqual([
            { id: 1, key: 'app.storeTheme', scope: 'store:1' },
            { id: 3, key: 'app.tableFilters', scope: 'user:5:store:1' },
        ]);
    });
});

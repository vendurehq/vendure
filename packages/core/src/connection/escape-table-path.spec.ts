import { describe, expect, it } from 'vitest';

import { escapeTablePath } from './escape-table-path';

describe('escapeTablePath()', () => {
    const postgres = { escape: (name: string) => `"${name}"` };
    const mysql = { escape: (name: string) => `\`${name}\`` };

    it('escapes a plain table name', () => {
        expect(escapeTablePath(postgres, 'price_list')).toBe('"price_list"');
    });

    it('escapes each part of a schema-qualified path', () => {
        expect(escapeTablePath(postgres, 'public.price_list')).toBe('"public"."price_list"');
        expect(escapeTablePath(mysql, 'shop.price_list_markets_market')).toBe(
            '`shop`.`price_list_markets_market`',
        );
    });
});

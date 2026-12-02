import { describe, expect, it } from 'vitest';

import { buildOwnerCheckExpression, buildScopeKeyExpression } from './owner-metadata';

const doubleQuote = (name: string) => `"${name}"`;
const backtick = (name: string) => `\`${name}\``;

describe('buildOwnerCheckExpression()', () => {
    it('allows at most one owner column to be set', () => {
        expect(buildOwnerCheckExpression(doubleQuote, 'ownerStoreId', 'ownerSellerId')).toBe(
            '"ownerStoreId" IS NULL OR "ownerSellerId" IS NULL',
        );
    });
});

describe('buildScopeKeyExpression()', () => {
    it('uses || and varchar on postgres', () => {
        expect(buildScopeKeyExpression('postgres', doubleQuote, ['storeId', 'sellerId'])).toBe(
            `COALESCE(CAST("storeId" AS VARCHAR), '') || ':' || COALESCE(CAST("sellerId" AS VARCHAR), '')`,
        );
    });

    it('uses || and text on sqlite', () => {
        for (const type of ['sqlite', 'sqljs', 'better-sqlite3'] as const) {
            expect(buildScopeKeyExpression(type, doubleQuote, ['sellerId'])).toBe(
                `COALESCE(CAST("sellerId" AS TEXT), '')`,
            );
        }
    });

    it('uses CONCAT and char on mysql and mariadb, where || is a logical OR', () => {
        for (const type of ['mysql', 'mariadb'] as const) {
            expect(buildScopeKeyExpression(type, backtick, ['storeId', 'sellerId'])).toBe(
                "CONCAT(COALESCE(CAST(`storeId` AS CHAR), ''), ':', COALESCE(CAST(`sellerId` AS CHAR), ''))",
            );
            expect(buildScopeKeyExpression(type, backtick, ['sellerId'])).toBe(
                "COALESCE(CAST(`sellerId` AS CHAR), '')",
            );
        }
    });
});

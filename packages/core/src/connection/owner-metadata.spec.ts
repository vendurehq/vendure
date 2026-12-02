import { describe, expect, it } from 'vitest';

import {
    buildOwnerCheckExpression,
    buildScopeKeyExpression,
    findForbiddenScopeKeyForeignKey,
    getMysqlCheckSupport,
} from './owner-metadata';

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

    it('uses the Postgres form on Aurora Postgres', () => {
        expect(buildScopeKeyExpression('aurora-postgres', doubleQuote, ['sellerId'])).toBe(
            `COALESCE(CAST("sellerId" AS VARCHAR), '')`,
        );
    });

    it('throws on databases Vendure does not support', () => {
        for (const type of ['mssql', 'oracle', 'cockroachdb', 'capacitor'] as const) {
            expect(() => buildScopeKeyExpression(type, doubleQuote, ['sellerId'])).toThrow(
                `Scope key columns are not supported on the "${type}" database`,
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

describe('findForbiddenScopeKeyForeignKey()', () => {
    function metadata(onDelete?: string, onUpdate?: string) {
        return {
            name: 'Listing',
            relations: [
                {
                    propertyName: 'seller',
                    onDelete,
                    onUpdate,
                    joinColumns: [{ databaseName: 'sellerId' }],
                },
                {
                    propertyName: 'store',
                    onDelete: 'CASCADE',
                    joinColumns: [{ databaseName: 'storeId' }],
                },
            ],
        } as any;
    }

    it('accepts the default, NO ACTION and RESTRICT', () => {
        for (const action of [undefined, 'NO ACTION', 'RESTRICT']) {
            expect(
                findForbiddenScopeKeyForeignKey(metadata(action, action), 'sellerScopeKey', ['sellerId']),
            ).toBeUndefined();
        }
    });

    it('rejects CASCADE, SET NULL and SET DEFAULT on delete or update', () => {
        for (const action of ['CASCADE', 'SET NULL', 'SET DEFAULT']) {
            expect(findForbiddenScopeKeyForeignKey(metadata(action), 'sellerScopeKey', ['sellerId'])).toMatch(
                `Listing.seller uses onDelete: '${action}'`,
            );
            expect(
                findForbiddenScopeKeyForeignKey(metadata(undefined, action), 'sellerScopeKey', ['sellerId']),
            ).toMatch(`Listing.seller uses onUpdate: '${action}'`);
        }
    });

    it('ignores relations whose column is not a source of the key', () => {
        // `store` cascades, but storeId is not in the key
        expect(findForbiddenScopeKeyForeignKey(metadata(), 'sellerScopeKey', ['sellerId'])).toBeUndefined();
    });
});

describe('getMysqlCheckSupport()', () => {
    it('reads MySQL versions', () => {
        expect(getMysqlCheckSupport('5.7.44')).toEqual({ enforcesChecks: false, isMariaDb: false });
        expect(getMysqlCheckSupport('8.0.15')).toEqual({ enforcesChecks: false, isMariaDb: false });
        expect(getMysqlCheckSupport('8.0.16')).toEqual({ enforcesChecks: true, isMariaDb: false });
        expect(getMysqlCheckSupport('8.4.3-log')).toEqual({ enforcesChecks: true, isMariaDb: false });
    });

    it('reads MariaDB versions', () => {
        expect(getMysqlCheckSupport('10.1.48-MariaDB')).toEqual({ enforcesChecks: false, isMariaDb: true });
        expect(getMysqlCheckSupport('11.8.2-MariaDB-ubu2404')).toEqual({
            enforcesChecks: true,
            isMariaDb: true,
        });
    });
});

import { DataSource, QueryRunner } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { getRowLockSkipReason } from './row-lock-skip-reason';

const dataSource = (type: string) => ({ options: { type } }) as DataSource;
const queryRunner = (isTransactionActive: boolean) => ({ isTransactionActive }) as QueryRunner;

describe('getRowLockSkipReason()', () => {
    it.each(['postgres', 'aurora-postgres', 'mysql', 'mariadb', 'aurora-mysql'])(
        'locks in an active %s transaction',
        type => {
            expect(getRowLockSkipReason(dataSource(type), queryRunner(true))).toBeUndefined();
        },
    );

    it.each(['sqlite', 'sqljs', 'better-sqlite3'])('does not lock on %s', type => {
        expect(getRowLockSkipReason(dataSource(type), queryRunner(true))).toBe('unsupported-database');
    });

    it('does not lock outside a transaction', () => {
        expect(getRowLockSkipReason(dataSource('postgres'), undefined)).toBe('no-transaction');
        expect(getRowLockSkipReason(dataSource('mysql'), queryRunner(false))).toBe('no-transaction');
    });
});

import { DataSource, DataSourceOptions } from 'typeorm';
import { describe, expect, it } from 'vitest';

import {
    getDatabaseType,
    isMysqlDatabase,
    isPostgresDatabase,
    isPostgresDialect,
    isSqliteDatabase,
    isSqliteDialect,
} from './database-type';

describe('getDatabaseType()', () => {
    it('reads the type from DataSourceOptions', () => {
        expect(getDatabaseType({ type: 'postgres' })).toBe('postgres');
    });

    it('reads the type from a DataSource', () => {
        expect(getDatabaseType({ options: { type: 'better-sqlite3' } } as DataSource)).toBe('better-sqlite3');
    });

    // The mssql driver options carry an `options` property of their own, which must not be
    // mistaken for the `options` of a DataSource.
    it('reads the type from mssql options rather than their nested options bag', () => {
        const options = { type: 'mssql', options: { instanceName: 'main' } } as DataSourceOptions;
        expect(getDatabaseType(options)).toBe('mssql');
    });

    // `sqlite` is declared by some TypeORM versions and not others, but a project may be
    // configured with it either way, so it has to survive the round trip.
    it('preserves the sqlite driver name', () => {
        expect(getDatabaseType({ type: 'sqlite' } as unknown as DataSourceOptions)).toBe('sqlite');
    });
});

describe('driver families', () => {
    it('treats Aurora like its engine', () => {
        expect(isPostgresDatabase('postgres')).toBe(true);
        expect(isPostgresDatabase('aurora-postgres')).toBe(true);
        expect(isPostgresDatabase('mysql')).toBe(false);
        expect(isMysqlDatabase('mysql')).toBe(true);
        expect(isMysqlDatabase('mariadb')).toBe(true);
        expect(isMysqlDatabase('aurora-mysql')).toBe(true);
        expect(isMysqlDatabase('postgres')).toBe(false);
    });

    it('keeps CockroachDB out of the Postgres family, but not out of its dialect', () => {
        expect(isPostgresDatabase('cockroachdb')).toBe(false);
        expect(isPostgresDialect('cockroachdb')).toBe(true);
        expect(isPostgresDialect('postgres')).toBe(true);
        expect(isPostgresDialect('aurora-postgres')).toBe(true);
        expect(isPostgresDialect('mysql')).toBe(false);
    });

    it('limits the SQLite family to the drivers Vendure runs on', () => {
        for (const type of ['sqlite', 'better-sqlite3', 'sqljs']) {
            expect(isSqliteDatabase(type)).toBe(true);
        }
        for (const type of ['capacitor', 'cordova', 'expo', 'nativescript', 'react-native', 'postgres']) {
            expect(isSqliteDatabase(type)).toBe(false);
        }
    });

    it('takes every TypeORM SQLite driver into the SQLite dialect', () => {
        for (const type of [
            'sqlite',
            'better-sqlite3',
            'sqljs',
            'capacitor',
            'cordova',
            'expo',
            'nativescript',
            'react-native',
        ]) {
            expect(isSqliteDialect(type)).toBe(true);
            expect(isPostgresDialect(type)).toBe(false);
            expect(isMysqlDatabase(type)).toBe(false);
        }
        expect(isSqliteDialect('mssql')).toBe(false);
    });

    it('rejects an unknown or missing driver', () => {
        for (const check of [
            isPostgresDatabase,
            isPostgresDialect,
            isMysqlDatabase,
            isSqliteDatabase,
            isSqliteDialect,
        ]) {
            expect(check(undefined)).toBe(false);
            expect(check('mssql')).toBe(false);
        }
    });
});

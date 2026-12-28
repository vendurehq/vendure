import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DataSourceOptions } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isSameDatabase } from './same-database.js';

const options = (value: Record<string, unknown>) => value as unknown as DataSourceOptions;

let dir: string;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-same-database-'));
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('isSameDatabase', () => {
    describe('SQLite', () => {
        it('is the same file by a relative and an absolute path, and by another driver', () => {
            const file = path.join(dir, 'shop.sqlite');
            fs.writeFileSync(file, '');

            expect(
                isSameDatabase(
                    options({ type: 'better-sqlite3', database: file }),
                    options({ type: 'better-sqlite3', database: 'shop.sqlite' }),
                    dir,
                ),
            ).toBe(true);
            expect(
                isSameDatabase(
                    options({ type: 'better-sqlite3', database: file }),
                    options({ type: 'sqlite', database: path.join(dir, 'x', '..', 'shop.sqlite') }),
                    dir,
                ),
            ).toBe(true);
        });

        it('is the same file through a symbolic link and a hard link', () => {
            const file = path.join(dir, 'shop.sqlite');
            fs.writeFileSync(file, '');
            fs.symlinkSync(file, path.join(dir, 'symbolic.sqlite'));
            fs.linkSync(file, path.join(dir, 'hard.sqlite'));
            const config = options({ type: 'better-sqlite3', database: file });

            expect(
                isSameDatabase(config, options({ type: 'better-sqlite3', database: 'symbolic.sqlite' }), dir),
            ).toBe(true);
            expect(
                isSameDatabase(config, options({ type: 'better-sqlite3', database: 'hard.sqlite' }), dir),
            ).toBe(true);
        });

        it('is not the same for another file, also one that does not exist yet', () => {
            const file = path.join(dir, 'shop.sqlite');
            fs.writeFileSync(file, '');
            fs.writeFileSync(path.join(dir, 'copy.sqlite'), '');
            const config = options({ type: 'better-sqlite3', database: file });

            expect(
                isSameDatabase(config, options({ type: 'better-sqlite3', database: 'copy.sqlite' }), dir),
            ).toBe(false);
            expect(
                isSameDatabase(config, options({ type: 'better-sqlite3', database: 'missing.sqlite' }), dir),
            ).toBe(false);
        });

        it('is not the same for a database in memory', () => {
            expect(
                isSameDatabase(
                    options({ type: 'sqljs' }),
                    options({ type: 'better-sqlite3', database: ':memory:' }),
                    dir,
                ),
            ).toBe(false);
        });
    });

    describe('Postgres', () => {
        const url = (value: string, extra: Record<string, unknown> = {}) =>
            options({ type: 'postgres', url: value, ...extra });

        it('is the same database by a URL and by its parts, with the default port, and a local name', () => {
            const config = options({
                type: 'postgres',
                host: 'localhost',
                port: 5432,
                username: 'vendure',
                password: 'secret',
                database: 'shop',
            });

            expect(isSameDatabase(config, url('postgres://u:p@localhost/shop'), dir)).toBe(true);
            expect(isSameDatabase(config, url('postgres://u:p@127.0.0.1:5432/shop'), dir)).toBe(true);
            expect(isSameDatabase(config, url('postgres://other:pw@LOCALHOST/shop'), dir)).toBe(true);
        });

        it('is not the same for another database, host, port or schema', () => {
            const config = url('postgres://u:p@db.example.com:5432/shop', { schema: 'public' });

            expect(isSameDatabase(config, url('postgres://u:p@db.example.com/shop_copy'), dir)).toBe(false);
            expect(isSameDatabase(config, url('postgres://u:p@other.example.com/shop'), dir)).toBe(false);
            expect(isSameDatabase(config, url('postgres://u:p@db.example.com:5433/shop'), dir)).toBe(false);
            expect(
                isSameDatabase(
                    config,
                    url('postgres://u:p@db.example.com/shop', { schema: 'rehearsal' }),
                    dir,
                ),
            ).toBe(false);
        });

        it('is the same database when one names the default schema and the other none', () => {
            expect(
                isSameDatabase(
                    url('postgres://u:p@db.example.com/shop', { schema: 'public' }),
                    url('postgres://u:p@db.example.com/shop'),
                    dir,
                ),
            ).toBe(true);
        });
    });

    describe('MySQL and MariaDB', () => {
        it('is the same database for either driver, and not for another database', () => {
            const config = options({ type: 'mysql', host: 'db', port: 3306, database: 'shop' });

            expect(
                isSameDatabase(config, options({ type: 'mariadb', url: 'mariadb://u:p@db/shop' }), dir),
            ).toBe(true);
            expect(
                isSameDatabase(config, options({ type: 'mariadb', url: 'mariadb://u:p@db/shop_copy' }), dir),
            ).toBe(false);
        });
    });

    it('is not the same for another database type', () => {
        expect(
            isSameDatabase(
                options({ type: 'postgres', url: 'postgres://u:p@localhost/shop' }),
                options({ type: 'mysql', url: 'mysql://u:p@localhost/shop' }),
                dir,
            ),
        ).toBe(false);
    });
});

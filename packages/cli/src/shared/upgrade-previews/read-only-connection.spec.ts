import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { requireFromProjectCore } from '../project-core.js';

import { readOnlyDataSourceOptions, withReadOnlyConnection } from './read-only-connection.js';

describe('readOnlyDataSourceOptions()', () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-read-only-'));
        fs.writeFileSync(path.join(dir, 'shop.sqlite'), '');
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('drops the entities, migrations and subscribers, and turns off the schema sync', () => {
        const options = readOnlyDataSourceOptions(
            {
                type: 'postgres',
                host: 'db',
                schema: 'shop',
                entityPrefix: 'vdr_',
                entities: ['dist/**/*.entity.js'],
                migrations: ['migrations/*.ts'],
                subscribers: ['x'],
                synchronize: true,
                migrationsRun: true,
                logging: true,
            },
            dir,
        );

        expect(options).toEqual({
            type: 'postgres',
            host: 'db',
            schema: 'shop',
            entityPrefix: 'vdr_',
            entities: [],
            migrations: [],
            subscribers: [],
            synchronize: false,
            migrationsRun: false,
            dropSchema: false,
            logging: false,
            cache: false,
        });
    });

    it('opens a SQLite file read-only, from the folder of the project', () => {
        expect(
            readOnlyDataSourceOptions({ type: 'better-sqlite3', database: 'shop.sqlite' }, dir),
        ).toMatchObject({ database: path.join(dir, 'shop.sqlite'), readonly: true, fileMustExist: true });
        expect(readOnlyDataSourceOptions({ type: 'sqlite', database: 'shop.sqlite' }, dir)).toMatchObject({
            database: path.join(dir, 'shop.sqlite'),
            flags: 1,
        });
        expect(
            readOnlyDataSourceOptions({ type: 'sqljs', location: 'shop.sqlite', autoSave: true }, dir),
        ).toMatchObject({ location: path.join(dir, 'shop.sqlite'), autoSave: false });
    });

    it('drops the SQLite options which run before the connection is read-only', () => {
        const options = readOnlyDataSourceOptions(
            { type: 'better-sqlite3', database: 'shop.sqlite', enableWAL: true, prepareDatabase: () => 1 },
            dir,
        );

        expect(options).not.toHaveProperty('enableWAL');
        expect(options).not.toHaveProperty('prepareDatabase');
    });

    it('refuses a SQLite file which does not exist, and an in-memory database', () => {
        expect(() =>
            readOnlyDataSourceOptions({ type: 'better-sqlite3', database: 'missing.sqlite' }, dir),
        ).toThrow(`The database file ${path.join(dir, 'missing.sqlite')} does not exist.`);
        expect(() =>
            readOnlyDataSourceOptions({ type: 'better-sqlite3', database: ':memory:' }, dir),
        ).toThrow('has no file in "database"');
    });

    it('refuses a database which Vendure does not support', () => {
        expect(() => readOnlyDataSourceOptions({ type: 'mongodb' }, dir)).toThrow(
            'The upgrade preview does not support the "mongodb" database.',
        );
    });
});

describe('withReadOnlyConnection()', () => {
    let dir: string;
    let file: string;

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-read-only-'));
        file = path.join(dir, 'shop.sqlite');
        const { DataSource } = requireFromProjectCore<typeof import('typeorm')>('typeorm', process.cwd());
        const dataSource = new DataSource({ type: 'better-sqlite3', database: file });
        await dataSource.initialize();
        await dataSource.query(`CREATE TABLE "channel" ("id" integer PRIMARY KEY, "code" varchar)`);
        await dataSource.query(`INSERT INTO "channel" ("code") VALUES ('__default_channel__')`);
        await dataSource.destroy();
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it("reads with the project's TypeORM, and refuses to write", async () => {
        const before = fs.readFileSync(file);
        const rows = await withReadOnlyConnection(
            { type: 'better-sqlite3', database: file },
            process.cwd(),
            async queryRunner => {
                await expect(
                    queryRunner.query(`INSERT INTO "channel" ("code") VALUES ('x')`),
                ).rejects.toThrow('attempt to write a readonly database');
                return queryRunner.query(`SELECT "code" FROM "channel"`);
            },
        );

        expect(rows).toEqual([{ code: '__default_channel__' }]);
        expect(fs.readFileSync(file).equals(before)).toBe(true);
    });

    it('does not create a SQLite file which does not exist', async () => {
        const missing = path.join(dir, 'missing.sqlite');

        await expect(
            withReadOnlyConnection(
                { type: 'better-sqlite3', database: missing },
                process.cwd(),
                async () => 1,
            ),
        ).rejects.toThrow('does not exist');
        expect(fs.existsSync(missing)).toBe(false);
    });
});

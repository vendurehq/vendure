import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const CLI_DIR = path.join(__dirname, '..');
const V3_SCHEMA = path.join(CLI_DIR, '../core/src/migration-utils/__fixtures__/v3.7-sqlite-schema.sql');
const requireHere = createRequire(__filename);

/** The folder of an installed package, whose `exports` may not include its package.json. */
function packageDir(name: string): string {
    let dir = path.dirname(requireHere.resolve(name));
    while (!fs.existsSync(path.join(dir, 'package.json')) || readName(dir) !== name) {
        dir = path.dirname(dir);
    }
    return dir;
}

function readName(dir: string): string {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')).name;
}

/**
 * A v3 project as the upgrade previews see it under npx: its `@vendure/core` is not the CLI's and
 * cannot be loaded (the stub has no entry point), and only the TypeORM installed with it is. The
 * TypeORM is a link to the repository's, which also loads the database driver.
 */
function createV3Project(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-upgrade-preview-'));
    fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({ name: 'v3-shop', private: true, dependencies: { '@vendure/core': '3.7.4' } }),
    );
    const core = path.join(dir, 'node_modules/@vendure/core');
    fs.mkdirSync(path.join(core, 'node_modules'), { recursive: true });
    fs.writeFileSync(
        path.join(core, 'package.json'),
        JSON.stringify({ name: '@vendure/core', version: '3.7.4', main: 'not-installed.js' }),
    );
    fs.symlinkSync(packageDir('typeorm'), path.join(core, 'node_modules/typeorm'), 'dir');
    return dir;
}

/** A SQLite database with the v3.7 schema and a default Channel. */
async function createV3Database(file: string, extraStatements: string[] = []) {
    const { DataSource } = requireHere('typeorm') as typeof import('typeorm');
    const dataSource = new DataSource({ type: 'better-sqlite3', database: file });
    await dataSource.initialize();
    const statements = fs
        .readFileSync(V3_SCHEMA, 'utf-8')
        .split('\n')
        .filter(line => !line.startsWith('--'))
        .join('\n')
        .split(/;\n/)
        .filter(statement => statement.trim());
    for (const statement of [
        ...statements,
        `INSERT INTO "seller" ("name") VALUES ('Default seller')`,
        `INSERT INTO "channel" ("code", "token", "defaultLanguageCode", "availableLanguageCodes",
            "defaultCurrencyCode", "availableCurrencyCodes", "pricesIncludeTax", "sellerId")
         VALUES ('__default_channel__', 'default', 'en', 'en', 'USD', 'USD', 0, 1)`,
        `INSERT INTO "global_settings" ("availableLanguages") VALUES ('en')`,
        ...extraStatements,
    ]) {
        await dataSource.query(statement);
    }
    await dataSource.destroy();
}

const sha256 = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * Runs the upgrade previews of the built CLI in a Node.js process of its own, in the project
 * folder, and returns their result with the files of `@vendure/core` which the process loaded.
 */
function runPreviews(projectDir: string, database: string) {
    const entry = pathToFileURL(path.join(CLI_DIR, 'dist/shared/upgrade-previews/upgrade-previews.js')).href;
    const script = `
        import { createRequire } from 'node:module';
        const { previewUpgradeOfDatabase } = await import(${JSON.stringify(entry)});
        try {
            const result = await previewUpgradeOfDatabase(
                { type: 'better-sqlite3', database: ${JSON.stringify(database)} },
                process.cwd(),
            );
            const loaded = Object.keys(createRequire(import.meta.url).cache);
            console.log(JSON.stringify({ result, loaded }));
        } catch (e) {
            console.log(JSON.stringify({ error: e.message }));
        }
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: projectDir,
        encoding: 'utf-8',
    });
    expect(child.stderr).not.toMatch(/Error/);
    expect(child.status, child.stderr).toBe(0);
    return JSON.parse(child.stdout.trim().split('\n').at(-1) ?? '');
}

describe('the upgrade previews bundled into the CLI', () => {
    let projectDir: string;

    beforeEach(() => {
        projectDir = createV3Project();
    });

    afterEach(() => {
        fs.rmSync(projectDir, { recursive: true, force: true });
    });

    it('preview a v3 database without the v4 core, and leave it unchanged', async () => {
        const database = path.join(projectDir, 'vendure.sqlite');
        await createV3Database(database);
        const before = sha256(database);

        const { result, loaded, error } = runPreviews(projectDir, database);

        expect(error).toBeUndefined();
        expect(result.channels.before.channels).toBe(1);
        expect(result.channels.after.stores).toBe(1);
        expect(result.orderPricing.orders).toBe(0);
        expect(result.stockSettings.trackInventory.globalValue).toBe(true);
        // Neither the core of the repository nor the stub of the project
        const coreFolders = [
            path.join('@vendure', 'core') + path.sep,
            path.join('packages', 'core') + path.sep,
        ];
        expect(loaded.filter((file: string) => coreFolders.some(folder => file.includes(folder)))).toEqual(
            [],
        );
        expect(loaded.some((file: string) => file.includes(`${path.sep}typeorm${path.sep}`))).toBe(true);
        expect(sha256(database)).toBe(before);
    });

    it('refuse a database which the v4 migration has changed', async () => {
        const database = path.join(projectDir, 'vendure.sqlite');
        await createV3Database(database, [`CREATE TABLE "store" ("id" integer PRIMARY KEY)`]);

        const { error } = runPreviews(projectDir, database);

        expect(error).toContain('This database has no v3 Channels');
    });

    it('refuse a database file which does not exist, without creating it', () => {
        const database = path.join(projectDir, 'missing.sqlite');

        const { error } = runPreviews(projectDir, database);

        expect(error).toBe(`The database file ${database} does not exist.`);
        expect(fs.existsSync(database)).toBe(false);
    });
});

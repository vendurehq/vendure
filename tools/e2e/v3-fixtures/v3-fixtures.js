// Databases that real Vendure 3 releases wrote, for the tests of the v3 to v4 upgrade. See the
// README in this folder. This file is plain CommonJS, so that `node` runs it as a command and the
// e2e specs import it.
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { leaseE2eSlot } = require('../e2e-slot.js');

const FIXTURE_DIR = __dirname;
const SEED_DIR = path.join(FIXTURE_DIR, 'seed');
const VERSIONS = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'versions.json'), 'utf8'));
const DB_TYPES = ['sqlite', 'postgres', 'mysql', 'mariadb'];
/** The session timezone of the v3 server on Postgres: not UTC, and with daylight saving time. */
const POSTGRES_TIMEZONE = 'America/New_York';
/**
 * The time for a spec's setup that may build a fixture: an npm install of the release, and a
 * minute or two to write the database.
 */
const V3_FIXTURE_BUILD_TIMEOUT_MS = 10 * 60_000;
/**
 * The variants of the fixture shop: the same shop, written by a v3 server with another setup that
 * the upgrade must handle. `dbs` are the database types that a variant applies to. `connection`
 * is merged into the TypeORM connection options of the v3 server, and of a loaded fixture.
 * `entityIdStrategy` is the id strategy of the v3 server.
 */
const VARIANTS = {
    // UUID primary keys (`UuidIdStrategy`): every id and foreign key column is a uuid
    uuid: { dbs: DB_TYPES, entityIdStrategy: 'uuid' },
    // The tables in a Postgres schema other than `public` (`dbConnectionOptions.schema`)
    schema: { dbs: ['postgres'], connection: { schema: 'v3shop' } },
    // A prefix on every table name (`dbConnectionOptions.entityPrefix`)
    prefix: { dbs: DB_TYPES, connection: { entityPrefix: 'v3fx_' } },
};

/**
 * The folder of the dumps and their manifests. Git ignores it. CI caches it by the files that
 * `getHarnessHash()` reads.
 */
function cacheDir() {
    return process.env.V3_FIXTURES_CACHE_DIR || path.join(FIXTURE_DIR, '__cache__');
}

/** The folder of the npm installs of the v3 releases, outside the repository. */
function installRoot() {
    return process.env.V3_FIXTURES_INSTALL_DIR || path.join(os.homedir(), '.cache', 'vendure-v3-fixtures');
}

/**
 * The hash of everything that decides what a fixture holds: the seed, the pinned releases, and this
 * file, which sets up the databases and dumps them. A change to any of them gives new file names,
 * so a stale dump is never loaded. The CI cache key of `build_and_test.yml` hashes the same files.
 */
let harnessHash;
function getHarnessHash() {
    if (!harnessHash) {
        const hash = crypto.createHash('sha256');
        const files = [
            __filename,
            path.join(FIXTURE_DIR, 'versions.json'),
            ...fs
                .readdirSync(SEED_DIR)
                .sort()
                .map(f => path.join(SEED_DIR, f)),
        ];
        for (const file of files) {
            hash.update(path.relative(FIXTURE_DIR, file));
            hash.update(fs.readFileSync(file));
        }
        harnessHash = hash.digest('hex').slice(0, 12);
    }
    return harnessHash;
}

function releaseOf(minor) {
    const version = VERSIONS.releases[minor];
    if (!version) {
        throw new Error(
            `No Vendure ${minor} release in tools/e2e/v3-fixtures/versions.json. ` +
                `Known: ${Object.keys(VERSIONS.releases).join(', ')}`,
        );
    }
    return version;
}

function assertDbType(db) {
    if (!DB_TYPES.includes(db)) {
        throw new Error(`Unknown fixture database "${db}". Known: ${DB_TYPES.join(', ')}`);
    }
}

function assertVariant(variant, db) {
    if (variant === undefined) {
        return;
    }
    const known = VARIANTS[variant];
    if (!known) {
        throw new Error(`Unknown fixture variant "${variant}". Known: ${Object.keys(VARIANTS).join(', ')}`);
    }
    if (!known.dbs.includes(db)) {
        throw new Error(`The fixture variant "${variant}" is for ${known.dbs.join(', ')}, not ${db}`);
    }
}

/** The variants of {@link VARIANTS} that apply to a database type. */
function variantsOf(db) {
    return Object.keys(VARIANTS).filter(variant => VARIANTS[variant].dbs.includes(db));
}

/** The fixture database type for the `DB` env var of the e2e tests. */
function fixtureDbOf(dbEnv = process.env.DB) {
    return !dbEnv || dbEnv === 'sqljs' || dbEnv === 'sqlite' ? 'sqlite' : dbEnv;
}

function fixtureFiles(minor, db, variant) {
    assertDbType(db);
    assertVariant(variant, db);
    const key = `v3-${releaseOf(minor)}-${db}${variant ? `-${variant}` : ''}-${getHarnessHash()}`;
    return {
        key,
        dump: path.join(cacheDir(), `${key}.${db === 'sqlite' ? 'sqlite' : 'sql'}`),
        manifest: path.join(cacheDir(), `${key}.json`),
        lock: path.join(cacheDir(), `${key}.lock`),
    };
}

/** The options of the pg and mysql2 clients for TypeORM connection options. */
function clientOptions({ type, username, ...options }) {
    return { ...options, user: username };
}

/**
 * The connection to the database server of the e2e tests. The ports come from the same env vars
 * as in CI, so that a local run can point at other ports too.
 */
function serverConnection(db) {
    switch (db) {
        case 'postgres':
            return {
                type: 'postgres',
                host: '127.0.0.1',
                port: +(process.env.E2E_POSTGRES_PORT || 5432),
                username: 'vendure',
                password: 'password',
            };
        case 'mysql':
        case 'mariadb':
            return {
                type: db,
                host: '127.0.0.1',
                port: +(process.env[db === 'mysql' ? 'E2E_MYSQL_PORT' : 'E2E_MARIADB_PORT'] || 3306),
                username: 'root',
                password: 'password',
            };
        default:
            throw new Error(`${db} has no server`);
    }
}

async function databasePrefix() {
    const slot = await leaseE2eSlot();
    return slot === 0 ? 'e2e_' : `e2e_s${slot}_`;
}

// --- Database administration --------------------------------------------------------------

async function withAdminConnection(db, fn) {
    const options = serverConnection(db);
    if (db === 'postgres') {
        const { Client } = require('pg');
        const client = new Client({ ...clientOptions(options), database: 'postgres' });
        await client.connect();
        try {
            return await fn(sql => client.query(sql));
        } finally {
            await client.end();
        }
    }
    const mysql = require('mysql2/promise');
    const connection = await mysql.createConnection(clientOptions(options));
    try {
        return await fn(sql => connection.query(sql));
    } finally {
        await connection.end();
    }
}

async function recreateDatabase(db, name, { timezone, schema } = {}) {
    await withAdminConnection(db, async query => {
        if (db === 'postgres') {
            await query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
            await query(`CREATE DATABASE "${name}"`);
            if (timezone) {
                await query(`ALTER DATABASE "${name}" SET timezone TO '${timezone}'`);
            }
        } else {
            await query(`DROP DATABASE IF EXISTS \`${name}\``);
            await query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
        }
    });
    // The v3 server writes its tables into the schema, which it does not create
    if (schema) {
        const { Client } = require('pg');
        const client = new Client({ ...clientOptions(serverConnection(db)), database: name });
        await client.connect();
        try {
            await client.query(`CREATE SCHEMA "${schema}"`);
        } finally {
            await client.end();
        }
    }
}

async function dropDatabase(db, name) {
    await withAdminConnection(db, query =>
        query(
            db === 'postgres'
                ? `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`
                : `DROP DATABASE IF EXISTS \`${name}\``,
        ),
    );
}

// --- Building ------------------------------------------------------------------------------

function run(command, args, options = {}) {
    const result = childProcess.spawnSync(command, args, {
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        ...options,
    });
    if (result.status !== 0) {
        const reason = result.error?.message ?? `exit ${result.status}`;
        throw new Error(
            `${command} ${args.join(' ')} failed (${reason})\n` +
                `${result.stdout ?? ''}\n${result.stderr ?? ''}`,
        );
    }
    return result.stdout;
}

/**
 * Installs the release from npm into a folder of its own, once. npm resolves every package as the
 * registry stood at `registryDate` of versions.json, so a later publish of a dependency, such as a
 * TypeORM release, does not change what the fixture holds.
 */
async function ensureInstall(version) {
    // No colons in the folder name: npm puts its `node_modules/.bin` on the PATH
    const registryDate = VERSIONS.registryDate.replace(/[^\dA-Za-z]/g, '');
    const dir = path.join(installRoot(), 'install', `${version}-${registryDate}`);
    const corePackage = path.join(dir, 'node_modules', '@vendure', 'core', 'package.json');
    const isInstalled = () =>
        fs.existsSync(corePackage) && JSON.parse(fs.readFileSync(corePackage, 'utf8')).version === version;
    if (isInstalled()) {
        return dir;
    }
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const release = await acquireLock(`${dir}.lock`);
    try {
        if (isInstalled()) {
            return dir;
        }
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
            path.join(dir, 'package.json'),
            JSON.stringify({ name: 'vendure-v3-fixture-install', private: true }, null, 2),
        );
        const drivers = Object.entries(VERSIONS.drivers).map(([name, v]) => `${name}@${v}`);
        run(
            'npm',
            [
                'install',
                '--no-audit',
                '--no-fund',
                '--loglevel=error',
                '--no-package-lock',
                `--before=${VERSIONS.registryDate}`,
                `@vendure/core@${version}`,
                `@vendure/common@${version}`,
                ...drivers,
            ],
            { cwd: dir },
        );
        return dir;
    } finally {
        release();
    }
}

function hasCommand(command) {
    return childProcess.spawnSync(command, ['--version'], { encoding: 'utf8' }).status === 0;
}

async function dumpPostgres(connection, database, file) {
    const args = [
        '--no-owner',
        '--no-privileges',
        '--no-comments',
        '--inserts',
        '--rows-per-insert=500',
        '-h',
        connection.host,
        '-p',
        String(connection.port),
        '-U',
        connection.username,
        database,
    ];
    const env = { ...process.env, PGPASSWORD: connection.password };
    // A pg_dump on the PATH, or the one of the server's major version in Docker
    const sql =
        process.env.V3_FIXTURES_PG_DUMP !== 'docker' &&
        hasCommand(process.env.V3_FIXTURES_PG_DUMP || 'pg_dump')
            ? run(process.env.V3_FIXTURES_PG_DUMP || 'pg_dump', args, { env })
            : run(
                  'docker',
                  [
                      'run',
                      '--rm',
                      '--network',
                      'host',
                      '-e',
                      'PGPASSWORD',
                      process.env.V3_FIXTURES_PG_IMAGE || 'postgres:16',
                      'pg_dump',
                      ...args,
                  ],
                  { env },
              );
    fs.writeFileSync(file, sql);
}

/**
 * MySQL and MariaDB are dumped with their own `SHOW CREATE TABLE`, and the rows as INSERTs, so that
 * no client tools are needed.
 */
async function dumpMysql(connection, database, file) {
    const mysql = require('mysql2/promise');
    const conn = await mysql.createConnection({
        ...clientOptions(connection),
        database,
        dateStrings: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
        // Return JSON columns as unparsed text, so that the INSERT statements can load them.
        // mysql2 parses the JSON columns of MariaDB (LONGTEXT) unless this is set.
        jsonStrings: true,
    });
    try {
        const out = [
            'SET NAMES utf8mb4;',
            'SET FOREIGN_KEY_CHECKS = 0;',
            "SET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';",
        ];
        const [tables] = await conn.query(`SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'`);
        for (const row of tables) {
            const table = Object.values(row)[0];
            const [[create]] = await conn.query(`SHOW CREATE TABLE \`${table}\``);
            out.push(`${create['Create Table']};`);
            const [rows] = await conn.query({ sql: `SELECT * FROM \`${table}\``, rowsAsArray: true });
            for (let i = 0; i < rows.length; i += 500) {
                out.push(conn.format('INSERT INTO ?? VALUES ?;', [table, rows.slice(i, i + 500)]));
            }
        }
        out.push('SET FOREIGN_KEY_CHECKS = 1;');
        fs.writeFileSync(file, out.join('\n') + '\n');
    } finally {
        await conn.end();
    }
}

/**
 * Builds the fixture of one release and database: installs the release, writes the database with
 * it (../seed/seed.mjs), and dumps it into the cache folder, next to its manifest.
 */
async function buildV3Fixture(minor, db, { log = console.log, variant } = {}) {
    const files = fixtureFiles(minor, db, variant);
    const { connection = {}, entityIdStrategy } = variant ? VARIANTS[variant] : {};
    const version = releaseOf(minor);
    const started = Date.now();
    log(`v3 fixture ${files.key}: installing @vendure/core@${version}`);
    const installDir = await ensureInstall(version);
    const installMs = Date.now() - started;
    const workRoot = path.join(installDir, 'work', files.key);
    fs.mkdirSync(workRoot, { recursive: true });
    fs.mkdirSync(cacheDir(), { recursive: true });

    let database;
    let dbConnectionOptions;
    const sqliteFile = path.join(workRoot, 'fixture.sqlite');
    if (db === 'sqlite') {
        fs.rmSync(sqliteFile, { force: true });
        dbConnectionOptions = { type: 'better-sqlite3', database: sqliteFile, ...connection };
    } else {
        database = `${await databasePrefix()}v3fx_${minor.replace('.', '_')}${variant ? `_${variant}` : ''}`;
        await recreateDatabase(db, database, {
            timezone: db === 'postgres' ? POSTGRES_TIMEZONE : undefined,
            schema: connection.schema,
        });
        dbConnectionOptions = { ...serverConnection(db), database, ...connection };
    }
    const manifestFile = path.join(workRoot, `${db}-manifest.json`);
    const request = JSON.stringify({
        installDir,
        workDir: path.join(workRoot, db),
        version,
        db,
        dbConnectionOptions,
        manifestFile,
        timezone: db === 'postgres' ? POSTGRES_TIMEZONE : undefined,
        entityIdStrategy,
    });
    try {
        for (const phase of ['generate', 'migrate', 'seed']) {
            log(`v3 fixture ${files.key}: ${phase}`);
            run('node', [path.join(SEED_DIR, 'seed.mjs'), phase], {
                cwd: installDir,
                env: { ...process.env, TZ: 'UTC', NODE_OPTIONS: '', V3_FIXTURE_SEED_REQUEST: request },
            });
        }
        const seededMs = Date.now() - started;
        const tmp = `${files.dump}.${process.pid}.tmp`;
        if (db === 'sqlite') {
            fs.copyFileSync(sqliteFile, tmp);
        } else if (db === 'postgres') {
            await dumpPostgres(serverConnection(db), database, tmp);
        } else {
            await dumpMysql(serverConnection(db), database, tmp);
        }
        const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
        Object.assign(manifest, {
            key: files.key,
            harness: getHarnessHash(),
            minor,
            release: version,
            variant: variant ?? null,
            connection,
            dumpBytes: fs.statSync(tmp).size,
            buildMs: {
                install: installMs,
                seed: seededMs - installMs,
                dump: Date.now() - started - seededMs,
            },
        });
        fs.writeFileSync(`${files.manifest}.${process.pid}.tmp`, JSON.stringify(manifest, null, 2) + '\n');
        fs.renameSync(tmp, files.dump);
        fs.renameSync(`${files.manifest}.${process.pid}.tmp`, files.manifest);
        log(`v3 fixture ${files.key}: done in ${Math.round((Date.now() - started) / 1000)} s`);
        return manifest;
    } finally {
        if (database) {
            await dropDatabase(db, database);
        }
    }
}

function readManifest(minor, db, variant) {
    const files = fixtureFiles(minor, db, variant);
    return fs.existsSync(files.manifest) && fs.existsSync(files.dump)
        ? JSON.parse(fs.readFileSync(files.manifest, 'utf8'))
        : undefined;
}

/**
 * The manifest of the fixture, built first when the cache has none. Several processes may ask at
 * once (Vitest workers, Nx tasks): one builds, the others wait for it.
 */
async function ensureV3Fixture(minor, db, { force = false, log, variant } = {}) {
    const files = fixtureFiles(minor, db, variant);
    fs.mkdirSync(cacheDir(), { recursive: true });
    const cached = !force && readManifest(minor, db, variant);
    if (cached) {
        return cached;
    }
    const release = await acquireLock(files.lock);
    try {
        // Another process may have built it while this one waited
        return (
            (!force && readManifest(minor, db, variant)) ||
            (await buildV3Fixture(minor, db, { log, variant }))
        );
    } finally {
        release();
    }
}

/**
 * Waits for the lock file and takes it. The file holds the process id of its owner, so that a
 * lock that a crashed process left behind is taken over. The fixtures are built on one machine,
 * so the process id is enough.
 *
 * @return {Promise<() => void>} releases the lock.
 */
async function acquireLock(lockFile) {
    for (;;) {
        try {
            fs.writeFileSync(lockFile, String(process.pid), { flag: 'wx' });
            return () => fs.rmSync(lockFile, { force: true });
        } catch (e) {
            if (e.code !== 'EEXIST') {
                throw e;
            }
        }
        removeLockOfExitedProcess(lockFile);
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
}

/**
 * Removes the lock file when its process has exited. The file is renamed first, so that of two
 * processes that both see the dead owner, only one removes it. When the renamed file has another
 * owner, a third process took the lock in the meantime, and the file goes back.
 */
function removeLockOfExitedProcess(lockFile) {
    const owner = lockOwner(lockFile);
    if (owner === undefined || isRunning(owner)) {
        return;
    }
    const aside = `${lockFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    try {
        fs.renameSync(lockFile, aside);
    } catch {
        // Another process removed it
        return;
    }
    if (lockOwner(aside) !== owner) {
        try {
            fs.linkSync(aside, lockFile);
        } catch {
            // The lock was taken again
        }
    }
    fs.rmSync(aside, { force: true });
}

/** The process id in the lock file, or undefined when the file is missing or not yet written. */
function lockOwner(lockFile) {
    let content;
    try {
        content = fs.readFileSync(lockFile, 'utf8');
    } catch {
        return undefined;
    }
    const pid = Number(content);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

function isRunning(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e.code === 'EPERM';
    }
}

// --- Loading -------------------------------------------------------------------------------

/**
 * Lines of a pg_dump that are not SQL, or that an older server rejects: the psql meta-commands of
 * newer pg_dump versions, and settings which older servers do not know.
 */
const PG_DUMP_SKIP = /^(\\(restrict|unrestrict) |SET transaction_timeout )/;

/**
 * Loads the fixture into a new database and returns the TypeORM connection options for it, with
 * the fixture's manifest. A server database is named `<slot prefix><name>` and is created again on
 * each call. A SQLite fixture is copied to `<dir>/<name>.sqlite`. The connection options of a
 * variant (`entityPrefix`, `schema`) are part of the returned options.
 *
 * @param {string} minor - the v3 minor, such as `'3.8'`
 * @param {string} db - `'sqlite'`, `'postgres'`, `'mysql'` or `'mariadb'`
 */
async function loadV3Fixture(minor, db, { name, sqliteDir, sqliteDriver = 'sqljs', log, variant } = {}) {
    const manifest = await ensureV3Fixture(minor, db, { log, variant });
    const files = fixtureFiles(minor, db, variant);
    const connection = manifest.connection ?? {};
    const databaseName = name ?? `v3_${minor.replace('.', '_')}`;
    const started = Date.now();
    let dbConnectionOptions;
    if (db === 'sqlite') {
        const dir = sqliteDir ?? path.join(os.tmpdir(), 'vendure-v3-fixtures');
        fs.mkdirSync(dir, { recursive: true });
        const location = path.join(dir, `${databaseName}.sqlite`);
        fs.copyFileSync(files.dump, location);
        dbConnectionOptions =
            sqliteDriver === 'sqljs'
                ? { type: 'sqljs', location, autoSave: false, ...connection }
                : { type: 'better-sqlite3', database: location, ...connection };
    } else {
        const database = `${await databasePrefix()}${databaseName}`;
        await recreateDatabase(db, database, { timezone: manifest.timezone ?? undefined });
        dbConnectionOptions = { ...serverConnection(db), database, ...connection };
        const sql = fs.readFileSync(files.dump, 'utf8');
        if (db === 'postgres') {
            const { Client } = require('pg');
            const { schema, entityPrefix, ...options } = dbConnectionOptions;
            const client = new Client(clientOptions(options));
            await client.connect();
            try {
                await client.query(
                    sql
                        .split('\n')
                        .filter(line => !PG_DUMP_SKIP.test(line))
                        .join('\n'),
                );
            } finally {
                await client.end();
            }
        } else {
            const mysql = require('mysql2/promise');
            const { entityPrefix, ...options } = dbConnectionOptions;
            const conn = await mysql.createConnection({
                ...clientOptions(options),
                multipleStatements: true,
            });
            try {
                await conn.query(sql);
            } finally {
                await conn.end();
            }
        }
    }
    return { dbConnectionOptions, manifest, loadMs: Date.now() - started };
}

/** Drops a database that {@link loadV3Fixture} created. A SQLite copy is deleted. */
async function dropV3Fixture(loaded) {
    const options = loaded.dbConnectionOptions;
    if (options.type === 'sqljs' || options.type === 'better-sqlite3') {
        fs.rmSync(options.location ?? options.database, { force: true });
    } else {
        await dropDatabase(options.type, options.database);
    }
}

// --- Command -------------------------------------------------------------------------------

/**
 * Starts the v3 server of the fixture shop (`v3-server.mjs`) of a release on a database, for
 * example one that the v4 upgrade has changed. It runs in a child process, with no worker, and
 * the job queue processes no jobs. Resolves once it listens.
 *
 * @param {string} minor - a key of `releases` in versions.json, such as `'3.8'`
 * @param {object} dbConnectionOptions - TypeORM connection options of the database
 * @returns {Promise<{ url: string, stop: () => Promise<void> }>}
 */
async function startV3Server(minor, dbConnectionOptions) {
    const installDir = await ensureInstall(releaseOf(minor));
    const child = childProcess.spawn(process.execPath, [path.join(FIXTURE_DIR, 'v3-server.mjs')], {
        cwd: installDir,
        env: {
            ...process.env,
            TZ: 'UTC',
            NODE_OPTIONS: '',
            V3_SERVER_REQUEST: JSON.stringify({ installDir, dbConnectionOptions }),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const port = await new Promise((resolve, reject) => {
        const onData = chunk => {
            output += chunk;
            const match = /V3_SERVER_LISTENING (\d+)/.exec(output);
            if (match) {
                resolve(Number(match[1]));
            }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.on('exit', code =>
            reject(
                new Error(
                    `The v3 server exited with code ${code} before it listened:\n${output.slice(-4000)}`,
                ),
            ),
        );
    });
    child.stdout.removeAllListeners('data');
    child.stderr.removeAllListeners('data');
    child.stdout.resume();
    child.stderr.resume();
    return {
        url: `http://127.0.0.1:${port}`,
        stop: () =>
            new Promise(resolve => {
                if (child.exitCode !== null) {
                    resolve();
                    return;
                }
                child.removeAllListeners('exit');
                child.on('exit', () => resolve());
                child.kill('SIGTERM');
            }),
    };
}

async function main(argv) {
    const arg = (name, fallback) => {
        const i = argv.indexOf(`--${name}`);
        return i === -1 ? fallback : argv[i + 1];
    };
    const minors = arg('versions', Object.keys(VERSIONS.releases).join(',')).split(',');
    const dbs = arg('db', 'sqlite').split(',');
    // `--variants all` builds every variant of each database type, `--variants uuid,prefix` those
    const variantArg = arg('variants');
    const force = argv.includes('--force');
    if (argv.includes('--hash')) {
        console.log(getHarnessHash());
        return;
    }
    for (const minor of minors) {
        for (const db of dbs) {
            const variants = !variantArg
                ? [undefined]
                : variantArg === 'all'
                  ? variantsOf(db)
                  : variantArg.split(',').filter(v => {
                        // An unknown name fails. A known one that is not for this database is left out
                        if (!VARIANTS[v]) {
                            assertVariant(v, db);
                        }
                        return VARIANTS[v].dbs.includes(db);
                    });
            for (const variant of variants) {
                const manifest = await ensureV3Fixture(minor, db, { force, variant });
                const files = fixtureFiles(minor, db, variant);
                console.log(
                    `${files.key}: ${(manifest.dumpBytes / 1024).toFixed(0)} KiB, ` +
                        `${manifest.orders.length} orders, ${manifest.channels.length} channels -> ${files.dump}`,
                );
            }
        }
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).then(
        () => process.exit(0),
        error => {
            console.error(error);
            process.exit(1);
        },
    );
}

module.exports = {
    V3_FIXTURE_RELEASES: VERSIONS.releases,
    V3_FIXTURE_CUSTOM_FIELDS: JSON.parse(fs.readFileSync(path.join(SEED_DIR, 'custom-fields.json'), 'utf8'))
        .v4,
    V3_FIXTURE_DATABASES: DB_TYPES,
    V3_FIXTURE_VARIANTS: VARIANTS,
    v3FixtureVariantsOf: variantsOf,
    V3_FIXTURE_BUILD_TIMEOUT_MS,
    getHarnessHash,
    fixtureDbOf,
    fixtureFiles,
    ensureV3Fixture,
    buildV3Fixture,
    loadV3Fixture,
    dropV3Fixture,
    startV3Server,
};

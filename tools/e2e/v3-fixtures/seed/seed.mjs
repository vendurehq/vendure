// Writes a Vendure 3 fixture database with a Vendure 3 release from npm. ../v3-fixtures.js runs
// it in a child process for each phase:
//
//   V3_FIXTURE_SEED_REQUEST='{...}' node seed.mjs <generate|migrate|seed>
//
// The request names the folder of the installed release, the database connection and the
// manifest file to write. This script imports the release's packages from that folder, never
// from this repository, so the database is what that release writes: its schema comes from a
// migration that the release generates (as `vendure migrate` would) and its data from the
// release's own Admin and Shop APIs.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { GraphQLClient } from './graphql-client.mjs';
import { seedShop, tableOf } from './seed-shop.mjs';
import { createV3Config } from './v3-config.mjs';

const request = JSON.parse(process.env.V3_FIXTURE_SEED_REQUEST ?? '{}');
const { installDir, workDir, dbConnectionOptions, manifestFile, entityIdStrategy } = request;
const v3Require = createRequire(path.join(installDir, 'package.json'));
const core = v3Require('@vendure/core');
const cli = v3Require('@vendure/core/cli');
const typeorm = v3Require('typeorm');
const v3 = { core, typeorm };

const seedDir = path.dirname(new URL(import.meta.url).pathname);

/**
 * Each phase runs in a process of its own, because Vendure 3 registers its custom fields and
 * plugin entities on global metadata once per process.
 */
const phases = {
    // The schema: the release generates its migration, as `vendure migrate generate` would
    async generate() {
        fs.rmSync(workDir, { recursive: true, force: true });
        const generated = await core.generateMigration(
            createV3Config(v3, dbConnectionOptions, { entityIdStrategy }),
            {
                name: 'v3-initial',
                outputDir: path.join(workDir, 'migrations'),
            },
        );
        if (!generated) {
            throw new Error('The v3 release generated no migration');
        }
        compileMigration(generated);
    },
    // ...and runs it, as `vendure migrate run` would
    async migrate() {
        const dir = path.join(workDir, 'migrations');
        const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
        await core.runMigrations(
            createV3Config(
                v3,
                {
                    ...dbConnectionOptions,
                    synchronize: false,
                    migrations: files.map(f => path.join(dir, f)),
                },
                { entityIdStrategy },
            ),
        );
    },
    // The initial data and the products, as `@vendure/create` populates a new project, and then the
    // shop: Channels, Sellers, roles, customers and orders, through the release's APIs
    async seed() {
        const started = Date.now();
        const initialData = JSON.parse(fs.readFileSync(path.join(seedDir, 'initial-data.json'), 'utf8'));
        const app = await cli.populate(
            () =>
                core.bootstrap(
                    createV3Config(v3, { ...dbConnectionOptions, synchronize: false }, { entityIdStrategy }),
                ),
            initialData,
            path.join(seedDir, 'products.csv'),
        );
        try {
            await app.get(core.JobQueueService).start();
            const { port } = app.getHttpServer().address();
            const base = `http://127.0.0.1:${port}`;
            const admin = new GraphQLClient(`${base}/admin-api`);
            const shop = new GraphQLClient(`${base}/shop-api`);
            const connection = app.get(core.TransactionalConnection).rawConnection;

            const seeded = await seedShop({ admin, shop, connection, core });
            await waitForJobs(connection);
            // As the cleanup task of the job queue does: completed jobs are most of the size
            await connection.query(
                `DELETE FROM ${tableOf(connection, 'JobRecord')} WHERE state = 'COMPLETED'`,
            );

            // What the database holds, for the tests to compare against
            const esc = name => connection.driver.escape(name);
            const migrations = await connection.query(
                `SELECT ${esc('name')} FROM ${migrationsTable(connection)} ORDER BY ${esc('id')}`,
            );
            const manifest = {
                vendureVersion: request.version,
                db: request.db,
                serverVersion: await serverVersion(connection, request.db),
                timezone: request.timezone ?? null,
                migrations: migrations.map(m => m.name),
                seedMs: Date.now() - started,
                tables: await countRows(connection),
                ...seeded,
            };
            fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
            if (request.db === 'sqlite') {
                await connection.query('VACUUM');
            }
        } finally {
            await app.close();
        }
    },
};

/**
 * The release writes its migration in TypeScript, from TypeORM's template: a class with `up()` and
 * `down()`, which imports only types from typeorm. The types are removed, and the class becomes
 * the export of a CommonJS file.
 */
function compileMigration(file) {
    const source = fs.readFileSync(file, 'utf8');
    const name = /export class (\w+) implements MigrationInterface/.exec(source)?.[1];
    if (!name) {
        throw new Error(`No migration class in ${file}`);
    }
    const js =
        source
            .replace(/^import .*$/m, '')
            .replace(`export class ${name} implements MigrationInterface`, `class ${name}`)
            .replace(
                /public async (up|down)\(queryRunner: QueryRunner\): Promise<any>/g,
                'async $1(queryRunner)',
            ) + `\nmodule.exports = { ${name} };\n`;
    const out = file.replace(/\.ts$/, '.js');
    fs.writeFileSync(out, js);
    fs.rmSync(file);
    // Fails here, rather than in the migration run, if the template had other TypeScript syntax
    v3Require(out);
    return out;
}

async function waitForJobs(connection) {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
        const [{ count }] = await connection.query(
            `SELECT COUNT(*) AS count FROM ${tableOf(connection, 'JobRecord')}
             WHERE state IN ('PENDING', 'RUNNING', 'RETRYING')`,
        );
        if (Number(count) === 0) {
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error('The jobs of the v3 server did not finish within 2 minutes');
}

/**
 * The escaped name of TypeORM's migrations table, which has no `entityPrefix`, in the `schema` of
 * the connection on Postgres.
 */
function migrationsTable(connection) {
    const name = connection.options.migrationsTableName ?? 'migrations';
    return [connection.options.schema, name]
        .filter(Boolean)
        .map(part => connection.driver.escape(part))
        .join('.');
}

/** The row counts by table name, without the `entityPrefix` of a fixture variant. */
async function countRows(connection) {
    const esc = name => connection.driver.escape(name);
    const tables = new Map(
        connection.entityMetadatas.map(m => [
            m.tableNameWithoutPrefix,
            m.tablePath
                .split('.')
                .map(part => esc(part))
                .join('.'),
        ]),
    );
    tables.set(connection.options.migrationsTableName ?? 'migrations', migrationsTable(connection));
    const counts = {};
    for (const table of [...tables.keys()].sort((a, b) => a.localeCompare(b, 'en'))) {
        const [{ count }] = await connection.query(
            `SELECT COUNT(*) AS ${esc('count')} FROM ${tables.get(table)}`,
        );
        counts[table] = Number(count);
    }
    return counts;
}

async function serverVersion(connection, db) {
    if (db === 'sqlite') {
        const [row] = await connection.query('SELECT sqlite_version() AS version');
        return row.version;
    }
    const [row] = await connection.query(
        db === 'postgres' ? 'SHOW server_version' : 'SELECT VERSION() AS version',
    );
    return row.server_version ?? row.version;
}

const phase = phases[process.argv[2]];
if (!phase) {
    throw new Error(`Unknown phase "${process.argv[2]}"`);
}
try {
    await phase();
    process.exit(0);
} catch (error) {
    // eslint-disable-next-line no-console
    console.error(error);
    process.exit(1);
}

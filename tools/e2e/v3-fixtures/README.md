# Vendure 3 fixture databases

Databases that real Vendure 3 releases from npm wrote, for the tests of the upgrade to Vendure 4. The other upgrade specs make a v4 database look like v3 (`rewindChannelsToV3()`, `toV3Shape()`). These databases are what a v3 install has: the schema comes from a migration that the v3 release generated, and the data from that release's own Admin and Shop APIs.

## What a fixture holds

One database per release (`versions.json`: 3.7, 3.8 and 3.9) and database type (SQLite, Postgres, MySQL, MariaDB), with the same shop in each (`seed/seed-shop.mjs`):

- Channels of each pattern that the v4 migration detects: regions (`de`, `at`, `ch` with a second currency), touchpoints (`web`, `app`), B2B segments (`wholesale`, `trade`, net prices), tenants (`acme`, `globex`, a customer email in both), a marketplace of a pure Seller (`bobs-parts`) and a Seller with a storefront (`alices-wares`), whose products are in their Channel and the default Channel only and are sold in seller Orders, and a Seller whose product is in other Channels too (`carols-crafts`), which the v4 Seller detection reads as a Store unless the `sellerChannels` option says otherwise. The manifest gives the kind that the detection should find for each Channel (`sellerKind`).
- A Role for each of 10 Administrators (one with two Roles), two API keys, 10 Customers, Customer groups.
- 20 orders: open (`AddingItems`, `ArrangingPayment`), settled, shipped, delivered, partly cancelled (with an item promotion), cancelled, modified (with a refund), and multivendor orders split into seller orders with a platform fee surcharge.
- StockLocations per region and Seller, stock movements, `trackInventory` on, off and inherited, Channel-level stock settings that differ from the global ones.
- A deleted product whose slug a live product reuses, collections with the same slug in three Channels, two products with the same SKU.
- A custom field on `ProductVariantPrice` and on `Customer`, and a plugin entity (`Supplier`) with a Channels join table.
- On Postgres, the database's session timezone is `America/New_York`, so the v3 `timestamp` columns hold local times.

The ids, order codes and Channel tokens are the same on every build. The manifest next to each dump (`<key>.json`) records what the seed wrote: the row count of every table, the Channels with their pattern, the Administrators, the API keys with their secrets, and every order with the prices that the v3 Admin API gave it. Its type is `V3FixtureManifest` in `v3-fixtures.d.ts`.

Not covered yet: lines that the 3.8 migration rescaled (that needs a 3.7 database upgraded to 3.8), and the layout of `@vendure/v4-upgrade-plugin`, which is not on npm.

## Variants

A variant is the same shop, written by a v3 server with another setup that the upgrade must handle (`VARIANTS` in `v3-fixtures.js`):

- `uuid`: UUID primary keys (`UuidIdStrategy`), on every database. Its ids differ on each build, and so may details that depend on their order: on MySQL, v3 can leave a shipping line with no order behind.
- `schema`: the tables in the Postgres schema `v3shop`, not `public` (`dbConnectionOptions.schema`).
- `prefix`: the `entityPrefix` `v3fx_` on every table, on every database.

`loadV3Fixture(minor, db, { variant })` loads one, and its returned connection options include the `schema` or `entityPrefix` of the variant. A v4 config that upgrades the `uuid` variant uses `UuidIdStrategy` too. Each variant is a dump of its own (`v3-<release>-<db>-<variant>-<hash>`).

## Building

```bash
node tools/e2e/v3-fixtures/v3-fixtures.js --versions 3.7,3.8,3.9 --db sqlite,postgres,mysql,mariadb
```

A spec builds the fixtures it needs when they are missing, so this command is only needed to build them ahead of a run. It installs each release into `~/.cache/vendure-v3-fixtures` (`V3_FIXTURES_INSTALL_DIR`), writes the database on the e2e database server (the ports come from `E2E_POSTGRES_PORT`, `E2E_MYSQL_PORT` and `E2E_MARIADB_PORT`), and puts the dump and its manifest into `__cache__` (`V3_FIXTURES_CACHE_DIR`), which git ignores. Postgres is dumped with `pg_dump` from the `PATH`, or from the `postgres:16` image in Docker. MySQL and MariaDB need no client tools.

The file names contain a hash of `versions.json`, the `seed` folder and `v3-fixtures.js`, so a change to the seed, the releases or the dump code builds new files and never loads a stale dump. `--force` builds them again. `--variants all` (or `--variants uuid,prefix`) builds the variants of each database type instead of the base fixture. CI caches the fixtures with keys that hash the same files. On SQLite, Build & Test has one cache for each release (`.github/actions/cache-sqlite-fixtures`), because a job builds only the releases that its specs need, and a saved cache never changes.

The database drivers are pinned in `versions.json`. npm installs every other package as the registry stood at `registryDate` (`npm install --before`), so a later release of a dependency, such as TypeORM, does not change the fixtures. When you add a release, set `registryDate` to a time after it was published. A build takes a lock file next to its dump, and an install one next to its folder, so that parallel specs and Nx tasks build each one once. A lock whose process has exited is taken over.

A build takes about a minute per release and database: 10 s for the npm install of a release, and 40 to 75 s for the v3 server to write the shop (MySQL is the slowest). The dumps are 0.2 MB (MySQL, MariaDB), 0.3 MB (Postgres) and 1.3 MB (SQLite) each, 6 MB for all twelve. Loading one takes under 0.1 s on SQLite, 2 to 4 s on Postgres and MariaDB, and 7 to 11 s on a MySQL 8 server that keeps its data on disk (the CI service keeps it in memory).

## Using a fixture in a spec

`openV3Fixture()` in `packages/core/e2e/utils/v3-fixture-database.ts` loads a fixture into a new database of the spec's type (`DB`) and opens it with the v4 entities of the spec's test server, as `vendure migrate` opens it. The server's config declares `V3_FIXTURE_CUSTOM_FIELDS`, or the schema migration drops the fixture's custom field columns. See the "a database that Vendure 3.8 wrote" tests in `packages/core/e2e/order-pricing-upgrade.e2e-spec.ts`. Use `V3_FIXTURE_BUILD_TIMEOUT_MS` as the timeout of the setup, since it may build the fixture first.

`loadV3Fixture()` and `dropV3Fixture()` in `v3-fixtures.js` load and drop a fixture without opening it, for example to start a test server on it.

`startV3Server(minor, dbConnectionOptions)` starts the v3 server of the fixture shop (`v3-server.mjs`) of a release on any database, in a child process with no worker. The rolling test of `upgrade-generate-run.e2e-spec.ts` uses it to check what a v3 server still serves after `migrate upgrade run --rolling`: anonymous catalog reads and search.

## Where the upgrade specs run

The specs that upgrade a fixture are `UPGRADE_SPECS` in `.github/workflows/scripts/plan-tests.js`. A pull request to `major` that changes the upgrade code runs them on SQLite. After the push to `major`, Build & Test runs them on SQLite, Postgres, MySQL 8 and MariaDB 11.8, and the `v3 upgrade e2e` workflow (`.github/workflows/upgrade_e2e.yml`) runs them on MariaDB 10.11 and runs the fixture variants on every database. A manual run of that workflow runs everything on every database. To run them locally on one database:

```bash
DB=mariadb bash .github/workflows/scripts/upgrade-e2e.sh @vendure/cli
```

The CLI spec `upgrade-generate-run.e2e-spec.ts` upgrades each release (3.8 and 3.9 on MySQL and MariaDB, whose runs take longest), checks that a second run changes nothing, reverts the constraints of the order pricing columns with `migrate revert` (the backfill is not undone: its `down()` only removes its record), refuses to revert the Channels, and resumes runs that the fault hook (`VENDURE_UPGRADE_FAULT`) killed inside and between the migrations of a 3.8 database. With `UPGRADE_E2E_VARIANTS=true`, which the `v3 upgrade e2e` workflow sets, it also runs the full upgrade of each variant of the database type on 3.8: generate and run, verify and `verify --compare`, and a second run that changes nothing.

## Adding a release

Add it to `releases` in `versions.json`, and add its cache step to `.github/actions/cache-sqlite-fixtures/action.yml`. A workflow test fails when the step is missing. The seed uses only the Admin and Shop APIs of 3.7 and later.

# Vendure Dev Server

This package is not published to npm. It is used in development of the Vendure server and plugins.

## Running

Start the Docker-backed services you need separately before starting the dev server. The development
command does not manage Docker, and all worktrees use the same configured database and other shared
services.

```bash
docker compose up -d postgres_16
```

The standard development command uses [Portless](https://portless.sh/) to give the API and Dashboard
stable URLs without reserving fixed ports:

```bash
cd packages/dev-server
DB=postgres bun run dev
```

The default database is MySQL, although most local development uses Postgres. The database can be
changed to `DB=mysql` or `DB=sqlite` when needed.

The files in `migrations/` are generated for MySQL/MariaDB, so only `DB=mysql` (and `DB=mariadb`) runs
them. `DB=postgres`, `DB=sqlite` and `DB=sqljs` create the schema with `synchronize` and load no
migration files. `DB=sqlite bun run dev:agent` therefore starts on a fresh database without a local MySQL.

On its first run, Portless may ask to install and trust its local HTTPS certificate. If the Portless
proxy cannot start, `dev` fails with the Portless setup instructions rather than falling back to
fixed ports.

The main checkout uses:

- API: `https://vendure.localhost`
- Dashboard: `https://dashboard.vendure.localhost/dashboard/`

Linked worktrees are automatically prefixed with their branch name. A worktree for `fix-order-list`
uses:

- API: `https://fix-order-list.vendure.localhost`
- Dashboard: `https://fix-order-list.dashboard.vendure.localhost/dashboard/`

The Dashboard calls its matching worktree API directly. Browser sessions are isolated by the
worktree-specific API hostname, while Docker resources and database data remain shared.

Before starting any long-running process, `dev` builds the package entry points required by the API
and Dashboard Vite server. It then supervises:

- the Vendure API server;
- the Dashboard Vite development server;
- the `@vendure/common` and `@vendure/core` watchers;
- the Dashboard Vite-plugin and backend-plugin watchers.

Successful dependency rebuilds restart the process that loaded those compiled modules. Dashboard
application changes continue to use Vite HMR.

The workflow keeps the Dashboard backend plugin active for its API and settings features, but does
not build or serve a second static Dashboard. Use the Portless Dashboard URL above. It also skips
the standalone GraphiQL frontend. Running `dev:server` directly retains static Dashboard and
GraphiQL serving for workflows that have already built their frontend assets.

### Agent-driven development

Agents should use the status-aware launcher:

```bash
cd packages/dev-server
bun run dev:agent
```

This runs the same Portless workflow as `bun run dev` and writes its lifecycle state to the current
worktree's ignored `.vendure/dev-server.json` file. It also emits `VENDURE_DEV_EVENT=<json>` lines for
agents that retain the process output.

The lifecycle progresses through `building`, `starting`, and `ready`, with `failed` and `stopping`
events when applicable. `ready` is only published after all package watchers complete their initial
compilation and these endpoints respond successfully:

- the API health endpoint;
- the Dashboard Vite URL;

Watcher-triggered process restarts move the lifecycle back to `starting` until the restarted
endpoint is accepting requests again.

An agent can wait for readiness and discover every URL without parsing human-oriented logs:

```bash
bun run dev:status --wait --json
```

The output has this shape:

```json
{
    "status": "ready",
    "pid": 12345,
    "worktreePath": "/path/to/worktree",
    "apiUrl": "https://fix-order-list.vendure.localhost",
    "dashboardUrl": "https://fix-order-list.dashboard.vendure.localhost/dashboard/",
    "statusFile": "/path/to/worktree/.vendure/dev-server.json"
}
```

Failed or timed-out status responses also include an `error` field.

The first build of `common` and `core` can be slow when several worktrees build at once. The launcher
fails a watcher only after it has printed no TypeScript watch output for 120 seconds. Any output
restarts that timer. Change the limit with `VENDURE_DEV_WATCH_TIMEOUT_SECONDS`:

```bash
VENDURE_DEV_WATCH_TIMEOUT_SECONDS=600 bun run dev:agent
```

`tsc --watch` prints only when a build starts and when it ends, so a single long compile still needs
a limit longer than that compile.

The default readiness timeout is 300 seconds. Override it when needed:

```bash
bun run dev:status --wait --json --timeout 600
```

Stop only the current worktree's agent-managed supervisor with:

```bash
bun run dev:stop
```

`dev:status` and `dev:stop` belong to this launcher and not to `vendure devserver status|wait|stop`.
`vendure dev` supervises the processes of one project and restarts them when the project's own source
changes. This monorepo needs more than that: Portless URLs for each worktree, `tsc --watch` of
`@vendure/common`, `@vendure/core` and the Dashboard, with a server or Dashboard restart after each
rebuild, and a worker lock that is shared by all worktrees on one database. The launcher starts
`vendure dev server` and `vendure dev dashboard` for the project itself, so it keeps its own status
file for the whole set of processes. `vendure devserver` reads the state file of `vendure dev all`,
which this launcher does not write.

The supervisor removes its status file on shutdown. Status and startup commands automatically remove
stale files whose PID is no longer alive, and a second `dev:agent` invocation in the same worktree
fails with the active supervisor PID.

Agent rules:

- reuse shared Docker services and do not shut them down after an individual task;
- use `dev:agent`, not `dev:direct`, when worktrees may run in parallel;
- start `dev:worker` only when worker behavior is part of the test;
- stop only the current worktree's supervisor with `dev:stop`;
- treat the database as shared mutable state and prefer unique test data;
- do not populate, reset, or destructively migrate shared data without checking other active work.

### Worker

The worker is deliberately not started by `bun run dev`, because all worktrees share the same job
queue and database. Start it explicitly only when the work needs worker behavior:

```bash
bun run dev:worker
```

Only one worker may run for this repository. The command stores an advisory lock at
`<primary-repository-root>/.vendure/worker.lock`. If another worktree owns the lock, startup fails and
reports its path and PID. Locks whose process is no longer alive are reclaimed automatically.

### Fixed-port escape hatch

Use the direct workflow when debugging Portless itself or when named local URLs are unsuitable:

```bash
bun run dev:direct
```

This uses the traditional API port `3000` and Dashboard Vite port `5173`, so it is not safe to run
from multiple worktrees simultaneously.

### Manual worktree smoke test

1. Run `bun run dev` in the main checkout and a linked worktree.
2. Confirm both printed Dashboard URLs load and call their matching API hostname.
3. Change a file in `@vendure/core` and confirm that only that worktree's server restarts after the
   successful rebuild.
4. Change Dashboard application code and confirm HMR updates the matching Dashboard.
5. Start `bun run dev:worker` in one checkout and confirm a second checkout reports the lock owner.
6. Stop the first worker and confirm the second checkout can start it.

## Populating data

Test data can be populated by running the `populate` script. This uses the same sample data as is used by the Vendure CLI when running `init`, albeit with the additional step of populating some sample customer & address data too.

Specify the database as above to populate that database:

```bash
[DB=mysql|postgres|sqlite] bun run populate
```

### Multi-Store / Market / Seller / SalesChannel Scenarios

Named v4 scenarios can be populated and run independently to exercise specific Store, Market, SalesChannel, Seller, Listing, CustomerPool, PriceList, and RBAC setups. Each one is a `ScenarioPack`, the same kind of package that `vendure seed` applies, built on the `single-country` preset (US, USD). `populate:scenario` empties the database, applies the preset and seeds the pack, as `vendure seed` does:

```bash
# List available scenarios
bun run populate:scenario -- --list

# Populate a scenario into its own SQLite file (e.g. vendure-marketplace.sqlite)
DB=sqlite bun run populate:scenario marketplace

# Start the dev server with the matching scenario config & SQLite database
DB=sqlite VENDURE_SCENARIO=marketplace bun run dev
```

Available scenarios (see [`./scenarios/README.md`](./scenarios/README.md) for credentials, tokens, and details):
- `omnichannel-markets` — Single Store with 3 Markets (EUR/GBP/USD) and 3 SalesChannels (Web, Mobile, Berlin POS)
- `multi-brand-pools` — 3 Stores across 2 CustomerPools, ALL_EXCEPT vs. ONLY catalogs, and scoped RoleAssignments
- `marketplace` — Multi-vendor marketplace (`MultivendorPlugin`), Sellers, Listings, SellerTaxOrigins, and split Orders
- `b2b-pricing-visibility` — Hierarchical PriceLists, `BuyerVisibilityStrategy`, and `VariantComponentStrategy` kits
- `readiness-and-scale` — StoreReadiness gaps (`broken-store`, `warning-only-store`) + 21 Stores & 12 Sellers for pagination/scale testing

## Load testing

This package also contains scripts for load testing the Vendure server. The load testing infrastructure and scripts are located in the [`./load-testing`](./load-testing) directory.

Load testing is done with [k6](https://docs.k6.io/), and to run them you will need k6 installed and (in Windows) available in your PATH environment variable so that it can be run with the command `k6`.

The load tests assume the existence of the following tables in the  database:

* `vendure-load-testing-1000`
* `vendure-load-testing-10000`
* `vendure-load-testing-100000`

The npm scripts `load-test:1k`, `load-test:10k` and `load-test:100k` will populate their respective databases with test data and then run the k6 scripts against them.

## Running individual scripts

An individual test script may be by specifying the script name as an argument:

```
bun run load-test:1k deep-query.js
```

## pg_stat_statements

The following queries can be used when running load tests against postgres to analyze the queries:

```sql
SELECT 
  dbid,
  (total_time / 1000 / 60) as total, 
  (total_time/calls) as avg, 
  calls,
  query 
FROM pg_stat_statements 
WHERE dbid = <db_id>
ORDER BY total DESC 
LIMIT 100;

-- SELECT pg_stat_statements_reset();
```

### Results

The results of the test are saved to the [`./load-testing/results`](./load-testing/results) directory. Each test run creates two files:

* `load-test-<date>-<product-count>.json` Contains a summary of all load tests run
* `load-test-<date>-<product-count>-<script-name>.csv` Contains time-series data which can be used to create charts

Historical benchmark results with charts can be found in [this Google Sheet](https://docs.google.com/spreadsheets/d/1UaNhmokbNmKDehrnh4m9XO6-DJte-AI-l_Lnji47Qn8/edit?usp=sharing)

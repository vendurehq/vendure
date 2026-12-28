# Vendure

Headless e-commerce framework. Nx monorepo with fixed versioning.

## Development Workflow

1. Make changes to a package
2. Build it (or `bun run watch` for continuous)
3. Update `packages/dev-server/dev-config.ts` if needed
4. Restart dev server
5. Run e2e tests with `bunx nx e2e <package>`

- When editing `@vendure/core`, you usually need to watch `@vendure/common` too: `bun run watch:core-common`
- The dev-server imports packages via TypeScript paths, so rebuilds are picked up on restart
- Switch DB with env var: `DB=postgres` or `DB=sqlite` before `bun run populate`
- Lint with oxlint: `bun run lint`, or `bunx nx run <package>:lint`. The rules are in `.oxlintrc.json`, and `eslint-disable` comments still work. There is no ESLint config.
- Format with oxfmt: `bun run format`, or `bunx oxfmt <files>`. The options are in `.oxfmtrc.json`. `prettier-ignore` comments still work.

## Plugin packages

- The plugin packages (`packages/*-plugin`) get their targets from the local Nx plugin in `tools/nx-plugin`. Do not add `build`, `test` or `e2e` scripts. A script replaces the inferred target, so keep one only when the package needs a different command: asset-server and graphiql keep `build`, and job-queue keeps `e2e`. Use `bunx nx run <package>:<target>`. `nx watch` is a built-in Nx command, so use `bunx nx run <package>:watch`.
- Their `tsconfig*.json` files are generated. Do not edit them. Run `bunx nx sync` after you add an entry point, a `*.spec-d.ts` file or a `.tsx` file. CI runs `bunx nx sync:check`.
- Every package needs a scope tag in `nx.tags`. `bun run lint:boundaries` checks the import rules between scopes (oxlint, `.oxlintrc.boundaries.json`).
- New plugin package: `bunx nx g ./tools/nx-plugin:package <name>-plugin`.
- A new package need not end in `-plugin`. `@vendure/email` replaces `@vendure/email-plugin` and keeps the plain name, so the two can be installed side by side. `@vendure/email-plugin` is deprecated, and both packages export a class named `EmailPlugin`: new code imports it from `@vendure/email`.

## CLI options

- `--dir <dir>` (input field `dir`) selects the directory of the Vendure project, on every command of `@vendure/cli`. Never name that option `--project`: it is reserved for a Vendure Cloud or Console project, by id or slug, and `@vendure/cloud` uses it. The reason is at `PROJECT_DIR_FLAG` in `packages/cli/src/command-host/command-flags.ts`, and `project-dir-option.spec.ts` next to it checks every command.
- `--out` names where a command writes its output, and `--config` names the config file.

## Testing

- **E2E cache**: Seed data gets cached in `packages/<name>/e2e/__data__/`. To reset after a schema change, delete the cached DBs — `rm -f e2e/__data__/*.sqlite`.
- **Parallel e2e runs**: e2e runs on one machine never clash, also from different checkouts (git worktrees), so they need no lock. Each run (one Vitest or Playwright process, so each package that Nx runs) leases a free slot (1 to 13) when it starts, and passes it to its workers in `E2E_SLOT`. The lease ends when the process exits, also on a crash. Watch mode and `playwright --ui` hold their slot until you stop them. When all slots are in use, a run waits for one. The slot sets the Postgres/MySQL database names (`e2e_s<slot>_…`), the Redis key prefixes and the dashboard Playwright ports. A checkout can get another slot on each run: the databases are dropped and created for each test file, and the slot's Redis keys are deleted when the run starts. GitHub Actions uses slot 0, and `E2E_SLOT=<n>` sets the slot. See `tools/e2e/e2e-slot.js`.
- **E2E ports**: the e2e test server listens on port 0, so the operating system gives it a free port. A new spec file needs no port configuration. The `TestServer` writes the real port into `apiOptions.port` of the config that you give to `createTestEnvironment()`, and into the `ConfigService`, when it listens. Read the port after `server.init()`, never at the top level of a `describe()` block. When a spec builds its server config from another config (for example with `mergeConfig()`), read the port from that server config or from `server.app.get(ConfigService)`. A spec that needs another server should listen on port 0 and never on a fixed port. Only the dashboard Playwright tests use fixed ports, two for each slot (`getDashboardE2ePorts()` in `tools/e2e/e2e-slot.js`). A spec that shares a Redis key prefix or another name on a shared service should wrap it in `withE2eSlot()`.
- `@vendure/testing` resolves to its build: after pulling a change to it, run `bunx nx build testing` before e2e.

### Manual CI runs

- Rely on the focused CI of the pull request by default. Do not start a full Build & Test run when you create a pull request or for each push.
- When a change needs more tests, run the narrowest sufficient scope on a stable revision, after the focused checks pass. An earlier scoped run is fine to investigate a specific problem.
- `dashboard` runs the four Dashboard Playwright shards. `cross-database` runs the full e2e suites on SQL.js, MariaDB, MySQL and Postgres. `full` is for an explicit integration check or a benchmark only.
- Always give the scope, because a run without it is a full run: `gh workflow run build_and_test.yml --repo vendurehq/vendure --ref <pr-branch> -f scope=dashboard`. See "Manual runs" in `CONTRIBUTING.md`.

### Dashboard E2E Tests

When adding a new test, **always check existing suites first** before creating a new file:

- `catalog/product-list.spec.ts` — product list behaviour (sorting, column settings, filtering)
- `catalog/products.spec.ts` — product detail page
- `catalog/custom-fields.spec.ts` — custom field rendering, editing, persistence
- `sales/orders.spec.ts` — draft orders, order detail, order modification
- `tests/regression/` — **only** for tests that genuinely don't fit any existing suite

Add a comment referencing the issue number above the test, e.g.:
```ts
// #4393 — product list should default to sorting by updatedAt descending
test('should apply descending updatedAt sort by default', async ({ page }) => {
```

Run dashboard e2e tests from `packages/dashboard`:
```bash
CI=true bunx playwright test --config e2e/playwright.config.ts <test-path> --reporter=list
```

## Commits & Branches

- Include `Fixes #ISSUE_NUMBER` in body, or `Relates to #ISSUE_NUMBER` if not a full fix
- `master` — bug fixes (default PR target)
- `minor` — new features
- `major` — breaking changes

## Gotchas

- **Dashboard stale build**: `packages/dev-server/dist/` accumulates stale Vite build artifacts across branch switches. Vite doesn't clean old hashed files, so old chunks can interfere (e.g. overwriting `window.schemaInfo`). Always `rm -rf packages/dev-server/dist` before rebuilding. Build with `bunx vite build --base /dashboard/ --outDir ../dev-server/dist/dashboard` from `packages/dashboard/`. `dev-config.ts` sets the `DashboardPlugin` `appDir` to `packages/dev-server/dist/dashboard`. Also check no stale Vite dev server is running on port 5173 — `DashboardPlugin` auto-proxies to it instead of serving static files.

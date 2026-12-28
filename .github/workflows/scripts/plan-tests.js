// Prints the test jobs of build_and_test.yml.
//
// The full plan is for pushes, manual runs and pull requests to master and minor. It prints
// matrices: `unit`, `dashboard-e2e`, and `e2e-<db>` for each database. Nx selects the projects.
// It counts the projects that depend on a changed project as affected, so a change to a shared
// package plans the jobs of its consumers too.
// - Unit tests run in three parts: core, the Dashboard, and the other packages. A part gets no job
//   when none of its projects with a `test` target is affected.
// - Core runs its e2e tests in shards (`vitest --shard=<index>/<count>`), because it has most of
//   the e2e specs. The CLI runs in a `cli` job of its own, because it takes longer than all other
//   packages together. On sqljs that job runs every spec. On the other databases it runs only the
//   upgrade specs, because the other CLI specs do not use the database of the job. The other
//   packages with an e2e target run in one `plugins` job for each database. A database gets no jobs
//   when no project with an e2e target is affected.
// - The Dashboard Playwright tests run in the shards of dashboard-e2e-plan.js.
//
// A manual run can select one scope of the full plan (SCOPE): `dashboard` prints only the
// `dashboard-e2e` matrix, and `cross-database` prints only the `e2e-<db>` matrices.
//
// The focused plan is for pull requests to major (FOCUSED=true). Its unit tests run in the same three
// parts, in the `focused-unit` matrix. Each of its other jobs is one job. All of them use Node 22, and
// the e2e job uses sqljs. `planFocused` explains the selection.
//
// Usage: node plan-tests.js <affected | run-many>
//        node plan-tests.js explain [base]   (prints the focused plan of the commits since base)
// In CI, nx-set-shas sets the base and head that `--affected` uses. The focused plan also needs
// BASE_SHA and HEAD_SHA, the base and head commits of the pull request. If Nx or git fails, the
// script fails and writes no output.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { commitId, listChanges, resolveCommit, secondParent } = require('./changed-files');
const { planDashboardE2e } = require('./dashboard-e2e-plan');

const root = path.join(__dirname, '../../..');

const CORE = '@vendure/core';
const CLI = '@vendure/cli';
const DASHBOARD = '@vendure/dashboard';

/** The number of core shards for each database. The core e2e specs take longer on MySQL and Postgres. */
const CORE_SHARDS = {
    sqljs: 5,
    mariadb: 6,
    postgres: 7,
    mysql: 7,
};

/**
 * Core and the dashboard have the longest unit tests. Each runs alone in a job with more Vitest
 * workers. `exclude` takes Nx project patterns. The focused plan uses only `id` and `includes`.
 */
const UNIT_PARTS = [
    { id: 'core', exclude: `*,!${CORE}`, workers: 3, includes: project => project === CORE },
    { id: 'dashboard', exclude: `*,!${DASHBOARD}`, workers: 3, includes: project => project === DASHBOARD },
    {
        id: 'other',
        exclude: `${CORE},${DASHBOARD}`,
        workers: 1,
        includes: project => project !== CORE && project !== DASHBOARD,
    },
];

/**
 * The existing specs that the focused plan runs when a change selects no other spec of its
 * project. Each one starts the app and goes through a main flow: the shop checkout of core and the
 * Dashboard login.
 */
const SMOKE = {
    core: 'e2e/shop-order.e2e-spec.ts',
    playwright: 'e2e/tests/auth/login.spec.ts',
};

/**
 * The core areas that have an e2e spec with the same name, `e2e/<area>.e2e-spec.ts`. A change to
 * the service, the entity folder or the Admin API resolver of an area runs that spec. A change to
 * another core file runs the smoke spec, when the change selects no other core spec.
 */
const CORE_AREAS = [
    'administrator',
    'api-key',
    'asset',
    'auth',
    'collection',
    'country',
    'customer',
    'customer-group',
    'customer-pool',
    'facet',
    'global-settings',
    'listing',
    'market',
    'order',
    'payment-method',
    'price-list',
    'product',
    'product-option',
    'promotion',
    'role',
    'sales-channel',
    'shipping-method',
    'stock-location',
    'store',
    'tag',
    'tax-category',
    'tax-rate',
    'zone',
];
/** The paths of a core area, from the package folder. The groups capture the area. */
const CORE_AREA_PATH =
    /^src\/(?:service\/services\/([\w-]+)\.service\.ts|entity\/([\w-]+)\/[^/]+|api\/resolvers\/admin\/([\w-]+)\.resolver\.ts)$/;

/**
 * The Dashboard route folders (`src/app/routes/_authenticated/_<area>/`) and the Playwright specs
 * (from `e2e/tests`) that test their pages. A change to another Dashboard file runs the smoke spec,
 * when the change selects no other Playwright spec.
 */
const DASHBOARD_AREAS = {
    administrators: ['settings/administrators'],
    'api-keys': ['settings/api-keys'],
    assets: ['catalog/assets'],
    collections: ['catalog/collections'],
    countries: ['settings/countries'],
    'customer-groups': ['settings/customer-groups'],
    'customer-pools': ['settings/customer-pools'],
    customers: ['customers/customers'],
    facets: ['catalog/facets'],
    'global-settings': ['settings/global-settings'],
    listings: ['catalog/listings'],
    markets: ['settings/markets'],
    'option-groups': ['catalog/option-groups'],
    orders: ['sales/orders'],
    'payment-methods': ['settings/payment-methods'],
    'price-lists': ['catalog/price-lists'],
    'product-variants': ['catalog/product-variants'],
    products: ['catalog/products', 'catalog/product-list'],
    profile: ['settings/profile'],
    promotions: ['marketing/promotions'],
    roles: ['settings/roles'],
    'sales-channels': ['settings/sales-channels'],
    sellers: ['settings/sellers'],
    'shipping-methods': ['settings/shipping-methods'],
    'stock-locations': ['settings/stock-locations'],
    stores: ['settings/stores'],
    system: ['system/job-queue', 'system/scheduled-tasks'],
    'tax-categories': ['settings/tax-categories'],
    'tax-rates': ['settings/tax-rates'],
    zones: ['settings/zones'],
};
/** A file in a Dashboard route folder, from the package folder. The group captures the area. */
const DASHBOARD_AREA_PATH = /^src\/app\/routes\/_authenticated\/_([\w-]+)\//;

/** The local actions in `.github/actions` that the focused test jobs run. */
const TEST_ACTIONS = ['setup', 'restore-nx-cache', 'cache-sqlite-fixtures'];
/**
 * Files that change no product code and no test: the files in `.github` except `TEST_ACTIONS`,
 * documentation, and the Markdown files at the root. The focused plan gives them no jobs, and
 * does not give them to Nx: Nx counts a change to a workflow as a change to every project with an
 * e2e target. The `detect changes` job tests the workflow scripts. The fixtures and the Verdaccio
 * config are for Publish & Install, which runs on the push to major.
 */
const INERT = new RegExp(
    String.raw`^(?:\.github/(?!actions/(?:${TEST_ACTIONS.join('|')})/)|docs/|[^/]+\.md$)`,
);
/**
 * A unit test file, outside the `e2e` folder of a package. Its own package runs it, so it changes
 * no other package and no e2e test.
 */
const UNIT_SPEC = /(?<!\.e2e)\.spec(?:-d)?\.[cm]?[jt]sx?$|\/__snapshots__\//;
/** The files that both the core and the Dashboard smoke tests depend on. */
const ROOT_INPUTS = new RegExp(
    String.raw`^(?:bun\.lock|package\.json|bunfig\.toml|tsconfig\.json|\.github/actions/(?:${TEST_ACTIONS.join('|')})/.+)$`,
);
/** The packages that core builds on. A change to them runs the core smoke test. */
const CORE_INPUTS = /^(?:packages\/(?:common|testing)\/|tools\/e2e\/)/;
/**
 * The code of the upgrade of a v3 database to v4: the migration generator and its helpers in core,
 * the `vendure migrate` commands and the v3 fixture databases.
 */
const UPGRADE_INPUTS =
    /^(?:packages\/core\/src\/(?:migrate\.ts$|migration-utils\/)|packages\/cli\/src\/commands\/migrate\/|tools\/e2e\/v3-fixtures\/)/;
/**
 * The e2e specs that upgrade the databases that real v3 releases wrote (tools/e2e/v3-fixtures),
 * for each project, from the package folder. A change to `UPGRADE_INPUTS` runs them. The specs
 * of the CLI are also those that the full plan runs on MariaDB, MySQL and Postgres.
 */
const UPGRADE_SPECS = {
    [CORE]: [
        'e2e/order-pricing-upgrade.e2e-spec.ts',
        'e2e/v3-upgrade-empty-database.e2e-spec.ts',
        'e2e/v3-upgrade-verify-finish.e2e-spec.ts',
    ],
    [CLI]: [
        'e2e/upgrade-generate-run.e2e-spec.ts',
        'e2e/upgrade-plugin-steps.e2e-spec.ts',
        'e2e/upgrade-previews.e2e-spec.ts',
        'e2e/upgrade-rehearse.e2e-spec.ts',
        'e2e/upgrade-resume.e2e-spec.ts',
        'e2e/upgrade-rolling.e2e-spec.ts',
    ],
};
/**
 * The tests of the variants of the fixture shop, which run with `UPGRADE_E2E_VARIANTS=true`: their
 * spec, from packages/cli, and a Vitest test name pattern. A push to major runs only these tests in
 * upgrade_e2e.yml, except on MariaDB 10.11. The pattern has no space or quote, so that it passes
 * through `nx run` as one argument.
 */
const UPGRADE_VARIANT_TESTS = {
    spec: 'e2e/upgrade-generate-run.e2e-spec.ts',
    testNamePattern: 'full.upgrade.of.the..+.variant',
};
/** A Dashboard Playwright spec, from the package folder. */
const PLAYWRIGHT_SPEC = /^e2e\/(?:tests|layout-stability)\/.+\.spec\.ts$/;
/** The key of the Dashboard Playwright specs in the selections of `planFocused`. */
const PLAYWRIGHT = `${DASHBOARD} Playwright`;

/**
 * @param {string} inPackage A path in packages/core.
 * @returns {string[]} The e2e spec of the core area of the path, or none.
 */
function coreAreaSpecs(inPackage) {
    const match = CORE_AREA_PATH.exec(inPackage);
    const area = match && (match[1] ?? match[2] ?? match[3]);
    return CORE_AREAS.includes(area) ? [`e2e/${area}.e2e-spec.ts`] : [];
}

/**
 * @param {string} inPackage A path in packages/dashboard.
 * @returns {string[]} The Playwright specs of the route folder of the path, or none.
 */
function dashboardAreaSpecs(inPackage) {
    const area = DASHBOARD_AREA_PATH.exec(inPackage)?.[1];
    return Object.hasOwn(DASHBOARD_AREAS, area)
        ? DASHBOARD_AREAS[area].map(spec => `e2e/tests/${spec}.spec.ts`)
        : [];
}

const byName = (a, b) => a.localeCompare(b);

/**
 * The jobs give a spec path to Vitest or Playwright as a filter, so it may contain only letters,
 * digits, `_`, `.`, `-` and `/`.
 * @param {string} file
 */
function checkPath(file) {
    if (!/^[\w./-]+$/.test(file)) {
        throw new Error(`The focused plan cannot give "${file}" to a test runner as a filter.`);
    }
    return file;
}

/**
 * An area spec runs only when the checkout has it. The change can delete or rename it.
 * @param {string} packageDir
 * @param {string[]} specs
 */
function existingSpecs(packageDir, specs) {
    return specs.filter(spec => fs.existsSync(path.join(root, packageDir, spec)));
}

/**
 * What a changed file selects in the e2e tests of one project, or of the Dashboard Playwright
 * specs (`PLAYWRIGHT`): the whole target (`all`) or specs. A rule with no specs selects the smoke
 * spec, when no other rule selects a spec of the project. `unmapped` selects nothing.
 * @typedef {{ key: string, all?: boolean, specs?: string[] } | { unmapped: true }} E2eRule
 */

/**
 * @param {string} key
 * @param {string} inPackage A changed spec, from the package folder.
 * @param {string} status The git status of the spec. A deleted spec (`D`) runs nothing.
 * @returns {E2eRule}
 */
function specRule(key, inPackage, status) {
    return status === 'D' ? { unmapped: true } : { key, specs: [checkPath(inPackage)] };
}

/**
 * @param {string} inPackage A changed file in packages/dashboard.
 * @param {string} status
 * @returns {E2eRule}
 */
function dashboardRule(inPackage, status) {
    if (PLAYWRIGHT_SPEC.test(inPackage)) {
        return specRule(PLAYWRIGHT, inPackage, status);
    }
    if (inPackage.startsWith('plugin/')) {
        return { key: DASHBOARD, all: true };
    }
    return { key: PLAYWRIGHT, specs: existingSpecs('packages/dashboard', dashboardAreaSpecs(inPackage)) };
}

/**
 * @param {string} name A project with an e2e target, except the Dashboard.
 * @param {string} inPackage A changed file of the project.
 * @param {string} status
 * @returns {E2eRule}
 */
function packageRule(name, inPackage, status) {
    if (inPackage.endsWith('.e2e-spec.ts')) {
        return specRule(name, inPackage, status);
    }
    if (name === CORE) {
        return { key: CORE, specs: existingSpecs('packages/core', coreAreaSpecs(inPackage)) };
    }
    return { key: name, all: true };
}

/**
 * @param {{ status: string, file: string }} change A change that is not inert and no unit spec.
 * @param {{ name?: string, inPackage: string }} owner The project of the file.
 * @param {string[]} e2eProjects
 * @returns {E2eRule[]}
 */
function e2eRules(change, owner, e2eProjects) {
    const rules = baseE2eRules(change, owner, e2eProjects);
    if (!UPGRADE_INPUTS.test(change.file)) {
        return rules;
    }
    const upgradeRules = Object.entries(UPGRADE_SPECS)
        .filter(([project]) => e2eProjects.includes(project))
        .map(([project, specs]) => ({ key: project, specs: existingSpecs(packageDirOf(project), specs) }));
    return [...rules, ...upgradeRules];
}

/** @param {string} project A project of `UPGRADE_SPECS`. */
function packageDirOf(project) {
    return `packages/${project.replace('@vendure/', '')}`;
}

/**
 * @param {{ status: string, file: string }} change
 * @param {{ name?: string, inPackage: string }} owner
 * @param {string[]} e2eProjects
 * @returns {E2eRule[]}
 */
function baseE2eRules({ status, file }, { name, inPackage }, e2eProjects) {
    if (ROOT_INPUTS.test(file)) {
        return [{ key: CORE }, { key: PLAYWRIGHT }];
    }
    if (CORE_INPUTS.test(file)) {
        return [{ key: CORE }];
    }
    if (name === DASHBOARD) {
        return [dashboardRule(inPackage, status)];
    }
    if (e2eProjects.includes(name)) {
        return [packageRule(name, inPackage, status)];
    }
    return [{ unmapped: true }];
}

/**
 * @param {string} file A changed file.
 * @param {(packageDir: string) => string} projectName
 * @returns {{ name?: string, inPackage: string, unitSpec: boolean, testFile: boolean }}
 */
function ownerOf(file, projectName) {
    const [, packageDir = '', inPackage = ''] = /^(packages\/[^/]+)\/(.+)$/.exec(file) ?? [];
    const name =
        packageDir && fs.existsSync(path.join(root, packageDir, 'package.json'))
            ? projectName(packageDir)
            : undefined;
    const e2eFile = inPackage.startsWith('e2e/');
    const unitSpec = Boolean(inPackage) && !e2eFile && UNIT_SPEC.test(inPackage);
    const testFile = unitSpec || e2eFile || inPackage.endsWith('.e2e-spec.ts');
    return { name, inPackage, unitSpec, testFile };
}

/**
 * @param {string[]} projects The projects with a test target that CI must test.
 * @returns {Array<{ id: string, exclude: string, workers: number }>} The unit test jobs.
 */
function planUnit(projects) {
    return UNIT_PARTS.filter(part => projects.some(part.includes)).map(({ id, exclude, workers }) => ({
        id,
        exclude,
        workers,
    }));
}

/**
 * @param {string[]} projects The projects whose unit tests the focused plan selects.
 * @returns {Array<{ id: string, projects: string }>} The unit test jobs. `projects` is the value of
 *   the Nx option `--projects`.
 */
function planFocusedUnit(projects) {
    return UNIT_PARTS.map(({ id, includes }) => ({
        id,
        projects: projects.filter(includes).join(','),
    })).filter(part => part.projects);
}

/**
 * @param {string[]} projects The projects with an e2e target that CI must test.
 * @returns {Record<string, Array<{ id: string, shard?: string, specs?: string }>>} The jobs for
 *   each database. A `cli` job without `specs` runs every spec.
 */
function planE2e(projects) {
    const hasCore = projects.includes(CORE);
    const hasCli = projects.includes(CLI);
    const hasPlugins = projects.some(project => project !== CORE && project !== CLI);
    return Object.fromEntries(
        Object.entries(CORE_SHARDS).map(([db, count]) => {
            const jobs = [];
            if (hasPlugins) {
                jobs.push({ id: 'plugins' });
            }
            if (hasCli) {
                jobs.push(
                    db === 'sqljs' ? { id: 'cli' } : { id: 'cli', specs: UPGRADE_SPECS[CLI].join(' ') },
                );
            }
            if (hasCore) {
                for (let index = 1; index <= count; index++) {
                    jobs.push({ id: `core-${index}`, shard: `${index}/${count}` });
                }
            }
            return [db, jobs];
        }),
    );
}

/**
 * Selects the focused jobs of a pull request to major from its changed files. Each rule links a
 * file to tests by its folder or its name as a spec. A renamed file counts as deleted and added.
 * The plan names the e2e suites that it does not run in full in `deferred`, and the changed files
 * that select no e2e spec in `unmapped`. The push to major runs the full tests.
 *
 * - Build and unit tests: Nx lists the projects that the product files affect, with the projects
 *   that depend on them. A unit test file or an e2e file only adds the unit tests of its own
 *   package. The files of `INERT` add nothing.
 * - e2e on sqljs: a changed e2e spec runs that spec. Another change in a package with an e2e
 *   target runs the whole target of the package, except core: its target has more than 250 specs.
 *   A change to a core area of `CORE_AREAS` runs the spec of that area. Another change to core, to
 *   the packages that core builds on or to the root files runs the core smoke spec. A change to
 *   the upgrade of a v3 database (`UPGRADE_INPUTS`) also runs the upgrade specs of core and the
 *   CLI (`UPGRADE_SPECS`), which upgrade real v3 databases on SQLite. Their MariaDB, MySQL and
 *   Postgres runs are in the full tests of the push to major.
 * - Dashboard Playwright: a changed spec runs that spec. A change to a route folder of
 *   `DASHBOARD_AREAS` runs the specs of that area. Another change to the Dashboard app, its other
 *   e2e files or the root files runs the Dashboard smoke spec. A change to the Dashboard plugin
 *   runs the Dashboard e2e target, which tests the plugin.
 * - The smoke spec of a project runs only when the change selects no other spec of that project.
 *   A deleted spec runs nothing, and an area spec that the change deletes is not selected.
 *
 * @param {Array<{ status: string, file: string }>} changes
 * @param {{
 *   affected: (files: string[], target: string) => string[],
 *   e2eProjects: string[],
 *   testProjects: string[],
 *   projectName: (packageDir: string) => string,
 * }} nx
 * @returns {{ build: string[], unit: string[], e2e: Array<{ project: string, files: string }>,
 *   playwright: string[], deferred: string[], unmapped: string[] }}
 */
function planFocused(changes, nx) {
    /** @type {FocusedState} */
    const state = {
        productFiles: [],
        unit: new Set(),
        selections: new Map(),
        e2eAffected: new Set(),
        unmapped: [],
    };
    for (const change of changes.filter(({ file }) => !INERT.test(file))) {
        addChange(state, change, nx);
    }
    if (state.productFiles.length) {
        nx.affected(state.productFiles, 'test').forEach(project => state.unit.add(project));
        nx.affected(state.productFiles, 'e2e').forEach(project => state.e2eAffected.add(project));
    }
    return focusedResult(state, nx.affected);
}

/**
 * What `planFocused` has found so far.
 * @typedef {{
 *   productFiles: string[],
 *   unit: Set<string>,
 *   selections: Map<string, { all: boolean, specs: Set<string> }>,
 *   e2eAffected: Set<string>,
 *   unmapped: string[],
 * }} FocusedState
 * `selections` holds the e2e tests to run for each project, and for the Dashboard Playwright specs
 * (`PLAYWRIGHT`): the whole target or the selected specs. A key with neither runs the smoke spec.
 * `e2eAffected` holds the projects whose e2e tests the change can alter, with the projects that
 * depend on them.
 */

/**
 * @param {FocusedState} state
 * @param {{ status: string, file: string }} change
 * @param {{ e2eProjects: string[], testProjects: string[], projectName: (packageDir: string) => string }} nx
 */
function addChange(state, change, { e2eProjects, testProjects, projectName }) {
    const owner = ownerOf(change.file, projectName);
    if (!owner.testFile) {
        state.productFiles.push(change.file);
    } else if (testProjects.includes(owner.name)) {
        state.unit.add(owner.name);
    }
    if (owner.unitSpec) {
        return;
    }
    if (owner.testFile && e2eProjects.includes(owner.name)) {
        state.e2eAffected.add(owner.name);
    }
    for (const rule of e2eRules(change, owner, e2eProjects)) {
        addRule(state, rule, change.file);
    }
}

/**
 * @param {FocusedState} state
 * @param {E2eRule} rule
 * @param {string} file The changed file that gives the rule.
 */
function addRule(state, rule, file) {
    if ('unmapped' in rule) {
        state.unmapped.push(file);
        return;
    }
    const selection = state.selections.get(rule.key) ?? { all: false, specs: new Set() };
    selection.all ||= Boolean(rule.all);
    (rule.specs ?? []).forEach(spec => selection.specs.add(spec));
    state.selections.set(rule.key, selection);
}

/**
 * @param {FocusedState} state
 * @param {(files: string[], target: string) => string[]} affected
 */
function focusedResult({ productFiles, unit, selections, e2eAffected, unmapped }, affected) {
    const specsOf = (key, smoke) => {
        const { specs } = selections.get(key);
        return specs.size ? [...specs] : [smoke];
    };
    const e2e = [...selections]
        .filter(([key]) => key !== PLAYWRIGHT)
        .map(([project, { all }]) => ({ project, files: all ? '' : specsOf(project, SMOKE.core).join(' ') }));
    const playwright = selections.has(PLAYWRIGHT) ? specsOf(PLAYWRIGHT, SMOKE.playwright) : [];
    const deferred = [...e2eAffected]
        .filter(project => !selections.get(project)?.all)
        .sort(byName)
        .map(project => `${project}:e2e`);
    if (e2eAffected.has(DASHBOARD) || playwright.length) {
        deferred.push(PLAYWRIGHT);
    }
    return {
        build: productFiles.length ? affected(productFiles, 'build') : [],
        unit: [...unit].sort(byName),
        e2e,
        playwright,
        deferred,
        unmapped,
    };
}

/**
 * @param {ReturnType<typeof planFocused>} plan
 * @returns {string} The plan as Markdown, for the job summary and the `explain` command.
 */
function describeFocused(plan) {
    const list = items => (items.length ? items.map(item => `- ${item}`).join('\n') : '- none');
    const e2e = plan.e2e.map(({ project, files }) => `${project}: ${files || 'all specs'}`);
    return [
        '## Focused tests of this pull request',
        '',
        `Build:\n${list(plan.build)}`,
        '',
        `Unit tests:\n${list(plan.unit)}`,
        '',
        `e2e tests on sqljs:\n${list(e2e)}`,
        '',
        `Dashboard Playwright specs:\n${list(plan.playwright)}`,
        '',
        'Deferred: these e2e suites run in full only on the push to major, also on MariaDB, MySQL',
        'and Postgres (Node 22 only), and on Node 24 with SQL.js, with Publish & Install:',
        list(plan.deferred),
        '',
        `Changed files that select no e2e spec:\n${list(plan.unmapped)}`,
        '',
    ].join('\n');
}

/**
 * @param {string} nxCommand
 * @param {string} target
 * @param {string[]} [files] The changed files that `--affected` uses instead of the base and head.
 * @returns {string[]}
 */
function listProjects(nxCommand, target, files) {
    // Runs the Nx CLI with the current Node binary, so that the command does not depend on PATH.
    const args = [require.resolve('nx/bin/nx.js'), 'show', 'projects', '--withTarget', target, '--json'];
    let input;
    if (nxCommand === 'affected') {
        args.push('--affected');
        if (files) {
            args.push('--stdin');
            input = stdinFileList(files);
        }
    } else if (nxCommand !== 'run-many') {
        throw new Error(`Unknown Nx command "${nxCommand}". Use "affected" or "run-many".`);
    }
    return JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8', input }));
}

/**
 * Nx reads the changed files of `--stdin` one on each line. Standard input has no size limit,
 * unlike one argument, and keeps the commas and spaces that `--files` reads as separators.
 * @param {string[]} files
 * @returns {string}
 */
function stdinFileList(files) {
    const broken = files.find(file => file.includes('\n'));
    if (broken !== undefined) {
        throw new Error(`Nx cannot read the changed file ${JSON.stringify(broken)}: it has a line break.`);
    }
    return files.map(file => `${file}\n`).join('');
}

/** @param {string} packageDir */
function readProjectName(packageDir) {
    return JSON.parse(fs.readFileSync(path.join(root, packageDir, 'package.json'), 'utf8')).name;
}

/**
 * @param {ReturnType<typeof planFocused>} plan
 * @returns {string[]} The lines for GITHUB_OUTPUT.
 */
function focusedOutputs(plan) {
    return [
        'plan=focused',
        'unit=[]',
        'dashboard-e2e=[]',
        ...Object.keys(CORE_SHARDS).map(db => `e2e-${db}=[]`),
        `focused-build=${plan.build.join(',')}`,
        `focused-unit=${JSON.stringify(planFocusedUnit(plan.unit))}`,
        `focused-e2e=${JSON.stringify(plan.e2e)}`,
        `focused-playwright=${plan.playwright.join(' ')}`,
    ];
}

/**
 * @param {Array<{ status: string, file: string }>} changes
 * @param {(nxCommand: string, target: string, files?: string[]) => string[]} list
 * @param {(packageDir: string) => string} projectName
 */
function focusedPlan(changes, list, projectName) {
    for (const [packageDir, file] of [
        ['packages/core', SMOKE.core],
        ['packages/dashboard', SMOKE.playwright],
    ]) {
        if (!fs.existsSync(path.join(root, packageDir, file))) {
            throw new Error(`The smoke spec ${packageDir}/${file} does not exist.`);
        }
    }
    return planFocused(changes, {
        affected: (files, target) => list('affected', target, files),
        e2eProjects: list('run-many', 'e2e'),
        testProjects: list('run-many', 'test'),
        projectName,
    });
}

/** The scopes of a manual run other than `full`. Each one is also the name of its plan. */
const SCOPES = ['dashboard', 'cross-database'];

/**
 * @param {string} nxCommand
 * @param {{
 *   list?: (nxCommand: string, target: string, files?: string[]) => string[],
 *   changes?: Array<{ status: string, file: string }>,
 *   projectName?: (packageDir: string) => string,
 *   scope?: string,
 * }} options `changes` selects the focused plan. `scope` selects a part of the full plan.
 * @returns {string[]} The lines for GITHUB_OUTPUT.
 */
function planTests(
    nxCommand,
    { list = listProjects, changes, projectName = readProjectName, scope = 'full' } = {},
) {
    if (changes) {
        return focusedOutputs(focusedPlan(changes, list, projectName));
    }
    if (scope !== 'full' && !SCOPES.includes(scope)) {
        const choices = SCOPES.map(s => `"${s}"`).join(' or ');
        throw new Error(`Unknown scope "${scope}". Use "full", ${choices}.`);
    }
    const unit = scope === 'full' ? planUnit(list(nxCommand, 'test')) : [];
    const dashboardE2e = scope === 'cross-database' ? [] : planDashboardE2e();
    const e2eProjects = scope === 'dashboard' ? [] : list(nxCommand, 'e2e');
    return [
        `plan=${scope}`,
        `unit=${JSON.stringify(unit)}`,
        `dashboard-e2e=${JSON.stringify(dashboardE2e)}`,
        ...Object.entries(planE2e(e2eProjects)).map(([db, jobs]) => `e2e-${db}=${JSON.stringify(jobs)}`),
    ];
}

if (require.main === module) {
    if (process.argv[2] === 'explain') {
        // Prints the focused plan of the commits since a base, by default origin/major. It runs no
        // tests and needs no build.
        const base = resolveCommit(process.argv[3] ?? 'origin/major');
        console.log(describeFocused(focusedPlan(listChanges(base), listProjects, readProjectName)));
        process.exit(0);
    }
    let lines;
    if (process.env.FOCUSED === 'true') {
        // The run tests the merge commit of the pull request. Its second parent must be the head
        // that the run reports on, so that the diff below is the diff of that head.
        const head = commitId(process.env.HEAD_SHA, 'HEAD_SHA');
        const tested = secondParent();
        if (tested !== head) {
            throw new Error(`The checkout tests ${tested}, not the head ${head} of the pull request.`);
        }
        const plan = focusedPlan(listChanges(process.env.BASE_SHA), listProjects, readProjectName);
        lines = focusedOutputs(plan);
        if (process.env.GITHUB_STEP_SUMMARY) {
            fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, describeFocused(plan));
        }
    } else {
        lines = planTests(process.argv[2], { scope: process.env.SCOPE });
    }
    if (process.env.GITHUB_OUTPUT) {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
    }
    console.log(lines.join('\n'));
}

module.exports = {
    describeFocused,
    planE2e,
    planFocused,
    planFocusedUnit,
    planTests,
    planUnit,
    listProjects,
    CORE_AREAS,
    CORE_SHARDS,
    DASHBOARD_AREAS,
    SCOPES,
    SMOKE,
    TEST_ACTIONS,
    UPGRADE_SPECS,
    UPGRADE_VARIANT_TESTS,
};

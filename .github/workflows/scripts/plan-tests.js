// Prints the test jobs of build_and_test.yml as matrices: `unit`, `dashboard-e2e`, and `e2e-<db>`
// for each database.
//
// Nx selects the projects. It counts the projects that depend on a changed project as affected,
// so a change to a shared package plans the jobs of its consumers too.
// - Unit tests run in three parts: core, the Dashboard, and the other packages. A part gets no job
//   when none of its projects with a `test` target is affected.
// - Core runs its e2e tests in shards (`vitest --shard=<index>/<count>`), because it has most of
//   the e2e specs. The other packages with an e2e target run in one `plugins` job for each
//   database. A database gets no jobs when no project with an e2e target is affected.
// - The Dashboard Playwright tests run in the shards of dashboard-e2e-plan.js.
//
// With SELECT_TESTS=true and BASE_SHA set, the plan also looks at the changed files
// (`selectTests`). The workflow sets them for pull requests to major. Pushes, other branches,
// a manual run and a change to a workflow get the full plan of the affected projects.
//
// Usage: node plan-tests.js <affected | run-many>
// In CI, nx-set-shas sets the base and head that `--affected` uses. If Nx or git fails, the script
// fails and writes no output.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { listChanges } = require('./changed-files');
const { planDashboardE2e } = require('./dashboard-e2e-plan');

const root = path.join(__dirname, '../../..');

const CORE = '@vendure/core';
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
 * workers. `exclude` takes Nx project patterns.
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
 * A Vitest e2e spec of a package. No other file imports a spec. The `e2e` folder of the Dashboard
 * holds Playwright tests: its Vitest e2e spec is in `plugin`.
 */
const E2E_SPEC = /^(packages\/(?!dashboard\/)[^/]+)\/(e2e\/[^\s]+\.e2e-spec\.ts)$/;
/** A Dashboard Playwright spec. No other file imports a spec. */
const PLAYWRIGHT_SPEC = /^packages\/dashboard\/(e2e\/(?:tests|layout-stability)\/[^\s]+\.spec\.ts)$/;
/**
 * The Dashboard app and its Playwright tests. The Vitest e2e target of the Dashboard tests only
 * `plugin`, which imports nothing from these folders (plan-tests.test.js checks this).
 */
const DASHBOARD_APP = /^packages\/dashboard\/(src|e2e)\//;

/**
 * Selects tests by the changed files, where a file has a known link to its tests:
 * - When the pull request adds or changes only e2e and Playwright spec files, the jobs run those
 *   specs only, on every database, and no unit tests: the unit test configs do not include
 *   e2e specs, and no other file imports a spec.
 * - When it changes only the Dashboard app and its Playwright tests, the e2e jobs leave out the
 *   Dashboard's Vitest e2e target.
 * Any other change, a deleted or renamed file, a fixture, a helper, a config or setup file, gets
 * the full plan of the affected projects.
 *
 * @param {Array<{ status: string, file: string }>} changes
 * @returns {{ specs?: { e2e: Map<string, string[]>, playwright: string[] }, skipDashboardE2e?: boolean }}
 */
function selectTests(changes) {
    if (!changes.length || changes.some(({ status }) => status !== 'A' && status !== 'M')) {
        return {};
    }
    if (changes.every(({ file }) => E2E_SPEC.test(file) || PLAYWRIGHT_SPEC.test(file))) {
        const e2e = new Map();
        const playwright = [];
        for (const { file } of changes) {
            const spec = E2E_SPEC.exec(file);
            if (spec) {
                e2e.set(spec[1], [...(e2e.get(spec[1]) ?? []), spec[2]]);
            } else {
                playwright.push(PLAYWRIGHT_SPEC.exec(file)[1]);
            }
        }
        return { specs: { e2e, playwright } };
    }
    return { skipDashboardE2e: changes.every(({ file }) => DASHBOARD_APP.test(file)) };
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
 * @param {string[]} projects The projects with an e2e target that CI must test.
 * @returns {Record<string, Array<{ id: string, shard?: string }>>} The jobs for each database.
 */
function planE2e(projects) {
    const hasCore = projects.includes(CORE);
    const hasPlugins = projects.some(project => project !== CORE);
    return Object.fromEntries(
        Object.entries(CORE_SHARDS).map(([db, count]) => {
            const jobs = [];
            if (hasPlugins) {
                jobs.push({ id: 'plugins' });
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
 * @param {Map<string, string[]>} specs The changed e2e specs of each package folder.
 * @param {(packageDir: string) => string} projectName
 * @returns {Record<string, Array<{ id: string, project: string, files: string }>>} The same jobs
 * for each database: one for each package, which runs its changed specs.
 */
function planSelectedE2e(specs, projectName) {
    const jobs = [...specs].map(([packageDir, files]) => ({
        id: `selected-${path.basename(packageDir)}`,
        project: projectName(packageDir),
        files: files.join(' '),
    }));
    return Object.fromEntries(Object.keys(CORE_SHARDS).map(db => [db, jobs]));
}

/**
 * @param {string} nxCommand
 * @param {string} target
 * @returns {string[]}
 */
function listProjects(nxCommand, target) {
    // Runs the Nx CLI with the current Node binary, so that the command does not depend on PATH.
    const args = [require.resolve('nx/bin/nx.js'), 'show', 'projects', '--withTarget', target, '--json'];
    if (nxCommand === 'affected') {
        args.push('--affected');
    } else if (nxCommand !== 'run-many') {
        throw new Error(`Unknown Nx command "${nxCommand}". Use "affected" or "run-many".`);
    }
    return JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }));
}

/** @param {string} packageDir */
function readProjectName(packageDir) {
    return JSON.parse(fs.readFileSync(path.join(root, packageDir, 'package.json'), 'utf8')).name;
}

/**
 * @param {string} nxCommand
 * @param {{
 *   list?: (nxCommand: string, target: string) => string[],
 *   changes?: Array<{ status: string, file: string }>,
 *   projectName?: (packageDir: string) => string,
 * }} options `changes` turns on the selection by changed files, for `affected` only.
 * @returns {string[]} The lines for GITHUB_OUTPUT.
 */
function planTests(nxCommand, { list = listProjects, changes, projectName = readProjectName } = {}) {
    const selection = changes && nxCommand === 'affected' ? selectTests(changes) : {};
    let unit;
    let e2e;
    let dashboardE2e;
    if (selection.specs) {
        unit = [];
        e2e = planSelectedE2e(selection.specs.e2e, projectName);
        dashboardE2e = selection.specs.playwright.length
            ? [{ id: 'selected', files: selection.specs.playwright.join(' ') }]
            : [];
    } else {
        unit = planUnit(list(nxCommand, 'test'));
        e2e = planE2e(
            list(nxCommand, 'e2e').filter(project => !selection.skipDashboardE2e || project !== DASHBOARD),
        );
        dashboardE2e = planDashboardE2e();
    }
    return [
        `unit=${JSON.stringify(unit)}`,
        `dashboard-e2e=${JSON.stringify(dashboardE2e)}`,
        ...Object.entries(e2e).map(([db, jobs]) => `e2e-${db}=${JSON.stringify(jobs)}`),
    ];
}

if (require.main === module) {
    const select = process.env.SELECT_TESTS === 'true';
    if (select && !process.env.BASE_SHA) {
        throw new Error('SELECT_TESTS needs BASE_SHA, the base commit of the pull request.');
    }
    const lines = planTests(process.argv[2], {
        changes: select ? listChanges(process.env.BASE_SHA) : undefined,
    });
    if (process.env.GITHUB_OUTPUT) {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
    }
    console.log(lines.join('\n'));
}

module.exports = { planE2e, planTests, planUnit, selectTests, CORE_SHARDS };

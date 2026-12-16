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
// (`selectTests`). The workflow sets them for pull requests to major. Pushes, other branches and
// a manual run get the full plan of the affected projects.
// - A pull request that changes only the CI files of `CI_ONLY` gets the smoke plan: one small job
//   of each kind, which runs the changed workflow steps. Before that, the script checks the full
//   plan with the real Nx project graph.
// - A pull request that changes another workflow file, a composite action, or a CI file together
//   with other files gets the full plan of all projects (detect-changes.sh selects `run-many`).
//
// Usage: node plan-tests.js <affected | run-many>
// In CI, nx-set-shas sets the base and head that `--affected` uses. If Nx or git fails, the script
// fails and writes no output.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { listChanges, listTrackedFiles } = require('./changed-files');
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
 * A Vitest e2e spec of a package. The `e2e` folder of the Dashboard holds Playwright tests: its
 * Vitest e2e spec is in `plugin`. The jobs give the path to Vitest and Playwright as a filter, so
 * the patterns accept only letters, digits, `_`, `.`, `-` and `/`.
 */
const E2E_SPEC = /^(packages\/(?!dashboard\/)[\w.-]+)\/(e2e\/[\w./-]+\.e2e-spec\.ts)$/;
/** A Dashboard Playwright spec. */
const PLAYWRIGHT_SPEC = /^packages\/dashboard\/(e2e\/(?:tests|layout-stability)\/[\w./-]+\.spec\.ts)$/;
/**
 * The packages whose unit `test` target type-checks the `e2e` folder, so a change to an e2e spec can
 * make the unit tests fail (plan-tests.test.js checks this list).
 */
const E2E_TYPE_CHECKED = new Set(['packages/cli']);
/** The source files that can import a spec. */
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
/**
 * The Dashboard app and its Playwright tests. The Vitest e2e target of the Dashboard tests only
 * `plugin`, which imports nothing from these folders (plan-tests.test.js checks this).
 */
const DASHBOARD_APP = /^packages\/dashboard\/(src|e2e)\//;

/**
 * The CI files that only the jobs of Build & Test, or a workflow that is not part of Build & Test,
 * use, and a document that no job reads. The smoke plan runs every script of this folder that
 * Build & Test runs (plan-tests.test.js checks this). A change to codegen.yml, which Build & Test
 * calls, or to a composite action that every job uses, is not in this list.
 */
const CI_ONLY = [
    /^\.github\/workflows\/(?!codegen\.yml$)[\w-]+\.yml$/,
    /^\.github\/workflows\/scripts\/[\w.-]+\.(?:js|sh)$/,
    /^CONTRIBUTING\.md$/,
];

/**
 * The jobs of the smoke plan. Each runs one real test through the step of its job: a unit test
 * project, a core e2e spec on each database and a Dashboard Playwright spec, given as files.
 */
const SMOKE = {
    unitProject: '@vendure/common',
    e2eProject: CORE,
    e2eFile: 'packages/core/e2e/entity-prefix.e2e-spec.ts',
    playwrightFile: 'packages/dashboard/e2e/tests/settings/tax-categories.spec.ts',
};

/**
 * Finds the specs that another file of a package imports. A relative module path counts when it
 * resolves to the spec. Any other module path that ends with the spec name, such as a path alias,
 * also counts. An absolute path is not a module path in this repository.
 *
 * @param {string[]} specs Spec files from the repository root.
 * @returns {string[]} The specs that another file imports.
 */
function findImportedSpecs(specs) {
    const sources = listTrackedFiles('packages')
        .filter(file => SOURCE_FILE.test(file))
        .map(file => ({ file, text: fs.readFileSync(path.join(root, file), 'utf8') }));
    return specs.filter(spec => {
        const stem = path.basename(spec).replace(/\.ts$/, '');
        const reference = new RegExp(
            `['"\`]([^'"\`\\s]*/${stem.replaceAll('.', '\\.')})(?:\\.[cm]?[jt]sx?)?['"\`]`,
            'g',
        );
        return sources.some(({ file, text }) =>
            [...text.matchAll(reference)].some(
                ([, specifier]) =>
                    file !== spec &&
                    !specifier.startsWith('/') &&
                    (!specifier.startsWith('.') ||
                        path.join(path.dirname(file), specifier) === spec.replace(/\.ts$/, '')),
            ),
        );
    });
}

/**
 * Selects tests by the changed files, where a file has a known link to its tests:
 * - When the pull request adds or changes only e2e and Playwright spec files, the jobs run those
 *   specs only, on every database, and no unit tests: the unit test configs do not include
 *   e2e specs. A spec that another file imports, or a spec of a package whose unit tests
 *   type-check its e2e folder, gets the full plan.
 * - When it changes only the Dashboard app and its Playwright tests, the e2e jobs leave out the
 *   Dashboard's Vitest e2e target.
 * Any other change, a deleted or renamed file, a fixture, a helper, a config or setup file, gets
 * the full plan of the affected projects.
 *
 * @param {Array<{ status: string, file: string }>} changes
 * @param {(specs: string[]) => string[]} importedSpecs
 * @returns {{ specs?: { e2e: Map<string, string[]>, playwright: string[] }, skipDashboardE2e?: boolean }}
 */
function selectTests(changes, importedSpecs = findImportedSpecs) {
    if (!changes.length || changes.some(({ status }) => status !== 'A' && status !== 'M')) {
        return {};
    }
    if (changes.every(({ file }) => E2E_SPEC.test(file) || PLAYWRIGHT_SPEC.test(file))) {
        const files = changes.map(({ file }) => file);
        if (
            files.some(file => E2E_TYPE_CHECKED.has(E2E_SPEC.exec(file)?.[1])) ||
            importedSpecs(files).length
        ) {
            return {};
        }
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
 * Checks the full plan of all projects that a push to major runs, with the real Nx project graph,
 * and the smoke tests.
 *
 * @param {(nxCommand: string, target: string) => string[]} list
 * @returns {string[]} The problems.
 */
function checkFullPlan(list) {
    const problems = [];
    const testProjects = list('run-many', 'test');
    const e2eProjects = list('run-many', 'e2e');
    const unitIds = planUnit(testProjects).map(part => part.id);
    if (unitIds.join() !== UNIT_PARTS.map(part => part.id).join()) {
        problems.push(`The full plan has the unit test parts ${unitIds.join(', ')}.`);
    }
    for (const [db, jobs] of Object.entries(planE2e(e2eProjects))) {
        if (jobs.length !== 1 + CORE_SHARDS[db]) {
            problems.push(`The full plan has ${jobs.length} e2e jobs for ${db}.`);
        }
    }
    if (!testProjects.includes(SMOKE.unitProject)) {
        problems.push(`${SMOKE.unitProject} has no test target.`);
    }
    if (!e2eProjects.includes(SMOKE.e2eProject) || !e2eProjects.includes(DASHBOARD)) {
        problems.push(`Nx lists no e2e target of ${SMOKE.e2eProject} or ${DASHBOARD}.`);
    }
    for (const [pattern, file] of [
        [E2E_SPEC, SMOKE.e2eFile],
        [PLAYWRIGHT_SPEC, SMOKE.playwrightFile],
    ]) {
        if (!pattern.test(file) || !fs.existsSync(path.join(root, file))) {
            problems.push(`The smoke test ${file} does not exist.`);
        }
    }
    return problems;
}

/** @returns {{ unit: object[], e2e: Record<string, object[]>, dashboardE2e: object[] }} */
function planSmoke() {
    const e2eJob = {
        id: 'smoke',
        project: SMOKE.e2eProject,
        files: E2E_SPEC.exec(SMOKE.e2eFile)[2],
    };
    return {
        unit: [{ id: 'smoke', exclude: `*,!${SMOKE.unitProject}`, workers: 1 }],
        e2e: Object.fromEntries(Object.keys(CORE_SHARDS).map(db => [db, [e2eJob]])),
        dashboardE2e: [{ id: 'smoke', files: PLAYWRIGHT_SPEC.exec(SMOKE.playwrightFile)[1] }],
    };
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
 *   importedSpecs?: (specs: string[]) => string[],
 * }} options `changes` turns on the smoke plan, and the selection by changed files for `affected`.
 * @returns {string[]} The lines for GITHUB_OUTPUT.
 */
function planTests(
    nxCommand,
    { list = listProjects, changes, projectName = readProjectName, importedSpecs } = {},
) {
    const smoke = Boolean(changes?.length) && changes.every(({ file }) => CI_ONLY.some(ci => ci.test(file)));
    const selection =
        changes && nxCommand === 'affected' && !smoke ? selectTests(changes, importedSpecs) : {};
    let unit;
    let e2e;
    let dashboardE2e;
    if (smoke) {
        const problems = checkFullPlan(list);
        if (problems.length) {
            throw new Error(`The full plan is not complete:\n${problems.join('\n')}`);
        }
        ({ unit, e2e, dashboardE2e } = planSmoke());
    } else if (selection.specs) {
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
        `smoke=${smoke}`,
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

module.exports = { planE2e, planTests, planUnit, selectTests, CORE_SHARDS, E2E_TYPE_CHECKED, SMOKE };

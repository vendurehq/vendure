// Plans the jobs of the Dashboard Playwright tests in build_and_test.yml, and checks that the plan
// runs every test.
//
// Playwright splits a run into shards by test count, in project order. The `layout-stability`
// tests take several times longer than the `chromium` tests, so one shard of both projects got all
// of them and ran much longer than the others. Each project is therefore sharded on its own.
//
// plan-tests.js prints the jobs. `node dashboard-e2e-plan.js check` fails when a Playwright project
// with tests is not in the plan, or a project in the plan has no tests. It runs
// `playwright test --list`, which needs the built packages.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

/** The number of shards of each Playwright project. Together they run every test of the project. */
const SHARDS = {
    chromium: 3,
    'layout-stability': 1,
};

/** The projects that run only as a dependency of the projects in `SHARDS`. */
const DEPENDENCY_PROJECTS = new Set(['setup', 'second-store']);

/** @returns {Array<{ id: string, project: string, shard: string }>} */
function planDashboardE2e() {
    return Object.entries(SHARDS).flatMap(([project, count]) =>
        Array.from({ length: count }, (_, i) => ({
            id: count === 1 ? project : `${project}-${i + 1}`,
            project,
            shard: `${i + 1}/${count}`,
        })),
    );
}

/**
 * @param {any} report The JSON report of `playwright test --list --reporter=json`.
 * @returns {string[]} The problems. The plan runs every test when there are none.
 */
function checkPlan(report) {
    const problems = (report.errors ?? []).map(
        error => `Playwright could not list the tests: ${error.message}`,
    );
    const counts = new Map();
    const visit = suite => {
        for (const spec of suite.specs ?? []) {
            for (const t of spec.tests) {
                counts.set(t.projectName, (counts.get(t.projectName) ?? 0) + 1);
            }
        }
        (suite.suites ?? []).forEach(visit);
    };
    (report.suites ?? []).forEach(visit);
    for (const project of counts.keys()) {
        if (!(project in SHARDS) && !DEPENDENCY_PROJECTS.has(project)) {
            problems.push(`The Playwright project "${project}" has tests, but no job runs it.`);
        }
    }
    for (const project of Object.keys(SHARDS)) {
        if (!counts.get(project)) {
            problems.push(`The Playwright project "${project}" has no tests.`);
        }
    }
    return problems;
}

if (require.main === module) {
    if (process.argv[2] !== 'check') {
        throw new Error(`Unknown mode "${process.argv[2]}". Use "check".`);
    }
    const dashboard = path.join(__dirname, '../../../packages/dashboard');
    let stdout;
    try {
        stdout = execFileSync(
            process.execPath,
            [
                require.resolve('@playwright/test/cli', { paths: [dashboard] }),
                'test',
                '--config',
                'e2e/playwright.config.ts',
                '--list',
                '--reporter=json',
            ],
            {
                cwd: dashboard,
                encoding: 'utf8',
                env: { ...process.env, CI: 'true' },
                maxBuffer: 64 * 1024 * 1024,
            },
        );
    } catch (error) {
        // A listing error exits with 1, and the report still names it.
        stdout = error.stdout;
    }
    const problems = checkPlan(JSON.parse(stdout));
    if (problems.length) {
        console.error(problems.join('\n'));
        process.exit(1);
    }
    console.log(`The jobs run every Dashboard e2e test: ${JSON.stringify(SHARDS)}`);
}

module.exports = { checkPlan, planDashboardE2e, SHARDS };

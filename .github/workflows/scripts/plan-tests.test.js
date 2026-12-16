const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { checkPlan, planDashboardE2e } = require('./dashboard-e2e-plan');
const { CORE_SHARDS, planE2e, planTests, planUnit, selectTests } = require('./plan-tests');

test('runs core in shards and the other packages in one job for each database', () => {
    const plan = planE2e(['@vendure/core', '@vendure/harden-plugin']);
    assert.deepEqual(Object.keys(plan), ['sqljs', 'mariadb', 'postgres', 'mysql']);
    for (const [db, jobs] of Object.entries(plan)) {
        const count = CORE_SHARDS[db];
        assert.deepEqual(jobs, [
            { id: 'plugins' },
            ...Array.from({ length: count }, (_, i) => ({ id: `core-${i + 1}`, shard: `${i + 1}/${count}` })),
        ]);
    }
});

test('starts no core shards when core is not affected', () => {
    const plan = planE2e(['@vendure/harden-plugin']);
    for (const jobs of Object.values(plan)) {
        assert.deepEqual(jobs, [{ id: 'plugins' }]);
    }
});

test('starts no plugins job when only core is affected', () => {
    const plan = planE2e(['@vendure/core']);
    assert.deepEqual(
        plan.mysql.map(job => job.id),
        Array.from({ length: CORE_SHARDS.mysql }, (_, i) => `core-${i + 1}`),
    );
});

test('starts no jobs when no project with an e2e target is affected', () => {
    for (const jobs of Object.values(planE2e([]))) {
        assert.deepEqual(jobs, []);
    }
});

test('starts only the unit test part of the affected dashboard', () => {
    assert.deepEqual(planUnit(['@vendure/dashboard']), [
        { id: 'dashboard', exclude: '*,!@vendure/dashboard', workers: 3 },
    ]);
});

test('starts only the other unit test part for an affected plugin', () => {
    assert.deepEqual(
        planUnit(['@vendure/harden-plugin']).map(part => part.id),
        ['other'],
    );
});

test('starts each unit test part of a change that affects core, the dashboard and a plugin', () => {
    assert.deepEqual(planUnit(['@vendure/email-plugin', '@vendure/dashboard', '@vendure/core']), [
        { id: 'core', exclude: '*,!@vendure/core', workers: 3 },
        { id: 'dashboard', exclude: '*,!@vendure/dashboard', workers: 3 },
        { id: 'other', exclude: '@vendure/core,@vendure/dashboard', workers: 1 },
    ]);
});

test('starts no unit test jobs when no project with a test target is affected', () => {
    assert.deepEqual(planUnit([]), []);
});

// A stand-in for `nx show projects --affected --withTarget <target>` after a change to core:
// Nx lists core and its consumers.
const coreChange = {
    test: ['@vendure/core', '@vendure/dashboard', '@vendure/common'],
    e2e: ['@vendure/core', '@vendure/harden-plugin', '@vendure/dashboard'],
};
const listCoreChange = (_, target) => coreChange[target];
const projectName = packageDir => `@vendure/${packageDir.replace('packages/', '')}`;

/** @param {string[]} lines */
function outputs(lines) {
    return Object.fromEntries(
        lines.map(line => line.split(/=(.*)/s).slice(0, 2)).map(([k, v]) => [k, JSON.parse(v)]),
    );
}

test('plans unit and e2e jobs from the projects that Nx lists for each target', () => {
    const calls = [];
    const plan = outputs(
        planTests('affected', {
            list: (nxCommand, target) => {
                calls.push([nxCommand, target]);
                return coreChange[target];
            },
        }),
    );
    assert.deepEqual(calls, [
        ['affected', 'test'],
        ['affected', 'e2e'],
    ]);
    assert.deepEqual(Object.keys(plan), [
        'unit',
        'dashboard-e2e',
        'e2e-sqljs',
        'e2e-mariadb',
        'e2e-postgres',
        'e2e-mysql',
    ]);
    assert.deepEqual(
        plan.unit.map(part => part.id),
        ['core', 'dashboard', 'other'],
    );
    assert.deepEqual(plan['dashboard-e2e'], planDashboardE2e());
    assert.equal(plan['e2e-sqljs'].length, 1 + CORE_SHARDS.sqljs);
});

test('plans no unit or e2e jobs when Nx lists no affected projects', () => {
    const plan = outputs(planTests('affected', { list: () => [] }));
    assert.deepEqual(plan.unit, []);
    for (const db of Object.keys(CORE_SHARDS)) {
        assert.deepEqual(plan[`e2e-${db}`], []);
    }
});

test('fails when Nx cannot list the projects', () => {
    assert.throws(
        () =>
            planTests('affected', {
                list: () => {
                    throw new Error('Nx failed');
                },
            }),
        /Nx failed/,
    );
});

test('the script fails and writes no output for an unknown Nx command', () => {
    const output = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-plan-tests-')), 'github-output');
    const result = spawnSync(process.execPath, [path.join(__dirname, 'plan-tests.js'), 'affected-typo'], {
        env: { ...process.env, GITHUB_OUTPUT: output, SELECT_TESTS: '' },
        encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unknown Nx command "affected-typo"/);
    assert.equal(fs.existsSync(output), false);
});

test('the script fails and writes no output when git cannot find the base commit', () => {
    const output = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-plan-tests-')), 'github-output');
    const result = spawnSync(process.execPath, [path.join(__dirname, 'plan-tests.js'), 'affected'], {
        env: {
            ...process.env,
            GITHUB_OUTPUT: output,
            SELECT_TESTS: 'true',
            BASE_SHA: '0000000000000000000000000000000000000001',
        },
        encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.equal(fs.existsSync(output), false);
});

// Representative pull requests: the plan with the changed files against the plan without them.
test('a changed core e2e spec runs only that spec, on every database, and no unit tests', () => {
    const changes = [{ status: 'M', file: 'packages/core/e2e/order.e2e-spec.ts' }];
    const plan = outputs(planTests('affected', { list: listCoreChange, changes, projectName }));
    assert.deepEqual(plan.unit, []);
    assert.deepEqual(plan['dashboard-e2e'], []);
    for (const db of Object.keys(CORE_SHARDS)) {
        assert.deepEqual(plan[`e2e-${db}`], [
            { id: 'selected-core', project: '@vendure/core', files: 'e2e/order.e2e-spec.ts' },
        ]);
    }
    const full = outputs(planTests('affected', { list: listCoreChange }));
    assert.equal(full['e2e-postgres'].length, 1 + CORE_SHARDS.postgres);
});

test('changed specs of two packages and the Dashboard run each package and Playwright spec once', () => {
    const changes = [
        { status: 'A', file: 'packages/core/e2e/new-feature.e2e-spec.ts' },
        { status: 'M', file: 'packages/core/e2e/order.e2e-spec.ts' },
        { status: 'M', file: 'packages/harden-plugin/e2e/harden-plugin.e2e-spec.ts' },
        { status: 'M', file: 'packages/dashboard/e2e/tests/sales/orders.spec.ts' },
        { status: 'A', file: 'packages/dashboard/e2e/layout-stability/insights.spec.ts' },
    ];
    const plan = outputs(planTests('affected', { list: listCoreChange, changes, projectName }));
    assert.deepEqual(plan.unit, []);
    assert.deepEqual(plan['e2e-mariadb'], [
        {
            id: 'selected-core',
            project: '@vendure/core',
            files: 'e2e/new-feature.e2e-spec.ts e2e/order.e2e-spec.ts',
        },
        {
            id: 'selected-harden-plugin',
            project: '@vendure/harden-plugin',
            files: 'e2e/harden-plugin.e2e-spec.ts',
        },
    ]);
    assert.deepEqual(plan['dashboard-e2e'], [
        { id: 'selected', files: 'e2e/tests/sales/orders.spec.ts e2e/layout-stability/insights.spec.ts' },
    ]);
});

test('a change to the Dashboard app runs every Dashboard test and leaves out its Vitest e2e target', () => {
    const changes = [
        { status: 'M', file: 'packages/dashboard/src/lib/components/data-table/data-table.tsx' },
        { status: 'M', file: 'packages/dashboard/e2e/tests/catalog/product-list.spec.ts' },
    ];
    const list = (_, target) => ({ test: ['@vendure/dashboard'], e2e: ['@vendure/dashboard'] })[target];
    const plan = outputs(planTests('affected', { list, changes, projectName }));
    assert.deepEqual(plan.unit, [{ id: 'dashboard', exclude: '*,!@vendure/dashboard', workers: 3 }]);
    assert.deepEqual(plan['dashboard-e2e'], planDashboardE2e());
    for (const db of Object.keys(CORE_SHARDS)) {
        assert.deepEqual(plan[`e2e-${db}`], []);
    }
    // A plugin affected by the same pull request keeps its e2e job.
    const withPlugin = outputs(
        planTests('affected', {
            list: () => ['@vendure/dashboard', '@vendure/harden-plugin'],
            changes,
            projectName,
        }),
    );
    assert.deepEqual(withPlugin['e2e-sqljs'], [{ id: 'plugins' }]);
});

test('changes without a known link to their tests get the full plan of the affected projects', () => {
    const full = outputs(planTests('affected', { list: listCoreChange }));
    const cases = {
        'a deleted spec': [{ status: 'D', file: 'packages/core/e2e/order.e2e-spec.ts' }],
        'a renamed spec, listed as deleted and added': [
            { status: 'D', file: 'packages/core/e2e/order.e2e-spec.ts' },
            { status: 'A', file: 'packages/core/e2e/orders.e2e-spec.ts' },
        ],
        'a shared e2e helper': [{ status: 'M', file: 'packages/core/e2e/utils/test-order-utils.ts' }],
        'e2e fixtures': [{ status: 'M', file: 'packages/core/e2e/fixtures/e2e-products-full.csv' }],
        'a GraphQL document of the e2e tests': [
            { status: 'M', file: 'packages/core/e2e/graphql/shared-definitions.ts' },
        ],
        'the shared e2e config': [{ status: 'M', file: 'tools/e2e/test-config.ts' }],
        'a spec with a product change': [
            { status: 'M', file: 'packages/core/e2e/order.e2e-spec.ts' },
            { status: 'M', file: 'packages/core/src/service/services/order.service.ts' },
        ],
        'a unit spec': [{ status: 'M', file: 'packages/core/src/common/utils.spec.ts' }],
        'a Playwright fixture': [{ status: 'M', file: 'packages/dashboard/e2e/fixtures/test-fixtures.ts' }],
        'a Playwright page object': [
            { status: 'M', file: 'packages/dashboard/e2e/page-objects/list-page.ts' },
        ],
        'the Playwright config': [{ status: 'M', file: 'packages/dashboard/e2e/playwright.config.ts' }],
        'the Dashboard Vitest e2e spec': [
            { status: 'M', file: 'packages/dashboard/plugin/service/metrics.service.e2e-spec.ts' },
        ],
        'a spec path with a space': [{ status: 'A', file: 'packages/core/e2e/a b.e2e-spec.ts' }],
        'no changed files': [],
    };
    for (const [name, changes] of Object.entries(cases)) {
        assert.deepEqual(
            outputs(planTests('affected', { list: listCoreChange, changes, projectName })),
            full,
            name,
        );
    }
});

test('a manual run or a workflow change gets the full plan, whatever the changed files', () => {
    const changes = [{ status: 'M', file: 'packages/core/e2e/order.e2e-spec.ts' }];
    const all = (_, target) => coreChange[target];
    assert.deepEqual(
        outputs(planTests('run-many', { list: all, changes, projectName })),
        outputs(planTests('run-many', { list: all })),
    );
});

test('selectTests links only spec files to their tests', () => {
    assert.deepEqual(selectTests([{ status: 'M', file: 'packages/dashboard/src/app/main.tsx' }]), {
        skipDashboardE2e: true,
    });
    assert.deepEqual(selectTests([{ status: 'M', file: 'packages/dashboard/plugin/dashboard.plugin.ts' }]), {
        skipDashboardE2e: false,
    });
    assert.deepEqual(selectTests([{ status: 'M', file: 'packages/dashboard/package.json' }]), {
        skipDashboardE2e: false,
    });
});

test('the shards of the Dashboard plan cover each Playwright project once', () => {
    const jobs = planDashboardE2e();
    assert.deepEqual(
        jobs.map(job => `${job.project} ${job.shard}`),
        ['chromium 1/3', 'chromium 2/3', 'chromium 3/3', 'layout-stability 1/1'],
    );
    assert.equal(new Set(jobs.map(job => job.id)).size, jobs.length);
});

test('the Dashboard plan check finds a project without a job and a planned project without tests', () => {
    const report = projects => ({
        suites: [
            {
                specs: [],
                suites: [{ specs: [{ tests: projects.map(projectName => ({ projectName })) }] }],
            },
        ],
    });
    assert.deepEqual(checkPlan(report(['setup', 'chromium', 'layout-stability'])), []);
    assert.deepEqual(checkPlan(report(['setup', 'chromium', 'layout-stability', 'firefox'])), [
        'The Playwright project "firefox" has tests, but no job runs it.',
    ]);
    assert.deepEqual(checkPlan(report(['setup', 'chromium'])), [
        'The Playwright project "layout-stability" has no tests.',
    ]);
    assert.match(
        checkPlan({ errors: [{ message: 'SyntaxError' }], suites: [] })[0],
        /could not list the tests/,
    );
});

// Leaving out the Dashboard e2e target for a change to the Dashboard app is safe only while that
// target tests `plugin` code that imports nothing from the Dashboard app (`src`) or its Playwright
// tests (`e2e`).
test('the Dashboard e2e target tests only plugin code that stays in the plugin folder', () => {
    const dashboard = path.join(__dirname, '../../../packages/dashboard');
    const pluginDir = path.join(dashboard, 'plugin');
    const e2eScript = JSON.parse(fs.readFileSync(path.join(dashboard, 'package.json'), 'utf8')).scripts.e2e;
    const specs = e2eScript.split(/\s+/).filter(word => word.endsWith('.e2e-spec.ts'));
    assert.ok(specs.length > 0, e2eScript);
    for (const spec of specs) {
        assert.ok(spec.startsWith('plugin/'), spec);
    }
    const files = fs.readdirSync(pluginDir, { recursive: true }).filter(file => /\.tsx?$/.test(file));
    assert.ok(files.length > 0);
    for (const file of files) {
        const source = fs.readFileSync(path.join(pluginDir, file), 'utf8');
        for (const [, specifier] of source.matchAll(/(?:from|import\(|require\()\s*['"]([^'"]+)['"]/g)) {
            // `@/vdb` is the alias of the Dashboard app, and the package name resolves to its build.
            assert.ok(
                !/^(@\/vdb|@vendure\/dashboard)(\/|$)/.test(specifier),
                `plugin/${file} imports ${specifier}`,
            );
            if (specifier.startsWith('.')) {
                const target = path.resolve(pluginDir, path.dirname(file), specifier);
                assert.ok(target.startsWith(pluginDir + path.sep), `plugin/${file} imports ${specifier}`);
            }
        }
    }
});

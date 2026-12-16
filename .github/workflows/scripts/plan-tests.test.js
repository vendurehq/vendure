const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { checkPlan, planDashboardE2e } = require('./dashboard-e2e-plan');
const { commitId, listChanges, parseNameStatus, resolveCommit } = require('./changed-files');
const {
    CORE_AREAS,
    CORE_SHARDS,
    DASHBOARD_AREAS,
    describeFocused,
    planE2e,
    planFocused,
    planTests,
    planUnit,
    SMOKE,
} = require('./plan-tests');

const root = path.join(__dirname, '../../..');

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
    assert.deepEqual(planUnit(['@vendure/email-plugin']), [
        { id: 'other', exclude: '@vendure/core,@vendure/dashboard', workers: 1 },
    ]);
});

test('starts each unit test part of a change that affects core, the dashboard and a plugin', () => {
    assert.deepEqual(
        planUnit(['@vendure/core', '@vendure/dashboard', '@vendure/email-plugin']).map(part => part.id),
        ['core', 'dashboard', 'other'],
    );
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

/** @param {string[]} lines */
function outputs(lines) {
    return Object.fromEntries(
        lines
            .map(line => line.split(/=(.*)/s).slice(0, 2))
            .map(([k, v]) => [k, /^[[{]/.test(v) ? JSON.parse(v) : v]),
    );
}

test('the full plan has unit and e2e jobs from the projects that Nx lists for each target', () => {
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
        'plan',
        'unit',
        'dashboard-e2e',
        'e2e-sqljs',
        'e2e-mariadb',
        'e2e-postgres',
        'e2e-mysql',
    ]);
    assert.equal(plan.plan, 'full');
    assert.deepEqual(
        plan.unit.map(part => part.id),
        ['core', 'dashboard', 'other'],
    );
    assert.deepEqual(plan['dashboard-e2e'], planDashboardE2e());
    assert.equal(plan['e2e-sqljs'].length, 1 + CORE_SHARDS.sqljs);
});

test('the full plan has no unit or e2e jobs when Nx lists no affected projects', () => {
    const plan = outputs(planTests('affected', { list: () => [] }));
    assert.deepEqual(plan.unit, []);
    for (const db of Object.keys(CORE_SHARDS)) {
        assert.deepEqual(plan[`e2e-${db}`], []);
    }
});

test('fails when Nx cannot list the projects', () => {
    const list = () => {
        throw new Error('Nx failed');
    };
    assert.throws(() => planTests('affected', { list }), /Nx failed/);
    assert.throws(() => planTests('affected', { list, changes: [] }), /Nx failed/);
});

/**
 * Runs plan-tests.js in this repository.
 *
 * @returns {{ status: number | null, stderr: string, wroteOutput: boolean }}
 */
function runScript(args, env) {
    const output = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-plan-tests-')), 'github-output');
    const result = spawnSync(process.execPath, [path.join(__dirname, 'plan-tests.js'), ...args], {
        env: { ...process.env, GITHUB_OUTPUT: output, FOCUSED: '', ...env },
        encoding: 'utf8',
    });
    return { status: result.status, stderr: result.stderr, wroteOutput: fs.existsSync(output) };
}

test('the script fails and writes no output for an unknown Nx command', () => {
    const result = runScript(['affected-typo'], {});
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unknown Nx command "affected-typo"/);
    assert.equal(result.wroteOutput, false);
});

test('the explain command prints the focused plan of the commits since a base and runs no tests', () => {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'plan-tests.js'), 'explain', 'HEAD'], {
        encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^## Focused tests of this pull request\n\nBuild:\n- none\n/);
});

// The focused plan reports on the head of the pull request. It fails without a head, with a head
// that is not a commit ID, or when the checkout is not the merge commit of that head.
test('the focused script fails and writes no output when it cannot prove the tested head', () => {
    const cases = {
        'no head': { HEAD_SHA: '' },
        'a head that is not a commit ID': { HEAD_SHA: '--output=/tmp/x' },
        // This checkout is not a merge commit, so it has no second parent.
        'a checkout without the head': { HEAD_SHA: 'a'.repeat(40), BASE_SHA: 'b'.repeat(40) },
    };
    for (const [name, env] of Object.entries(cases)) {
        const result = runScript(['affected'], { FOCUSED: 'true', ...env });
        assert.notEqual(result.status, 0, name);
        assert.equal(result.wroteOutput, false, name);
    }
});

// The focused plan of representative pull requests to major. `nx` stands in for Nx: it lists the
// projects with each target, and the projects that the given files affect.
const nxProjects = {
    test: ['@vendure/core', '@vendure/dashboard', '@vendure/common', '@vendure/cli', '@vendure/email-plugin'],
    e2e: ['@vendure/core', '@vendure/dashboard', '@vendure/harden-plugin', '@vendure/cli'],
};
const nxCalls = [];
const nx = {
    affected: (files, target) => {
        nxCalls.push([files, target]);
        const projects = new Set();
        for (const file of files) {
            const dir = /^packages\/([^/]+)\//.exec(file)?.[1];
            if (dir === 'core' || dir === 'common') {
                projects.add('@vendure/core').add('@vendure/dashboard').add('@vendure/cli');
            } else if (dir) {
                projects.add(`@vendure/${dir}`);
            }
        }
        return [...projects].filter(project => target === 'build' || nxProjects[target].includes(project));
    },
    e2eProjects: nxProjects.e2e,
    testProjects: nxProjects.test,
    projectName: packageDir => `@vendure/${packageDir.replace('packages/', '')}`,
};
const changed = (...files) => files.map(file => (typeof file === 'string' ? { status: 'M', file } : file));
const none = { build: [], unit: [], e2e: [], playwright: [], deferred: [], unmapped: [] };
const dashboardDeferred = ['@vendure/dashboard:e2e', '@vendure/dashboard Playwright'];

test('a change to workflows, workflow scripts or documents gets no jobs and is not given to Nx', () => {
    nxCalls.length = 0;
    assert.deepEqual(
        planFocused(
            changed(
                '.github/workflows/build_and_test.yml',
                '.github/workflows/scripts/plan-tests.js',
                '.github/actions/setup/action.yml',
                'CONTRIBUTING.md',
                'docs/docs/guides/getting-started.mdx',
            ),
            nx,
        ),
        none,
    );
    assert.deepEqual(nxCalls, []);
});

test('a change to the Dashboard app builds and tests the Dashboard and runs the Dashboard smoke spec', () => {
    assert.deepEqual(planFocused(changed('packages/dashboard/src/app/main.tsx'), nx), {
        ...none,
        build: ['@vendure/dashboard'],
        unit: ['@vendure/dashboard'],
        playwright: [SMOKE.playwright],
        deferred: dashboardDeferred,
    });
});

test('a changed Playwright spec runs that spec and the Dashboard unit tests only', () => {
    assert.deepEqual(
        planFocused(
            changed('packages/dashboard/e2e/tests/sales/orders.spec.ts', {
                status: 'A',
                file: 'packages/dashboard/e2e/layout-stability/insights.spec.ts',
            }),
            nx,
        ),
        {
            ...none,
            unit: ['@vendure/dashboard'],
            playwright: ['e2e/tests/sales/orders.spec.ts', 'e2e/layout-stability/insights.spec.ts'],
            deferred: dashboardDeferred,
        },
    );
});

test('a change to a Playwright helper or the Dashboard plugin runs the smoke spec or the plugin e2e target', () => {
    assert.deepEqual(planFocused(changed('packages/dashboard/e2e/page-objects/list-page.ts'), nx), {
        ...none,
        unit: ['@vendure/dashboard'],
        playwright: [SMOKE.playwright],
        deferred: dashboardDeferred,
    });
    assert.deepEqual(planFocused(changed('packages/dashboard/plugin/dashboard.plugin.ts'), nx), {
        ...none,
        build: ['@vendure/dashboard'],
        unit: ['@vendure/dashboard'],
        e2e: [{ project: '@vendure/dashboard', files: '' }],
        deferred: ['@vendure/dashboard Playwright'],
    });
});

test('a changed core e2e spec runs that spec on sqljs and the core unit tests only', () => {
    nxCalls.length = 0;
    assert.deepEqual(planFocused(changed('packages/core/e2e/order.e2e-spec.ts'), nx), {
        ...none,
        unit: ['@vendure/core'],
        e2e: [{ project: '@vendure/core', files: 'e2e/order.e2e-spec.ts' }],
        deferred: ['@vendure/core:e2e'],
    });
    assert.deepEqual(nxCalls, []);
});

test('a change to a core file outside the areas, its base packages or the e2e setup runs the core smoke spec', () => {
    for (const file of [
        'packages/core/src/config/default-config.ts',
        'packages/core/src/service/services/product-variant.service.ts',
        'packages/core/src/api/resolvers/shop/shop-order.resolver.ts',
        'packages/core/e2e/utils/test-order-utils.ts',
        'packages/common/src/shared-types.ts',
        'packages/testing/src/test-server.ts',
        'tools/e2e/test-config.ts',
    ]) {
        assert.deepEqual(
            planFocused(changed(file), nx).e2e,
            [{ project: '@vendure/core', files: SMOKE.core }],
            file,
        );
    }
    const plan = planFocused(changed('packages/core/src/config/default-config.ts'), nx);
    assert.deepEqual(plan.build, ['@vendure/core', '@vendure/dashboard', '@vendure/cli']);
    assert.deepEqual(plan.unit, ['@vendure/cli', '@vendure/core', '@vendure/dashboard']);
    assert.deepEqual(plan.playwright, []);
    // The projects that depend on core get their unit tests, and their e2e suites are deferred.
    assert.deepEqual(plan.deferred, [
        '@vendure/cli:e2e',
        '@vendure/core:e2e',
        '@vendure/dashboard:e2e',
        '@vendure/dashboard Playwright',
    ]);
});

// git lists a renamed file as deleted and added (changed-files.js), so the plan sees both paths.
test('a renamed spec runs the new path and names the old path, and a moved source file selects both packages', () => {
    assert.deepEqual(
        planFocused(
            [
                { status: 'D', file: 'packages/core/e2e/order.e2e-spec.ts' },
                { status: 'A', file: 'packages/core/e2e/orders.e2e-spec.ts' },
            ],
            nx,
        ),
        {
            ...none,
            unit: ['@vendure/core'],
            e2e: [{ project: '@vendure/core', files: 'e2e/orders.e2e-spec.ts' }],
            deferred: ['@vendure/core:e2e'],
            unmapped: ['packages/core/e2e/order.e2e-spec.ts'],
        },
    );
    const moved = planFocused(
        [
            { status: 'D', file: 'packages/harden-plugin/src/helper.ts' },
            { status: 'A', file: 'packages/email-plugin/src/helper.ts' },
        ],
        nx,
    );
    assert.deepEqual(moved.build, ['@vendure/harden-plugin', '@vendure/email-plugin']);
    assert.deepEqual(moved.e2e, [{ project: '@vendure/harden-plugin', files: '' }]);
    assert.deepEqual(moved.unmapped, ['packages/email-plugin/src/helper.ts']);
});

test('the summary names the selected and the deferred suites', () => {
    const summary = describeFocused(
        planFocused(changed('packages/core/src/index.ts', 'packages/email-plugin/src/plugin.ts'), nx),
    );
    assert.match(summary, new RegExp(`- @vendure/core: ${SMOKE.core.replaceAll('.', '\\.')}`));
    assert.match(summary, /Deferred[^]*- @vendure\/core:e2e\n- @vendure\/dashboard:e2e/);
    assert.match(summary, /select no e2e spec:\n- packages\/email-plugin\/src\/plugin\.ts/);
});

test('a change to a plugin with an e2e target runs that target, and a plugin without one defers e2e', () => {
    assert.deepEqual(planFocused(changed('packages/harden-plugin/src/harden.plugin.ts'), nx), {
        ...none,
        build: ['@vendure/harden-plugin'],
        e2e: [{ project: '@vendure/harden-plugin', files: '' }],
    });
    assert.deepEqual(planFocused(changed('packages/email-plugin/src/plugin.ts'), nx), {
        ...none,
        build: ['@vendure/email-plugin'],
        unit: ['@vendure/email-plugin'],
        unmapped: ['packages/email-plugin/src/plugin.ts'],
    });
});

test('a unit spec runs only the unit tests of its package', () => {
    assert.deepEqual(planFocused(changed('packages/core/src/common/utils.spec.ts'), nx), {
        ...none,
        unit: ['@vendure/core'],
    });
    assert.deepEqual(planFocused(changed('packages/dashboard/src/lib/hooks/use-x.spec.tsx'), nx), {
        ...none,
        unit: ['@vendure/dashboard'],
    });
});

test('a deleted spec runs nothing and is deferred', () => {
    const deleted = file => [{ status: 'D', file }];
    assert.deepEqual(planFocused(deleted('packages/core/e2e/order.e2e-spec.ts'), nx), {
        ...none,
        unit: ['@vendure/core'],
        deferred: ['@vendure/core:e2e'],
        unmapped: ['packages/core/e2e/order.e2e-spec.ts'],
    });
    assert.deepEqual(planFocused(deleted('packages/dashboard/e2e/tests/sales/orders.spec.ts'), nx), {
        ...none,
        unit: ['@vendure/dashboard'],
        deferred: dashboardDeferred,
        unmapped: ['packages/dashboard/e2e/tests/sales/orders.spec.ts'],
    });
});

test('the lockfile or the root package file runs both smoke specs', () => {
    for (const file of ['bun.lock', 'package.json']) {
        const plan = planFocused(changed(file), nx);
        assert.deepEqual(plan.e2e, [{ project: '@vendure/core', files: SMOKE.core }], file);
        assert.deepEqual(plan.playwright, [SMOKE.playwright], file);
    }
});

test('a mixed change joins the specs of each project in one entry', () => {
    const plan = planFocused(
        changed(
            '.github/workflows/build_and_test.yml',
            'packages/core/src/service/services/order.service.ts',
            { status: 'A', file: 'packages/core/e2e/order-split.e2e-spec.ts' },
            'packages/harden-plugin/src/harden.plugin.ts',
            'packages/harden-plugin/e2e/harden-plugin.e2e-spec.ts',
            'packages/dashboard/src/app/main.tsx',
            'packages/dashboard/e2e/tests/sales/orders.spec.ts',
        ),
        nx,
    );
    assert.deepEqual(plan.e2e, [
        { project: '@vendure/core', files: 'e2e/order.e2e-spec.ts e2e/order-split.e2e-spec.ts' },
        { project: '@vendure/harden-plugin', files: '' },
    ]);
    assert.deepEqual(plan.playwright, ['e2e/tests/sales/orders.spec.ts']);
});

test('a change to a core area runs the e2e spec of that area', () => {
    const cases = {
        'packages/core/src/service/services/order.service.ts': 'e2e/order.e2e-spec.ts',
        'packages/core/src/entity/product/product-translation.entity.ts': 'e2e/product.e2e-spec.ts',
        'packages/core/src/entity/tax-rate/tax-rate.entity.ts': 'e2e/tax-rate.e2e-spec.ts',
        'packages/core/src/api/resolvers/admin/customer-group.resolver.ts': 'e2e/customer-group.e2e-spec.ts',
    };
    for (const [file, spec] of Object.entries(cases)) {
        assert.deepEqual(
            planFocused(changed(file), nx).e2e,
            [{ project: '@vendure/core', files: spec }],
            file,
        );
    }
    assert.deepEqual(
        planFocused(
            changed(
                'packages/core/src/service/services/order.service.ts',
                'packages/core/src/entity/order/order.entity.ts',
            ),
            nx,
        ).e2e,
        [{ project: '@vendure/core', files: 'e2e/order.e2e-spec.ts' }],
    );
});

test('a change to a Dashboard route folder runs the Playwright specs of that area', () => {
    const cases = {
        'packages/dashboard/src/app/routes/_authenticated/_orders/orders_.$id.tsx': [
            'e2e/tests/sales/orders.spec.ts',
        ],
        'packages/dashboard/src/app/routes/_authenticated/_products/products.tsx': [
            'e2e/tests/catalog/products.spec.ts',
            'e2e/tests/catalog/product-list.spec.ts',
        ],
        'packages/dashboard/src/app/routes/_authenticated/_system/components/x.tsx': [
            'e2e/tests/system/job-queue.spec.ts',
            'e2e/tests/system/scheduled-tasks.spec.ts',
        ],
        'packages/dashboard/src/app/routes/_authenticated/index.tsx': [SMOKE.playwright],
        'packages/dashboard/src/lib/components/data-table/data-table.tsx': [SMOKE.playwright],
    };
    for (const [file, specs] of Object.entries(cases)) {
        assert.deepEqual(planFocused(changed(file), nx).playwright, specs, file);
    }
});

test('the smoke spec runs only when the change selects no other spec of the project', () => {
    const core = planFocused(
        changed('packages/common/src/shared-types.ts', 'packages/core/src/service/services/zone.service.ts'),
        nx,
    );
    assert.deepEqual(core.e2e, [{ project: '@vendure/core', files: 'e2e/zone.e2e-spec.ts' }]);
    const spec = planFocused(changed('packages/core/src/index.ts', 'packages/core/e2e/zone.e2e-spec.ts'), nx);
    assert.deepEqual(spec.e2e, [{ project: '@vendure/core', files: 'e2e/zone.e2e-spec.ts' }]);
    const dashboard = planFocused(
        changed('package.json', 'packages/dashboard/src/app/routes/_authenticated/_zones/zones.tsx'),
        nx,
    );
    assert.deepEqual(dashboard.e2e, [{ project: '@vendure/core', files: SMOKE.core }]);
    assert.deepEqual(dashboard.playwright, ['e2e/tests/settings/zones.spec.ts']);
    assert.deepEqual(dashboard.deferred.at(-1), '@vendure/dashboard Playwright');
});

test('every area maps to existing paths and specs', () => {
    const core = path.join(root, 'packages/core');
    for (const area of CORE_AREAS) {
        assert.ok(fs.existsSync(path.join(core, `e2e/${area}.e2e-spec.ts`)), area);
        assert.ok(fs.existsSync(path.join(core, `src/service/services/${area}.service.ts`)), area);
    }
    const dashboard = path.join(root, 'packages/dashboard');
    for (const [area, specs] of Object.entries(DASHBOARD_AREAS)) {
        assert.ok(fs.existsSync(path.join(dashboard, `src/app/routes/_authenticated/_${area}`)), area);
        for (const spec of specs) {
            assert.ok(fs.existsSync(path.join(dashboard, `e2e/tests/${spec}.spec.ts`)), spec);
        }
    }
});

test('a spec path that a test runner cannot take as a filter fails the plan', () => {
    for (const file of [
        'packages/core/e2e/a b.e2e-spec.ts',
        'packages/core/e2e/a[1].e2e-spec.ts',
        'packages/dashboard/e2e/tests/sales/$orders.spec.ts',
    ]) {
        assert.throws(() => planFocused(changed({ status: 'A', file }), nx), /cannot give/, file);
    }
});

test('the focused plan prints single jobs and no matrices', () => {
    const list = (nxCommand, target, files) => (files ? nx.affected(files, target) : nxProjects[target]);
    const plan = outputs(
        planTests('affected', {
            list,
            changes: changed('packages/core/e2e/order.e2e-spec.ts', 'packages/dashboard/src/app/main.tsx'),
            projectName: nx.projectName,
        }),
    );
    assert.deepEqual(plan, {
        plan: 'focused',
        unit: [],
        'dashboard-e2e': [],
        'e2e-sqljs': [],
        'e2e-mariadb': [],
        'e2e-postgres': [],
        'e2e-mysql': [],
        'focused-build': '@vendure/dashboard',
        'focused-unit': '@vendure/core,@vendure/dashboard',
        'focused-e2e': [{ project: '@vendure/core', files: 'e2e/order.e2e-spec.ts' }],
        'focused-playwright': SMOKE.playwright,
    });
});

// The smoke specs pass only when they run: Vitest and Playwright fail when the filter finds no
// test, unless a config allows that.
test('the smoke specs exist, have tests and fail when they find none', () => {
    const files = [path.join('packages/core', SMOKE.core), path.join('packages/dashboard', SMOKE.playwright)];
    for (const file of files) {
        const source = fs.readFileSync(path.join(root, file), 'utf8');
        assert.doesNotMatch(source, /\.(?:skip|only|fixme|todo)\(/, file);
        assert.match(source, /\b(?:it|test)\(/, file);
    }
    for (const config of [
        'tools/e2e/vitest.config.mts',
        'packages/core/package.json',
        'packages/dashboard/package.json',
        'packages/dashboard/e2e/playwright.config.ts',
    ]) {
        assert.doesNotMatch(
            fs.readFileSync(path.join(root, config), 'utf8'),
            /passWithNoTests|pass-with-no-tests/,
            config,
        );
    }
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

// The focused plan runs the Dashboard e2e target only for a change to `plugin`. That is correct only
// while that target tests `plugin` code that imports nothing from the Dashboard app (`src`) or its
// Playwright tests (`e2e`).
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

/**
 * @param {string} workflow
 * @param {string} job
 * @param {string} step
 * @returns {string} The `run` script of the step.
 */
function stepScript(workflow, job, step) {
    const lines = fs.readFileSync(path.join(__dirname, '..', workflow), 'utf8').split('\n');
    const jobLine = lines.indexOf(`    ${job}:`);
    assert.ok(jobLine >= 0, `${workflow} has no job ${job}`);
    const stepLine = lines.findIndex((line, i) => i > jobLine && line.trim() === `- name: ${step}`);
    assert.ok(stepLine >= 0, `${job} has no step ${step}`);
    const runLine = lines.findIndex((line, i) => i > stepLine && /^\s+run: /.test(line));
    const indent = lines[runLine].search(/\S/);
    const first = lines[runLine].trim().replace(/^run: /, '');
    if (first !== '|') {
        return first;
    }
    const body = [];
    for (const line of lines.slice(runLine + 1)) {
        if (line.trim() && line.search(/\S/) <= indent) {
            break;
        }
        body.push(line);
    }
    const dedent = Math.min(...body.filter(line => line.trim()).map(line => line.search(/\S/)));
    return body.map(line => line.slice(dedent)).join('\n');
}

/**
 * Runs a step as GitHub Actions does (`bash -e -o pipefail`), with a `bun` that records its
 * arguments and fails for the arguments that contain `failBun`.
 *
 * @returns {{ status: number | null, stdout: string, calls: string[][] }}
 */
function runStep(script, env, failBun = '\0') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-plan-step-'));
    const calls = path.join(dir, 'calls');
    fs.writeFileSync(calls, '');
    fs.writeFileSync(
        path.join(dir, 'bun'),
        [
            '#!/usr/bin/env bash',
            `node -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- "$@" >> "${calls}"`,
            `[[ "$*" != *${JSON.stringify(failBun)}* ]]`,
            '',
        ].join('\n'),
        { mode: 0o755 },
    );
    const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script], {
        cwd: root,
        env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, ...env },
        encoding: 'utf8',
    });
    return {
        status: result.status,
        stdout: result.stdout,
        calls: fs
            .readFileSync(calls, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map(line => JSON.parse(line)),
    };
}

// The full plan runs each matrix entry through these steps.
test('the full e2e steps of each database run the shard or the plugins of a plan entry', () => {
    const full = outputs(planTests('run-many', { list: (_, target) => coreChange[target] }));
    for (const db of Object.keys(CORE_SHARDS)) {
        const script = stepScript('build_and_test.yml', `e2e-${db}`, 'e2e tests');
        const run = part => runStep(script, { NX_COMMAND: 'run-many', SHARD: part.shard ?? '' }).calls;
        const [plugins, core1] = full[`e2e-${db}`];
        assert.deepEqual(run(plugins), [
            [
                'run',
                'nx',
                'run-many',
                '-t',
                'e2e',
                '--exclude=@vendure/core',
                '--parallel=4',
                '--output-style=stream',
            ],
        ]);
        assert.deepEqual(run(core1), [
            [
                'run',
                'nx',
                'run',
                '@vendure/core:e2e',
                `--shard=1/${CORE_SHARDS[db]}`,
                '--output-style=stream',
            ],
        ]);
    }
    const dashboard = stepScript('build_and_test.yml', 'dashboard-e2e', 'Dashboard e2e tests');
    const [first] = full['dashboard-e2e'];
    assert.deepEqual(runStep(dashboard, { PROJECT: first.project, SHARD: first.shard }).calls, [
        ['run', 'e2e:pw', '--', '--project=chromium', '--shard=1/3'],
    ]);
});

test('the focused steps run the planned projects and specs', () => {
    const unit = stepScript('build_and_test.yml', 'focused-unit-tests', 'Unit tests');
    assert.deepEqual(runStep(unit, { PROJECTS: '@vendure/core,@vendure/dashboard' }).calls, [
        [
            'run',
            'nx',
            'run-many',
            '-t',
            'test',
            '--projects=@vendure/core,@vendure/dashboard',
            '--parallel=2',
            '--output-style=stream',
        ],
    ]);
    const playwright = stepScript('build_and_test.yml', 'focused-dashboard-e2e', 'Dashboard e2e tests');
    assert.deepEqual(
        runStep(playwright, { FILES: `${SMOKE.playwright} e2e/tests/sales/orders.spec.ts` }).calls,
        [['run', 'e2e:pw', '--', SMOKE.playwright, 'e2e/tests/sales/orders.spec.ts']],
    );
    const build = stepScript('build_and_test.yml', 'build', 'Build');
    assert.deepEqual(runStep(build, { FOCUSED_BUILD: '@vendure/dashboard', NX_COMMAND: 'affected' }).calls, [
        ['run', 'nx', 'run-many', '-t', 'build', '--projects=@vendure/dashboard'],
    ]);
    assert.deepEqual(runStep(build, { FOCUSED_BUILD: '', NX_COMMAND: 'affected' }).calls, [
        ['run', 'nx', 'affected', '-t', 'build'],
        ['run', 'nx', 'run', '@vendure/testing:build'],
    ]);
});

test('the focused e2e step runs every entry and fails closed', () => {
    const script = stepScript('build_and_test.yml', 'focused-e2e', 'e2e tests');
    const plan = JSON.stringify([
        { project: '@vendure/core', files: `${SMOKE.core} e2e/order.e2e-spec.ts` },
        { project: '@vendure/harden-plugin', files: '' },
    ]);
    const passed = runStep(script, { PLAN: plan });
    assert.equal(passed.status, 0);
    assert.deepEqual(passed.calls, [
        [
            'run',
            'nx',
            'run',
            '@vendure/core:e2e',
            '--output-style=stream',
            '--',
            SMOKE.core,
            'e2e/order.e2e-spec.ts',
        ],
        ['run', 'nx', 'run', '@vendure/harden-plugin:e2e', '--output-style=stream'],
    ]);
    // A failed entry fails the step, after the other entries ran.
    const failed = runStep(script, { PLAN: plan }, '@vendure/core:e2e');
    assert.notEqual(failed.status, 0);
    assert.equal(failed.calls.length, 2);
    // A plan that cannot be read runs nothing and fails.
    for (const bad of ['', '[]', 'not json', '{"project":"@vendure/core"}']) {
        const result = runStep(script, { PLAN: bad });
        assert.notEqual(result.status, 0, bad);
        assert.deepEqual(result.calls, [], bad);
    }
});

test('all-passed passes only when every job that the plan needs passed', () => {
    const script = stepScript('build_and_test.yml', 'all-passed', 'Check the results');
    const focusedPass = {
        FAILED: 'false',
        FOCUSED: 'true',
        DETECT_CHANGES: 'success',
        PACKAGES: 'true',
        DASHBOARD: 'true',
        PLAN: 'focused',
        FOCUSED_BUILD: '@vendure/dashboard',
        FOCUSED_UNIT: '@vendure/dashboard',
        FOCUSED_E2E: JSON.stringify([{ project: '@vendure/core', files: SMOKE.core }]),
        FOCUSED_PLAYWRIGHT: SMOKE.playwright,
        CODEGEN: 'success',
        PACKAGE_SCHEMA: 'success',
        BUILD: 'success',
        UNIT_TESTS: 'success',
        E2E: 'success',
        DASHBOARD_E2E: 'success',
        DASHBOARD_LINT: 'success',
        DASHBOARD_I18N: 'success',
    };
    const check = env => runStep(script, env).status;
    assert.equal(check(focusedPass), 0);
    const failing = {
        'a failed or cancelled job': { FAILED: 'true' },
        'detect changes did not pass': { DETECT_CHANGES: 'skipped' },
        'no plan': { PLAN: '' },
        'no package result': { PACKAGES: '' },
        'no Dashboard result': { DASHBOARD: '' },
        'a skipped build': { BUILD: 'skipped' },
        'skipped unit tests': { UNIT_TESTS: 'skipped' },
        'a skipped e2e job': { E2E: 'skipped' },
        'a missing e2e plan': { FOCUSED_E2E: '', E2E: 'skipped' },
        'a skipped Dashboard e2e job': { DASHBOARD_E2E: 'skipped' },
        'a skipped codegen job': { CODEGEN: 'skipped' },
        'a skipped package schema job': { PACKAGE_SCHEMA: 'skipped' },
        'a skipped Dashboard lint job': { DASHBOARD_LINT: 'skipped' },
    };
    for (const [name, change] of Object.entries(failing)) {
        assert.notEqual(check({ ...focusedPass, ...change }), 0, name);
    }
    // The jobs that the plan does not need may skip. A change without package files has no plan.
    const nothingPlanned = {
        ...focusedPass,
        FOCUSED_BUILD: '',
        FOCUSED_UNIT: '',
        FOCUSED_E2E: '[]',
        FOCUSED_PLAYWRIGHT: '',
        BUILD: 'skipped',
        UNIT_TESTS: 'skipped',
        E2E: 'skipped',
        DASHBOARD_E2E: 'skipped',
    };
    assert.equal(check(nothingPlanned), 0);
    assert.equal(
        check({ ...nothingPlanned, PACKAGES: 'false', DASHBOARD: 'false', PLAN: '', CODEGEN: 'skipped' }),
        0,
    );
    // The full plan keeps its rule: no job failed or was cancelled.
    const full = { FAILED: 'false', FOCUSED: 'false', DETECT_CHANGES: 'success', PACKAGES: 'true' };
    assert.equal(check(full), 0);
    assert.notEqual(check({ ...full, FAILED: 'true' }), 0);
});

// The commit IDs that git gets from the workflow and from git itself.
test('commitId accepts only full commit IDs', () => {
    for (const valid of ['a'.repeat(40), '0123456789abcdef'.repeat(4)]) {
        assert.equal(commitId(valid, 'id'), valid);
    }
    for (const invalid of [
        '',
        'HEAD',
        'abc123',
        '--output=/tmp/x',
        `-${'a'.repeat(39)}`,
        `${'a'.repeat(40)}\n`,
        'A'.repeat(40),
        undefined,
    ]) {
        assert.throws(() => commitId(invalid, 'id'), /must be a full commit ID/, String(invalid));
    }
});

test('resolveCommit gives a ref to git on standard input, so git never reads it as an option', () => {
    assert.match(resolveCommit('HEAD'), /^[0-9a-f]{40}$/);
    assert.equal(
        resolveCommit('HEAD~1'),
        execFileSync('git', ['rev-parse', 'HEAD~1'], { encoding: 'utf8' }).trim(),
    );
    for (const invalid of ['', 'a b', 'HEAD\n--all', undefined]) {
        assert.throws(() => resolveCommit(invalid), /is not a ref name/, String(invalid));
    }
    const output = path.join(os.tmpdir(), `resolve-commit-${process.pid}`);
    for (const option of ['-h', '--all', `--output=${output}`, 'HEAD..HEAD~1', 'no-such-ref']) {
        assert.throws(() => resolveCommit(option), /names no commit/, option);
    }
    assert.equal(fs.existsSync(output), false);
});

test('the changed files come from NUL separated output, also for paths with tabs or newlines', () => {
    assert.deepEqual(parseNameStatus(''), []);
    assert.deepEqual(parseNameStatus('M\0a b.ts\0D\0tab\there.ts\0A\0new\nline.ts\0'), [
        { status: 'M', file: 'a b.ts' },
        { status: 'D', file: 'tab\there.ts' },
        { status: 'A', file: 'new\nline.ts' },
    ]);
    for (const invalid of ['M\0a.ts', 'M\0a.ts\0D\0', 'R100\0a.ts\0b.ts\0', 'M\0\0', 'M\ta.ts\n']) {
        assert.throws(() => parseNameStatus(invalid), /git diff gave/, JSON.stringify(invalid));
    }
    const base = execFileSync('git', ['rev-parse', 'HEAD~1'], { encoding: 'utf8' }).trim();
    const expected = execFileSync('git', ['diff', '--name-only', '--no-renames', base, 'HEAD'], {
        encoding: 'utf8',
    })
        .split('\n')
        .filter(Boolean);
    assert.deepEqual(
        listChanges(base).map(change => change.file),
        expected,
    );
});

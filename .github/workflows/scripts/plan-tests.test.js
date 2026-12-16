const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { checkPlan, planDashboardE2e } = require('./dashboard-e2e-plan');
const { commitId } = require('./changed-files');
const {
    CORE_SHARDS,
    E2E_TYPE_CHECKED,
    planE2e,
    planTests,
    planUnit,
    selectTests,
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
// Stands in for the scan of the files that import a spec: no file imports one.
const importedSpecs = () => [];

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
        'smoke',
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
    const plan = outputs(
        planTests('affected', { list: listCoreChange, changes, projectName, importedSpecs }),
    );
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
    const plan = outputs(
        planTests('affected', { list: listCoreChange, changes, projectName, importedSpecs }),
    );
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
    const plan = outputs(planTests('affected', { list, changes, projectName, importedSpecs }));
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
        // Vitest and Playwright read the path as a filter, so the plan accepts only safe characters.
        'a spec path with [': [{ status: 'A', file: 'packages/core/e2e/a[1].e2e-spec.ts' }],
        'a spec path with (': [{ status: 'A', file: 'packages/core/e2e/a(1).e2e-spec.ts' }],
        'a spec path with +': [{ status: 'A', file: 'packages/core/e2e/a+b.e2e-spec.ts' }],
        'a Playwright spec path with $': [
            { status: 'A', file: 'packages/dashboard/e2e/tests/sales/$orders.spec.ts' },
        ],
        'a spec that another file imports': [
            { status: 'M', file: 'packages/core/e2e/payment-method.e2e-spec.ts' },
        ],
        // The unit tests of the CLI type-check its e2e folder.
        'a spec of a package whose unit tests type-check it': [
            { status: 'M', file: 'packages/cli/e2e/add-command.e2e-spec.ts' },
        ],
        'no changed files': [],
    };
    for (const [name, changes] of Object.entries(cases)) {
        assert.deepEqual(
            outputs(
                planTests('affected', {
                    list: listCoreChange,
                    changes,
                    projectName,
                    importedSpecs: specs => specs.filter(spec => spec.includes('payment-method')),
                }),
            ),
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

// NGL-1: config-arg-secret.e2e-spec.ts imports payment-method.e2e-spec.ts, so a change to the
// imported spec changes two specs.
test('the scan finds a spec that another file imports, and no import of an other spec', () => {
    const changes = file => [{ status: 'M', file }];
    assert.deepEqual(selectTests(changes('packages/core/e2e/payment-method.e2e-spec.ts')), {});
    assert.deepEqual(
        selectTests(changes('packages/core/e2e/order.e2e-spec.ts')).specs.e2e,
        new Map([['packages/core', ['e2e/order.e2e-spec.ts']]]),
    );
});

// NGL-2: the plan sends a spec of these packages to the full plan. Each package's unit `test`
// target type-checks the tsc configs of its scripts, and with `--typecheck` its
// tsconfig.spec-d.json (the Nx plugin adds `--typecheck` when that file exists).
test('the packages whose unit tests type-check the e2e folder are the ones the plan knows', () => {
    const tsc = path.join(root, 'node_modules/typescript/bin/tsc');
    const typeChecked = new Set();
    for (const name of fs.readdirSync(path.join(root, 'packages'))) {
        const packageDir = path.join(root, 'packages', name);
        const manifestPath = path.join(packageDir, 'package.json');
        if (!fs.existsSync(manifestPath)) {
            continue;
        }
        const scripts = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).scripts ?? {};
        const specD = fs.existsSync(path.join(packageDir, 'tsconfig.spec-d.json'));
        const commands = [scripts.test ?? (specD ? '--typecheck' : '')];
        for (const command of commands) {
            for (const [, script] of command.matchAll(/\b(?:npm|bun) run ([\w:-]+)/g)) {
                commands.push(scripts[script]);
            }
        }
        const configs = commands.flatMap(command =>
            [...command.matchAll(/\btsc\b.*?-p\s+(\S+\.json)/g)].map(m => m[1]),
        );
        if (specD && commands.some(command => command.includes('--typecheck'))) {
            configs.push('tsconfig.spec-d.json');
        }
        for (const config of configs) {
            const configPath = path.join(packageDir, config);
            const shown = JSON.parse(
                execFileSync(process.execPath, [tsc, '--showConfig', '-p', configPath], { encoding: 'utf8' }),
            );
            const e2eDir = path.join(packageDir, 'e2e') + path.sep;
            const reaches = glob => {
                const resolved = path.resolve(path.dirname(configPath), glob);
                return resolved.startsWith(e2eDir) || path.relative(packageDir, resolved).startsWith('*');
            };
            if ([...(shown.files ?? []), ...(shown.include ?? [])].some(reaches)) {
                typeChecked.add(`packages/${name}`);
            }
        }
    }
    assert.deepEqual(typeChecked, E2E_TYPE_CHECKED);
});

// The diff of a pull request that changes only Build & Test, its scripts and docs (as #6435 does).
const ciChange = [
    { status: 'M', file: '.github/workflows/build_and_test.yml' },
    { status: 'M', file: '.github/workflows/publish_and_install.yml' },
    { status: 'A', file: '.github/workflows/scripts/changed-files.js' },
    { status: 'D', file: '.github/workflows/scripts/plan-e2e.js' },
    { status: 'A', file: '.github/workflows/scripts/plan-tests.js' },
    { status: 'A', file: '.github/workflows/scripts/plan-tests.test.js' },
    { status: 'M', file: '.github/workflows/scripts/detect-changes.sh' },
    { status: 'M', file: 'CONTRIBUTING.md' },
];
// A stand-in for `nx show projects --withTarget <target>` of all projects.
const allProjects = {
    test: ['@vendure/core', '@vendure/dashboard', '@vendure/common'],
    e2e: ['@vendure/core', '@vendure/dashboard', '@vendure/harden-plugin'],
};
const listAll = (nxCommand, target) => {
    assert.equal(nxCommand, 'run-many');
    return allProjects[target];
};

test('a change to CI files only runs one smoke job of each kind', () => {
    const plan = outputs(planTests('run-many', { list: listAll, changes: ciChange }));
    assert.equal(plan.smoke, true);
    assert.deepEqual(plan.unit, [{ id: 'smoke', exclude: '*,!@vendure/common', workers: 1 }]);
    for (const db of Object.keys(CORE_SHARDS)) {
        assert.deepEqual(plan[`e2e-${db}`], [
            { id: 'smoke', project: '@vendure/core', files: 'e2e/entity-prefix.e2e-spec.ts' },
        ]);
    }
    assert.deepEqual(plan['dashboard-e2e'], [
        { id: 'smoke', files: 'e2e/tests/settings/tax-categories.spec.ts' },
    ]);
});

test('the smoke plan fails when the full plan is not complete', () => {
    const missing = {
        'core has no e2e target': { ...allProjects, e2e: ['@vendure/dashboard', '@vendure/harden-plugin'] },
        'the dashboard has no test target': { ...allProjects, test: ['@vendure/core', '@vendure/common'] },
        'the smoke unit project has no test target': {
            ...allProjects,
            test: ['@vendure/core', '@vendure/dashboard', '@vendure/email-plugin'],
        },
    };
    for (const [name, projects] of Object.entries(missing)) {
        assert.throws(
            () => planTests('run-many', { list: (_, target) => projects[target], changes: ciChange }),
            /The full plan is not complete/,
            name,
        );
    }
    assert.throws(
        () =>
            planTests('run-many', {
                list: () => {
                    throw new Error('Nx failed');
                },
                changes: ciChange,
            }),
        /Nx failed/,
    );
});

test('a CI change with another file, a shared CI file, a push or a manual run gets the full plan', () => {
    const full = outputs(planTests('run-many', { list: listAll }));
    assert.equal(full.smoke, false);
    const cases = {
        'a product file': [...ciChange, { status: 'M', file: 'packages/core/src/index.ts' }],
        'an e2e spec': [...ciChange, { status: 'M', file: 'packages/core/e2e/order.e2e-spec.ts' }],
        'another document': [...ciChange, { status: 'M', file: 'README.md' }],
        'the codegen workflow that Build & Test calls': [
            { status: 'M', file: '.github/workflows/codegen.yml' },
        ],
        'the setup action of every job': [{ status: 'M', file: '.github/actions/setup/action.yml' }],
        'the action lock': [{ status: 'M', file: '.github/workflows/actions.lock' }],
        'a CLA script in a sub-folder': [{ status: 'M', file: '.github/workflows/scripts/cla/cla.mjs' }],
        'the Verdaccio config': [{ status: 'M', file: '.github/workflows/verdaccio/config.yaml' }],
        'a push or a manual run': undefined,
    };
    for (const [name, changes] of Object.entries(cases)) {
        assert.deepEqual(
            outputs(planTests('run-many', { list: listAll, changes, importedSpecs })),
            full,
            name,
        );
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
 * arguments.
 *
 * @returns {string[][]} The arguments of each `bun` call.
 */
function runStep(script, env, cwd = root) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-plan-step-'));
    const calls = path.join(dir, 'calls');
    fs.writeFileSync(
        path.join(dir, 'bun'),
        `#!/usr/bin/env bash\nnode -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- "$@" >> "${calls}"\n`,
        { mode: 0o755 },
    );
    execFileSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script], {
        cwd,
        env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, ...env },
    });
    return fs
        .readFileSync(calls, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
}

// The jobs run the plan through these steps. Each kind of plan entry gives the right command.
test('the e2e steps of each database run the files, the shard or the plugins of a plan entry', () => {
    const smoke = outputs(planTests('run-many', { list: listAll, changes: ciChange }));
    const full = outputs(planTests('run-many', { list: listAll }));
    for (const db of Object.keys(CORE_SHARDS)) {
        const script = stepScript('build_and_test.yml', `e2e-${db}`, 'e2e tests');
        const run = part =>
            runStep(script, {
                NX_COMMAND: 'run-many',
                PROJECT: part.project ?? '',
                SHARD: part.shard ?? '',
                FILES: part.files ?? '',
            });
        assert.deepEqual(run(smoke[`e2e-${db}`][0]), [
            [
                'run',
                'nx',
                'run',
                '@vendure/core:e2e',
                '--output-style=stream',
                '--',
                'e2e/entity-prefix.e2e-spec.ts',
            ],
        ]);
        assert.deepEqual(
            run({ files: 'e2e/a.e2e-spec.ts e2e/b.e2e-spec.ts', project: '@vendure/core' })[0].slice(-3),
            ['--', 'e2e/a.e2e-spec.ts', 'e2e/b.e2e-spec.ts'],
        );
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
});

test('the Dashboard e2e step runs the files or the shard, and the unit step runs the part', () => {
    const smoke = outputs(planTests('run-many', { list: listAll, changes: ciChange }));
    const full = outputs(planTests('run-many', { list: listAll }));
    const dashboard = stepScript('build_and_test.yml', 'dashboard-e2e', 'Dashboard e2e tests');
    const runDashboard = part =>
        runStep(dashboard, { PROJECT: part.project ?? '', SHARD: part.shard ?? '', FILES: part.files ?? '' });
    assert.deepEqual(runDashboard(smoke['dashboard-e2e'][0]), [
        ['run', 'e2e:pw', '--', 'e2e/tests/settings/tax-categories.spec.ts'],
    ]);
    assert.deepEqual(runDashboard(full['dashboard-e2e'][0]), [
        ['run', 'e2e:pw', '--', '--project=chromium', '--shard=1/3'],
    ]);
    const unit = stepScript('build_and_test.yml', 'unit-tests', 'Unit tests');
    assert.deepEqual(
        runStep(unit, { NX_COMMAND: 'run-many', EXCLUDE: smoke.unit[0].exclude, VITEST_MAX_WORKERS: '1' }),
        [['run', 'nx', 'run-many', '-t', 'test', '--exclude=*,!@vendure/common', '--output-style=stream']],
    );
});

// The smoke plan checks a change to a CI file by running it. That holds for each script of
// Build & Test: the detect changes job runs the tests, detect-changes.sh and plan-tests.js, and
// the smoke Dashboard job runs the plan check. codegen.yml and the actions are not CI_ONLY files.
test('the smoke plan runs every script that Build & Test uses', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '../build_and_test.yml'), 'utf8');
    const scripts = new Set(
        [...workflow.matchAll(/\.github\/workflows\/scripts\/([\w./*-]+)/g)].map(m => m[1]),
    );
    assert.deepEqual(
        scripts,
        new Set(['*.test.js', 'detect-changes.sh', 'plan-tests.js', 'dashboard-e2e-plan.js']),
    );
    assert.deepEqual(
        [...workflow.matchAll(/uses: \.\/\.github\/workflows\/([\w.-]+)/g)].map(m => m[1]),
        ['codegen.yml'],
    );
    const codegen = fs.readFileSync(path.join(__dirname, '../codegen.yml'), 'utf8');
    assert.doesNotMatch(codegen, /\.github\/workflows\/(?:scripts|[\w-]+\.yml)/);
    // The Dashboard job that runs the plan check is the first one of the matrix.
    assert.match(
        workflow,
        /- name: Check that the shards run every Dashboard e2e test\n\s+if: strategy\.job-index == 0\n/,
    );
});

// A smoke job passes only when its test runs: Vitest and Playwright fail when the filter finds no
// test, unless a config allows that.
test('the smoke tests exist, have tests and fail when they find none', () => {
    for (const file of [SMOKE.e2eFile, SMOKE.playwrightFile]) {
        const source = fs.readFileSync(path.join(root, file), 'utf8');
        assert.doesNotMatch(source, /\.(?:skip|only|fixme|todo)\(/, file);
    }
    assert.match(fs.readFileSync(path.join(root, SMOKE.e2eFile), 'utf8'), /\bit\(/);
    assert.match(
        fs.readFileSync(path.join(root, 'packages/dashboard/e2e/utils/crud-test-factory.ts'), 'utf8'),
        /\btest\(/,
    );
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

test('the script fails and writes no output for a base that is not a commit ID', () => {
    const output = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-plan-tests-')), 'github-output');
    const result = spawnSync(process.execPath, [path.join(__dirname, 'plan-tests.js'), 'affected'], {
        env: { ...process.env, GITHUB_OUTPUT: output, SELECT_TESTS: 'true', BASE_SHA: '--output=/tmp/x' },
        encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /must be a full commit ID/);
    assert.equal(fs.existsSync(output), false);
});

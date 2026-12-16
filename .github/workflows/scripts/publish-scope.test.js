const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { packedFiles, publishScope } = require('./publish-scope');

const root = path.join(__dirname, '../../..');

// Stands in for `npm pack --dry-run`: the mcp-plugin publishes a source folder.
const packed = packageDir =>
    new Set(
        packageDir === 'packages/mcp-plugin'
            ? ['e2e/published-fixture.ts', 'lib/index.js']
            : ['lib/index.js'],
    );

test('skips the jobs when every changed file is an e2e test file that no package publishes', () => {
    assert.equal(
        publishScope(
            [
                { status: 'M', file: 'packages/core/e2e/order.e2e-spec.ts' },
                { status: 'A', file: 'packages/dashboard/e2e/tests/sales/orders.spec.ts' },
            ],
            packed,
        ).publish,
        false,
    );
});

test('runs the jobs when a package publishes the changed e2e file', () => {
    assert.equal(
        publishScope([{ status: 'M', file: 'packages/mcp-plugin/e2e/published-fixture.ts' }], packed).publish,
        true,
    );
});

test('runs the jobs for a change that mixes an e2e test with a product file', () => {
    assert.equal(
        publishScope(
            [
                { status: 'M', file: 'packages/core/e2e/order.e2e-spec.ts' },
                { status: 'M', file: 'packages/core/src/service/services/order.service.ts' },
            ],
            packed,
        ).publish,
        true,
    );
});

test('runs the jobs for a unit test file, a deleted e2e file, a shared file and an empty diff', () => {
    for (const change of [
        { status: 'M', file: 'packages/common/src/shared-utils.spec.ts' },
        { status: 'D', file: 'packages/core/e2e/order.e2e-spec.ts' },
        { status: 'M', file: 'bun.lock' },
        { status: 'M', file: 'packages/core/package.json' },
        { status: 'M', file: 'packages/create/src/create-vendure-app.ts' },
    ]) {
        assert.equal(publishScope([change], packed).publish, true, change.file);
    }
    assert.equal(publishScope([], packed).publish, true);
});

test('runs the jobs when npm cannot list the published files', () => {
    assert.throws(
        () =>
            publishScope([{ status: 'M', file: 'packages/core/e2e/order.e2e-spec.ts' }], () => {
                throw new Error('npm pack failed');
            }),
        /npm pack failed/,
    );
});

test('npm pack lists the files that a package publishes, and no e2e file', () => {
    // The mcp-plugin publishes two source folders.
    const files = packedFiles('packages/mcp-plugin');
    assert.ok([...files].some(file => file.startsWith('src/dashboard/')));
    assert.ok(![...files].some(file => file.startsWith('e2e/')));
    assert.deepEqual(packedFiles('packages/dev-server'), new Set());
});

// The gate trusts that no package build compiles the e2e folder. Each TypeScript build of a
// published package lists its root files with `tsc --showConfig`.
test('no TypeScript build of a published package compiles its e2e folder', () => {
    const tsc = path.join(root, 'node_modules/typescript/bin/tsc');
    const packagesDir = path.join(root, 'packages');
    let checked = 0;
    for (const name of fs.readdirSync(packagesDir)) {
        const packageDir = path.join(packagesDir, name);
        const manifestPath = path.join(packageDir, 'package.json');
        if (!fs.existsSync(manifestPath) || JSON.parse(fs.readFileSync(manifestPath, 'utf8')).private) {
            continue;
        }
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        // The configs that the build scripts and the scripts they run pass to tsc. A package
        // without a build script gets its build target from the Nx plugin, which uses
        // tsconfig.build.json.
        const sources = Object.entries(manifest.scripts ?? {})
            .filter(([script]) => script.startsWith('build'))
            .map(([, command]) => command);
        for (const command of [...sources]) {
            for (const [, script] of command.matchAll(/\bnode (\S+\.js)/g)) {
                sources.push(fs.readFileSync(path.join(packageDir, script), 'utf8'));
            }
        }
        const configs = new Set(
            sources.flatMap(source =>
                [...source.matchAll(/(?:-p|--project)['",\s]+([\w./-]+\.json)/g)].map(match => match[1]),
            ),
        );
        if (!manifest.scripts?.build && fs.existsSync(path.join(packageDir, 'tsconfig.build.json'))) {
            configs.add('tsconfig.build.json');
        }
        for (const config of configs) {
            const configDir = path.dirname(path.join(packageDir, config));
            const shown = JSON.parse(
                execFileSync(process.execPath, [tsc, '--showConfig', '-p', path.join(packageDir, config)], {
                    encoding: 'utf8',
                }),
            );
            const e2eDir = path.join(packageDir, 'e2e') + path.sep;
            for (const file of shown.files ?? []) {
                assert.ok(
                    !path.resolve(configDir, file).startsWith(e2eDir),
                    `${name}/${config} compiles ${file}`,
                );
            }
            for (const glob of shown.include ?? []) {
                const resolved = path.resolve(configDir, glob);
                assert.ok(
                    !resolved.startsWith(e2eDir) && !path.relative(packageDir, resolved).startsWith('*'),
                    `${name}/${config} includes ${glob}`,
                );
            }
            checked++;
        }
    }
    assert.ok(checked >= 14, `checked ${checked} build configs`);
});

test('the script fails and writes no output when git cannot find the base commit', () => {
    const output = path.join(
        fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-publish-scope-')),
        'github-output',
    );
    const result = spawnSync(
        process.execPath,
        [path.join(__dirname, 'publish-scope.js'), '0000000000000000000000000000000000000001'],
        { env: { ...process.env, GITHUB_OUTPUT: output }, encoding: 'utf8' },
    );
    assert.notEqual(result.status, 0);
    assert.equal(fs.existsSync(output), false);
});

test('the script fails and writes no output for a base that is not a commit ID', () => {
    const output = path.join(
        fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-publish-scope-')),
        'github-output',
    );
    for (const base of [[], ['--output=/tmp/x'], ['HEAD~1']]) {
        const result = spawnSync(process.execPath, [path.join(__dirname, 'publish-scope.js'), ...base], {
            env: { ...process.env, GITHUB_OUTPUT: output },
            encoding: 'utf8',
        });
        assert.notEqual(result.status, 0, base.join());
        assert.match(result.stderr, /must be a full commit ID/);
    }
    assert.equal(fs.existsSync(output), false);
});

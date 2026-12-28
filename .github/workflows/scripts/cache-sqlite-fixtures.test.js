const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
    fixtureFiles,
    V3_FIXTURE_RELEASES,
    v3FixtureVariantsOf,
} = require('../../../tools/e2e/v3-fixtures/v3-fixtures');

const root = path.join(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const minors = Object.keys(V3_FIXTURE_RELEASES);

/** The key and the path patterns of each `actions/cache` step of the action. */
const caches = read('.github/actions/cache-sqlite-fixtures/action.yml')
    .split(/^ {8}- /m)
    .filter(step => step.includes('uses: actions/cache@'))
    .map(step => ({
        key: /^ +key: (.+)$/m.exec(step)[1],
        paths: step.match(/^ +tools\/e2e\/.+$/gm).map(line => line.trim()),
    }));

/** The files that a cache saves. The patterns use only `*` and `?`. */
function filesOf({ paths }, files) {
    const patterns = paths.map(
        pattern =>
            new RegExp(`^${pattern.replace(/[.]/g, '\\.').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`),
    );
    return files.filter(file => patterns.some(pattern => pattern.test(path.relative(root, file))));
}

function pairOf(minor, variant) {
    const { dump, manifest } = fixtureFiles(minor, 'sqlite', variant);
    return [dump, manifest];
}

test('each v3 release has a cache of its own, with only its dump and its manifest', () => {
    const files = minors.flatMap(minor => {
        const { dump, lock } = fixtureFiles(minor, 'sqlite');
        const variants = v3FixtureVariantsOf('sqlite').flatMap(variant => pairOf(minor, variant));
        return [...pairOf(minor), ...variants, lock, `${dump}.123.tmp`];
    });
    assert.deepEqual(
        caches.map(cache => filesOf(cache, files)),
        minors.map(minor => pairOf(minor)),
        'cache-sqlite-fixtures/action.yml needs one step for each release in versions.json',
    );
    assert.equal(new Set(caches.map(cache => cache.key)).size, minors.length);
});

// A cache never changes once a job saved it. With one cache for all releases, a job that needed
// only 3.8 saved it first, and every later job built 3.7 and 3.9 again.
test('a job that builds some of the releases does not stop later jobs from saving the others', () => {
    const saved = new Map();
    const runJob = needed => {
        const hits = caches.filter(cache => saved.has(cache.key));
        const files = new Set(hits.flatMap(cache => saved.get(cache.key)));
        const built = needed.filter(minor => !pairOf(minor).every(file => files.has(file)));
        built.flatMap(minor => pairOf(minor)).forEach(file => files.add(file));
        for (const cache of caches.filter(c => !hits.includes(c))) {
            const matched = filesOf(cache, [...files]);
            if (matched.length) {
                saved.set(cache.key, matched);
            }
        }
        return built;
    };
    assert.deepEqual(runJob(['3.8']), ['3.8']);
    assert.deepEqual(
        runJob(minors),
        minors.filter(minor => minor !== '3.8'),
    );
    assert.deepEqual(runJob(minors), []);
});

test('the keys hash the files that decide what a fixture holds', () => {
    for (const { key } of caches) {
        assert.match(
            key,
            /\$\{\{ hashFiles\('tools\/e2e\/v3-fixtures\/v3-fixtures\.js', 'tools\/e2e\/v3-fixtures\/versions\.json', 'tools\/e2e\/v3-fixtures\/seed\/\*\*'\) \}\}$/,
        );
    }
});

test('both SQLite e2e jobs of Build & Test use the action', () => {
    const jobs = read('.github/workflows/build_and_test.yml').split(/^ {4}(?=[\w-]+:$)/m);
    const users = jobs
        .filter(job => job.includes('uses: $/.github/actions/cache-sqlite-fixtures\n'))
        .map(job => job.split(':')[0]);
    assert.deepEqual(users, ['focused-e2e', 'e2e-sqljs']);
});

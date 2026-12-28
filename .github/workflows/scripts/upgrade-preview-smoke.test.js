const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { checkEnvelope, parseEnvelope } = require('./upgrade-preview-smoke.js');

const script = path.join(__dirname, 'upgrade-preview-smoke.js');
// The output of `vendure migrate upgrade preview --json` on the project that `@vendure/create@3` writes
const envelopeFile = path.join(__dirname, '..', 'fixtures', 'upgrade-preview', 'envelope.json');
const readEnvelope = () => JSON.parse(fs.readFileSync(envelopeFile, 'utf-8'));

test('accepts the output of the preview', () => {
    assert.deepEqual(checkEnvelope(readEnvelope()), []);
});

test('reads the envelope from the last JSON line of the output', () => {
    const envelope = readEnvelope();
    assert.deepEqual(parseEnvelope(`npm notice\n${JSON.stringify(envelope)}\n`), envelope);
    assert.equal(parseEnvelope('no JSON here\n'), undefined);
});

test('rejects an envelope that is not ok', () => {
    const envelope = { ...readEnvelope(), status: 'failed' };
    assert.match(checkEnvelope(envelope).join('\n'), /status is "failed"/);
});

test('rejects an output with a missing section, key or wrong type', () => {
    const missingSection = readEnvelope();
    delete missingSection.output.previews.orderPricing;
    assert.match(checkEnvelope(missingSection).join('\n'), /previews\.orderPricing is not an object/);

    const wrongType = readEnvelope();
    wrongType.output.previews.channels.after.stores = '1';
    assert.match(checkEnvelope(wrongType).join('\n'), /previews\.channels\.after\.stores is not a number/);

    const fewerSections = readEnvelope();
    fewerSections.output.sections = ['channels'];
    assert.match(checkEnvelope(fewerSections).join('\n'), /output\.sections/);

    assert.deepEqual(checkEnvelope(undefined), ['The command did not print a JSON object']);
});

test('rejects a blocker finding', () => {
    const envelope = readEnvelope();
    envelope.output.findings.push({ code: 'synchronize-on', severity: 'blocker', message: 'x' });
    assert.match(checkEnvelope(envelope).join('\n'), /found blockers/);
});

/** A project with a v3 core, a database and a fake CLI that prints the envelope and runs `onRun`. */
function makeProject(onRun) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-upgrade-smoke-'));
    const project = path.join(dir, 'shop');
    fs.mkdirSync(path.join(project, 'node_modules', '@vendure', 'core'), { recursive: true });
    fs.writeFileSync(
        path.join(project, 'node_modules', '@vendure', 'core', 'package.json'),
        JSON.stringify({ name: '@vendure/core', version: '3.9.0' }),
    );
    fs.writeFileSync(path.join(project, 'vendure.sqlite'), 'database');
    const cli = path.join(dir, 'fake-cli.js');
    fs.writeFileSync(
        cli,
        `const fs = require('fs');
        ${onRun}
        console.log(${JSON.stringify(JSON.stringify(readEnvelope()))});`,
    );
    return { dir, project, cli };
}

function runSmoke({ project, cli }) {
    return spawnSync(
        process.execPath,
        [script, '--project', project, '--cli', `${process.execPath} ${cli} --`],
        { encoding: 'utf-8' },
    );
}

test('passes when the command prints the envelope and writes nothing', () => {
    const fake = makeProject('');
    const result = runSmoke(fake);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /database hash is unchanged/);
});

test('fails when the command changes the database', () => {
    const fake = makeProject(`fs.appendFileSync(process.cwd() + '/vendure.sqlite', 'x');`);
    const result = runSmoke(fake);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /changed the database/);
});

test('fails when the command writes a file to the project', () => {
    const fake = makeProject(`fs.writeFileSync(process.cwd() + '/vendure-v4-upgrade.json', '{}');`);
    const result = runSmoke(fake);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /changed the files of the project: vendure-v4-upgrade\.json/);
});

test('fails when the project is not a v3 project', () => {
    const fake = makeProject('');
    fs.writeFileSync(
        path.join(fake.project, 'node_modules', '@vendure', 'core', 'package.json'),
        JSON.stringify({ name: '@vendure/core', version: '4.0.0' }),
    );
    const result = runSmoke(fake);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /needs a v3 project/);
});

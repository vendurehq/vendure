const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * Smoke test of `vendure migrate upgrade preview`, as part of the "publish & install" workflow.
 * It runs the preview of a CLI against the project of a Vendure 3 shop that uses SQLite, as
 * `npx @vendure/cli@<version> migrate upgrade preview` does, and checks that:
 *
 *   - the command exits with 0, and prints one JSON envelope with the status `ok`,
 *   - the output has the shape that the command documents (`upgrade-preview.schema.ts` in the CLI),
 *   - the preview did not write: the SQLite file has the same hash, and the project has the same
 *     files as before.
 *
 *   node upgrade-preview-smoke.js --project <dir> [--database <file>] [--cli "<command>"]
 *
 * `--project` is the folder of the v3 project, which has its own `node_modules`. `--database` is
 * its SQLite file (default: `<project>/vendure.sqlite`). `--cli` is the command that starts the
 * CLI under test, split on spaces, so a path in it must not contain a space (default: `npx --yes --ignore-scripts @vendure/cli@ci`). To try a CLI that you
 * built, pack `packages/common` and `packages/cli` with `npm pack`, and pass:
 *
 *   --cli "npx --yes --ignore-scripts --package=<cli.tgz> --package=<common.tgz> -- vendure"
 */

/** The sections of the preview, in the order that the CLI runs them, by the names of `--only`. */
const SECTIONS = [
    'channels',
    'role-assignments',
    'slug-conflicts',
    'timestamptz',
    'order-pricing',
    'stock-settings',
    'plugin-steps',
];

const SEVERITIES = ['info', 'warning', 'decision', 'blocker'];

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Checks the JSON envelope that the preview printed, against the shape of its output. It checks
 * the keys that a script or an agent reads, and the types of their values, not the numbers: what a
 * shop holds is the business of the project, and the e2e tests of the CLI check the numbers.
 *
 * @param {unknown} envelope
 * @returns {string[]} what is wrong, empty when the envelope is right
 */
function checkEnvelope(envelope) {
    const problems = [];
    const expect = (condition, message) => {
        if (!condition) {
            problems.push(message);
        }
    };
    const expectNumbers = (value, keys, where) => {
        expect(isObject(value), `${where} is not an object`);
        if (isObject(value)) {
            for (const key of keys) {
                expect(typeof value[key] === 'number', `${where}.${key} is not a number`);
            }
        }
    };

    if (!isObject(envelope)) {
        return ['The command did not print a JSON object'];
    }
    expect(envelope.schemaVersion === 1, `schemaVersion is ${JSON.stringify(envelope.schemaVersion)}, not 1`);
    expect(envelope.status === 'ok', `status is ${JSON.stringify(envelope.status)}, not "ok"`);
    expect(Array.isArray(envelope.notices), 'notices is not an array');
    if (envelope.status !== 'ok') {
        problems.push(
            `The envelope has the error or needs ${JSON.stringify(envelope.error ?? envelope.needs)}`,
        );
        return problems;
    }
    const output = envelope.output;
    if (!isObject(output)) {
        problems.push('output is not an object');
        return problems;
    }

    expect(
        isObject(output.database) && typeof output.database.type === 'string',
        'output.database has no type',
    );
    expect(
        JSON.stringify(output.sections) === JSON.stringify(SECTIONS),
        `output.sections is ${JSON.stringify(output.sections)}, not every section: ${JSON.stringify(SECTIONS)}`,
    );

    const previews = output.previews;
    expect(isObject(previews), 'output.previews is not an object');
    if (isObject(previews)) {
        const { channels, roleAssignments, slugConflicts, timestamptz, orderPricing, stockSettings } =
            previews;
        expect(isObject(channels), 'previews.channels is not an object');
        if (isObject(channels)) {
            expectNumbers(channels.before, ['channels', 'orders', 'customers'], 'previews.channels.before');
            expectNumbers(channels.after, ['stores', 'markets', 'salesChannels'], 'previews.channels.after');
            expect(Array.isArray(channels.channels), 'previews.channels.channels is not an array');
            expect(
                Array.isArray(channels.sellerChannels),
                'previews.channels.sellerChannels is not an array',
            );
            expect(Array.isArray(channels.pools), 'previews.channels.pools is not an array');
            expect(
                isObject(channels.report) &&
                    Array.isArray(channels.report.patterns) &&
                    isObject(channels.report.review) &&
                    Array.isArray(channels.report.review.slugConflicts),
                'previews.channels.report has no patterns and review',
            );
        }
        expect(isObject(roleAssignments), 'previews.roleAssignments is not an object');
        if (isObject(roleAssignments)) {
            expectNumbers(
                roleAssignments.migration,
                ['userCount', 'assignmentCount'],
                'previews.roleAssignments.migration',
            );
            expectNumbers(
                roleAssignments.administrators,
                ['userCount', 'superAdminCount', 'assignmentCount'],
                'previews.roleAssignments.administrators',
            );
            expect(
                typeof roleAssignments.customersLosingAccess === 'number',
                'previews.roleAssignments.customersLosingAccess is not a number',
            );
        }
        expect(Array.isArray(slugConflicts), 'previews.slugConflicts is not an array');
        expect(
            isObject(timestamptz) &&
                typeof timestamptz.sessionTimezone === 'string' &&
                Array.isArray(timestamptz.columns) &&
                Array.isArray(timestamptz.offsetByMonth),
            'previews.timestamptz has no sessionTimezone, columns and offsetByMonth',
        );
        expect(isObject(orderPricing), 'previews.orderPricing is not an object');
        if (isObject(orderPricing)) {
            expect(typeof orderPricing.orders === 'number', 'previews.orderPricing.orders is not a number');
            expect(
                isObject(orderPricing.v38) && typeof orderPricing.v38.ran === 'boolean',
                'previews.orderPricing.v38.ran is not a boolean',
            );
        }
        expect(
            isObject(stockSettings) &&
                isObject(stockSettings.trackInventory) &&
                isObject(stockSettings.outOfStockThreshold),
            'previews.stockSettings has no trackInventory and outOfStockThreshold',
        );
    }

    expect(Array.isArray(output.findings), 'output.findings is not an array');
    if (Array.isArray(output.findings)) {
        for (const finding of output.findings) {
            expect(
                isObject(finding) &&
                    typeof finding.code === 'string' &&
                    SEVERITIES.includes(finding.severity) &&
                    typeof finding.message === 'string',
                `A finding has no code, severity and message: ${JSON.stringify(finding)}`,
            );
        }
        const blockers = output.findings.filter(finding => finding?.severity === 'blocker');
        expect(blockers.length === 0, `The preview found blockers: ${JSON.stringify(blockers)}`);
    }

    expect(
        isObject(output.counts) &&
            Object.keys(output.counts).length > 0 &&
            Object.values(output.counts).every(count => typeof count === 'number'),
        'output.counts is not a record of numbers',
    );
    expect(
        isObject(output.decisions) &&
            typeof output.decisions.file === 'string' &&
            typeof output.decisions.exists === 'boolean',
        'output.decisions has no file and exists',
    );
    return problems;
}

/** The envelope that the command printed: its last line that is a JSON object. */
function parseEnvelope(stdout) {
    const lines = stdout.split('\n').map(line => line.trim());
    for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].startsWith('{')) {
            try {
                return JSON.parse(lines[i]);
            } catch {
                return undefined;
            }
        }
    }
    return undefined;
}

function sha256(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** The files of the project, without `node_modules`, with their hashes. A preview must not change it. */
function snapshotProject(dir) {
    const files = {};
    const walk = current => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            if (entry.name === 'node_modules') {
                continue;
            }
            const file = path.join(current, entry.name);
            if (entry.isDirectory()) {
                walk(file);
            } else {
                files[path.relative(dir, file)] = sha256(file);
            }
        }
    };
    walk(dir);
    return files;
}

function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i += 2) {
        const name = argv[i]?.replace(/^--/, '');
        if (!['project', 'database', 'cli'].includes(name) || argv[i + 1] === undefined) {
            throw new Error(
                'Usage: node upgrade-preview-smoke.js --project <dir> [--database <file>] [--cli "<command>"]',
            );
        }
        args[name] = argv[i + 1];
    }
    if (!args.project) {
        throw new Error('--project is required');
    }
    return args;
}

function main() {
    const fail = message => {
        console.error(`::error::${message}`);
        process.exit(1);
    };
    let args;
    try {
        args = parseArgs(process.argv.slice(2));
    } catch (e) {
        return fail(e.message);
    }
    const project = path.resolve(args.project);
    const database = path.resolve(args.database ?? path.join(project, 'vendure.sqlite'));
    const [command, ...commandArgs] = (args.cli ?? 'npx --yes --ignore-scripts @vendure/cli@ci')
        .split(/\s+/)
        .filter(Boolean);
    if (!fs.existsSync(database)) {
        return fail(`The database ${database} does not exist`);
    }
    if (!fs.existsSync(path.join(project, 'node_modules', '@vendure', 'core', 'package.json'))) {
        return fail(`${project} has no @vendure/core in its node_modules: install the project first`);
    }
    const coreVersion = JSON.parse(
        fs.readFileSync(path.join(project, 'node_modules', '@vendure', 'core', 'package.json'), 'utf-8'),
    ).version;
    if (!/^3\./.test(coreVersion)) {
        return fail(`The project has @vendure/core ${coreVersion}, but the smoke test needs a v3 project`);
    }
    console.log(`Project ${project}, with @vendure/core ${coreVersion}`);

    const hashBefore = sha256(database);
    const filesBefore = snapshotProject(project);

    const fullCommand = [command, ...commandArgs, 'migrate', 'upgrade', 'preview', '--json'];
    console.log(`Running: ${fullCommand.join(' ')}`);
    const child = spawnSync(fullCommand[0], fullCommand.slice(1), {
        cwd: project,
        encoding: 'utf-8',
        maxBuffer: 1 << 26,
        timeout: 5 * 60 * 1000,
        env: { ...process.env, CI: 'true', NO_COLOR: '1' },
    });
    if (child.error) {
        return fail(`The command did not run: ${child.error.message}\n${child.stderr ?? ''}`);
    }
    const envelope = parseEnvelope(child.stdout ?? '');
    console.log(`Exit code ${child.status}`);
    if (envelope) {
        console.log(JSON.stringify(envelope, null, 2));
    } else {
        console.log(`stdout:\n${child.stdout}\nstderr:\n${child.stderr}`);
    }

    const problems = [];
    if (child.status !== 0) {
        problems.push(`The command exited with ${child.status}, not 0`);
    }
    problems.push(...checkEnvelope(envelope));

    const hashAfter = sha256(database);
    if (hashAfter !== hashBefore) {
        problems.push(`The preview changed the database: its hash was ${hashBefore} and is ${hashAfter}`);
    }
    const filesAfter = snapshotProject(project);
    const changed = [...new Set([...Object.keys(filesBefore), ...Object.keys(filesAfter)])]
        .filter(file => filesBefore[file] !== filesAfter[file])
        .sort();
    if (changed.length) {
        problems.push(`The preview changed the files of the project: ${changed.join(', ')}`);
    }

    if (problems.length) {
        console.error(`stderr of the command:\n${child.stderr}`);
        return fail(`The upgrade preview smoke test failed:\n- ${problems.join('\n- ')}`);
    }
    console.log(`The upgrade preview smoke test passed. The database hash is unchanged: ${hashAfter}`);
}

if (require.main === module) {
    main();
}

module.exports = { checkEnvelope, parseEnvelope, snapshotProject, SECTIONS };

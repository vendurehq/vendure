// Decides whether a pull request needs the Publish & Install jobs. They build, publish and install
// the packages, so a change that cannot alter a published file does not need them.
//
// The jobs are not needed only when every changed file is an e2e test file that no package publishes:
// - The file is in the `e2e` folder at the root of a package. No package build compiles or copies
//   that folder (publish-scope.test.js checks the TypeScript builds).
// - The pull request adds or changes the file. A deleted file cannot be checked.
// - `npm pack --dry-run` of its package does not list the file.
// Unit test files are not in this list: some builds compile every file in `src` except
// `*.spec.ts`, so other test files there can reach the published output.
// Every other change, an empty diff and any error need the jobs.
//
// Usage: node publish-scope.js <base sha>
// Prints `publish=true` or `publish=false` for GITHUB_OUTPUT.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { listChanges } = require('./changed-files');

const root = path.join(__dirname, '../../..');

/**
 * @param {string} file A path from the repository root.
 * @returns {{ packageDir: string, file: string } | undefined} The package and the path in it, if
 * the file is in the `e2e` folder of a package.
 */
function packageE2eFile(file) {
    const match = /^(packages\/[^/]+)\/(e2e\/.+)$/.exec(file);
    return match ? { packageDir: match[1], file: match[2] } : undefined;
}

/**
 * @returns {string} The npm CLI that comes with the Node.js that runs this script. The script runs
 * it with that Node.js, so that it does not search PATH for npm.
 */
function npmCli() {
    const nodeDir = path.dirname(process.execPath);
    const candidates = [
        path.join(nodeDir, '../lib/node_modules/npm/bin/npm-cli.js'),
        path.join(nodeDir, 'node_modules/npm/bin/npm-cli.js'),
    ];
    const cli = candidates.find(file => fs.existsSync(file));
    if (!cli) {
        throw new Error(`Cannot find the npm CLI of ${process.execPath} in ${candidates.join(', ')}.`);
    }
    return cli;
}

/**
 * @param {string} packageDir
 * @returns {Set<string>} The paths in the package that `npm pack` publishes, from the package root.
 */
function packedFiles(packageDir) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, packageDir, 'package.json'), 'utf8'));
    if (manifest.private) {
        return new Set();
    }
    // npm 10 and 11 print an array with one entry, npm 12 an object keyed by the package name.
    const [result] = Object.values(
        JSON.parse(
            execFileSync(process.execPath, [npmCli(), 'pack', '--dry-run', '--json', '--ignore-scripts'], {
                cwd: path.join(root, packageDir),
                encoding: 'utf8',
            }),
        ),
    );
    return new Set(result.files.map(entry => entry.path));
}

/**
 * @param {Array<{ status: string, file: string }>} changes The output of `git diff --name-status`.
 * @param {(packageDir: string) => Set<string>} packed
 * @returns {{ publish: boolean, reason: string }}
 */
function publishScope(changes, packed = packedFiles) {
    if (!changes.length) {
        return { publish: true, reason: 'The diff lists no files.' };
    }
    const cache = new Map();
    for (const { status, file } of changes) {
        if (status !== 'A' && status !== 'M') {
            return { publish: true, reason: `${file} has the status ${status}.` };
        }
        const testFile = packageE2eFile(file);
        if (!testFile) {
            return { publish: true, reason: `${file} is not in the e2e folder of a package.` };
        }
        if (!cache.has(testFile.packageDir)) {
            cache.set(testFile.packageDir, packed(testFile.packageDir));
        }
        if (cache.get(testFile.packageDir).has(testFile.file)) {
            return { publish: true, reason: `${testFile.packageDir} publishes ${testFile.file}.` };
        }
    }
    return { publish: false, reason: 'Every changed file is an e2e test file that no package publishes.' };
}

if (require.main === module) {
    const { publish, reason } = publishScope(listChanges(process.argv[2]));
    console.log(reason);
    if (process.env.GITHUB_OUTPUT) {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, `publish=${publish}\n`);
    }
    console.log(`publish=${publish}`);
}

module.exports = { packageE2eFile, packedFiles, publishScope };

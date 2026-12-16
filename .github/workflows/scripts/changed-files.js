// Lists the files that a pull request changes, with their git status (A, M, D, ...). Renamed
// files are listed as deleted and added, so that every check sees the deletion.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../../..');

/** A full SHA-1 or SHA-256 commit ID. A commit ID never starts with `-`, so git cannot read it as an option. */
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The folders where the runners and the usual installs put git. The scripts do not search PATH. */
const GIT_PATHS = ['/usr/bin/git', '/usr/local/bin/git', '/opt/homebrew/bin/git'];

/**
 * @param {string} value
 * @param {string} name
 * @returns {string} The value, when it is a full commit ID.
 */
function commitId(value, name) {
    if (typeof value !== 'string' || !COMMIT_ID.test(value)) {
        throw new Error(
            `${name} must be a full commit ID (40 or 64 hexadecimal characters), not "${value}".`,
        );
    }
    return value;
}

/** @param {string[]} args */
function git(args) {
    const executable = GIT_PATHS.find(file => fs.existsSync(file));
    if (!executable) {
        throw new Error(`Cannot find git in ${GIT_PATHS.join(', ')}.`);
    }
    return execFileSync(executable, args, { cwd: root, encoding: 'utf8' });
}

/**
 * @param {string} base The base commit of the pull request.
 * @returns {Array<{ status: string, file: string }>}
 */
function listChanges(base) {
    const mergeBase = commitId(
        git(['merge-base', commitId(base, 'The base commit'), 'HEAD']).trim(),
        'The merge base',
    );
    return git(['diff', '--name-status', '--no-renames', mergeBase, 'HEAD'])
        .split('\n')
        .filter(Boolean)
        .map(line => {
            const [status, file] = line.split('\t');
            return { status, file };
        });
}

/**
 * @param {string} dir A folder from the repository root.
 * @returns {string[]} The files that git tracks in the folder.
 */
function listTrackedFiles(dir) {
    return git(['ls-files', '-z', '--', dir]).split('\0').filter(Boolean);
}

module.exports = { commitId, listChanges, listTrackedFiles };

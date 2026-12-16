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

/**
 * Runs git with fixed options and commit IDs. A value from the command line goes to git only on
 * standard input (`input`), so git cannot read it as an option.
 * @param {string[]} args
 * @param {string} [input]
 */
function git(args, input) {
    const executable = GIT_PATHS.find(file => fs.existsSync(file));
    if (!executable) {
        throw new Error(`Cannot find git in ${GIT_PATHS.join(', ')}.`);
    }
    return execFileSync(executable, args, { cwd: root, encoding: 'utf8', input });
}

/**
 * @param {string} ref A branch, a tag, a commit ID or another revision, such as `origin/major`.
 * @returns {string} The ID of the commit that the ref names.
 */
function resolveCommit(ref) {
    // git reads one revision from each line of standard input.
    if (typeof ref !== 'string' || !ref || /[\s]/.test(ref)) {
        throw new Error(`"${ref}" is not a ref name that the script accepts.`);
    }
    const [id, type] = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], `${ref}^{commit}\n`)
        .trim()
        .split(' ');
    if (type !== 'commit') {
        throw new Error(`"${ref}" names no commit.`);
    }
    return commitId(id, ref);
}

/** @returns {string} The second parent of HEAD: the head of the pull request in a merge commit. */
function secondParent() {
    return commitId(git(['rev-parse', '--verify', '--quiet', 'HEAD^2^{commit}']).trim(), 'HEAD^2');
}

/**
 * Reads the output of `git diff --name-status -z`: a status and a path for each file, each one
 * followed by a NUL byte. `--no-renames` makes sure that no entry has two paths.
 * @param {string} output
 * @returns {Array<{ status: string, file: string }>}
 */
function parseNameStatus(output) {
    const fields = output.split('\0');
    if (fields.pop() !== '' || fields.length % 2) {
        throw new Error('git diff gave output that is not a list of statuses and paths.');
    }
    const changes = [];
    for (let i = 0; i < fields.length; i += 2) {
        const [status, file] = [fields[i], fields[i + 1]];
        if (!/^[ADMT]$/.test(status) || !file) {
            throw new Error(`git diff gave the unknown entry "${status}" "${file}".`);
        }
        changes.push({ status, file });
    }
    return changes;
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
    return parseNameStatus(git(['diff', '--name-status', '--no-renames', '-z', mergeBase, 'HEAD']));
}

module.exports = { commitId, listChanges, parseNameStatus, resolveCommit, secondParent };

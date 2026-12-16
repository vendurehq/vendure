// Lists the files that a pull request changes, with their git status (A, M, D, ...). Renamed
// files are listed as deleted and added, so that every check sees the deletion.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '../../..');

/**
 * @param {string} base The base commit of the pull request.
 * @returns {Array<{ status: string, file: string }>}
 */
function listChanges(base) {
    const mergeBase = execFileSync('git', ['merge-base', base, 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
    }).trim();
    return execFileSync('git', ['diff', '--name-status', '--no-renames', mergeBase, 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
    })
        .split('\n')
        .filter(Boolean)
        .map(line => {
            const [status, file] = line.split('\t');
            return { status, file };
        });
}

module.exports = { listChanges };

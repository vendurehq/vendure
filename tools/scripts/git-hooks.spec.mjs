import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

// Runs the tracked hooks of `.husky/` in a temporary repository that uses the installed tools.
const root = path.resolve(import.meta.dirname, '../..');
const repo = mkdtempSync(path.join(tmpdir(), 'git-hooks-'));

// The test must not depend on the Git configuration or the environment of the machine. A Git hook sets
// variables such as GIT_DIR, with which the commands below would change the checkout of the test.
const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    XDG_CONFIG_HOME: path.join(repo, '.xdg'),
};
delete env.HUSKY;

function run(command, args, extraEnv) {
    const result = spawnSync(command, args, { cwd: repo, encoding: 'utf8', env: { ...env, ...extraEnv } });
    return { status: result.status, output: result.stdout + result.stderr };
}

const git = (...args) => run('git', args);
const write = (file, content) => writeFileSync(path.join(repo, file), content);
const committed = file => git('show', `HEAD:${file}`).output;

before(() => {
    for (const file of [
        '.husky/pre-commit',
        '.husky/commit-msg',
        '.husky/post-commit',
        '.lintstagedrc.json',
        '.oxlintrc.json',
        '.oxlintrc.boundaries.json',
        '.oxlintrc.staged.json',
        'tools/oxlint',
        '.oxfmtrc.json',
    ]) {
        cpSync(path.join(root, file), path.join(repo, file), { recursive: true });
    }
    const { commitlint } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    write('package.json', JSON.stringify({ private: true, commitlint }));
    write('.gitignore', 'node_modules\n.husky/_\n');
    symlinkSync(path.join(root, 'node_modules'), path.join(repo, 'node_modules'));
    assert.equal(git('init', '-q').status, 0);
    assert.equal(run(path.join(root, 'node_modules/.bin/husky'), []).status, 0);
    git('add', '.');
    assert.equal(git('commit', '-qm', 'chore: init').status, 0);
});

after(() => rmSync(repo, { recursive: true, force: true }));

test('refuses a commit with a bad message', () => {
    write('a.ts', 'export const a = 1;\n');
    git('add', 'a.ts');
    const head = git('rev-parse', 'HEAD').output;
    const { status, output } = git('commit', '-m', 'Added a file.');

    assert.notEqual(status, 0);
    assert.match(output, /type may not be empty/);
    assert.equal(git('rev-parse', 'HEAD').output, head);
});

test('formats the staged file and accepts a correct message', () => {
    write('a.ts', 'export const a={b:"c"}\n');
    git('add', 'a.ts');
    const { status, output } = git('commit', '-m', 'chore: add a file');

    assert.equal(status, 0, output);
    assert.equal(committed('a.ts'), "export const a = { b: 'c' };\n");
});

test('keeps the code that lint reports only because a type does not resolve', () => {
    const lines = [
        "import { Mutation, Query, value } from './not-built';",
        'export const item = value as Extract<typeof value, { id: string }>;',
        'export type Key = keyof Query | keyof Mutation;',
    ];
    write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true } }));
    write('unbuilt.ts', lines.join('\n') + '\n');
    git('add', 'tsconfig.json', 'unbuilt.ts');
    const { status, output } = git('commit', '-m', 'chore: add a file with an import that is not built');

    assert.equal(status, 0, output);
    assert.equal(committed('unbuilt.ts'), lines.join('\n') + '\n');
});

test('the ignore patterns of the staged lint config are those of the root config', () => {
    const patterns = file =>
        /"ignorePatterns": (\[[^\]]*\])/
            .exec(readFileSync(path.join(root, file), 'utf8'))[1]
            .replace(/\s/g, '');

    assert.equal(patterns('.oxlintrc.staged.json'), patterns('.oxlintrc.json'));
});

test('leaves no stale index entry after a commit of a path, and keeps partial staging', () => {
    write('b.ts', 'export const b = 1;\n');
    git('add', 'b.ts');
    write('b.ts', 'export const b = 1;\nexport const unstaged = 2;\n');
    write('a.ts', 'export const a={d:1}\n');
    const { status, output } = git('commit', '-m', 'chore: change one path', 'a.ts');

    assert.equal(status, 0, output);
    assert.equal(git('status', '--porcelain', '--', 'a.ts', 'b.ts').output, 'AM b.ts\n');
});

test('the CI commit action sets HUSKY=0, and HUSKY=0 skips the hooks', () => {
    const action = readFileSync(path.join(root, '.github/actions/commit-and-push/action.yml'), 'utf8');
    assert.match(action, /^ +HUSKY: '0'$/m);

    write('c.ts', 'export const c = 1;\n');
    git('add', 'c.ts');
    const { status, output } = run('git', ['commit', '-m', 'docs: Regenerate manifest.json'], { HUSKY: '0' });

    assert.equal(status, 0, output);
});

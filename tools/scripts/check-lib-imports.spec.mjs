import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

// The pre-commit hook gives the staged dashboard library files to check-lib-imports.js.
const script = path.resolve(import.meta.dirname, '../../packages/dashboard/scripts/check-lib-imports.js');
const root = mkdtempSync(path.join(tmpdir(), 'lib-imports-'));
const lib = 'packages/dashboard/src/lib';

const files = {
    [`${lib}/hooks/use-good.ts`]: "import { a } from '@/vdb/a.js';\n",
    [`${lib}/hooks/use-bad.ts`]: "import { a } from '../a.js';\n",
    [`${lib}/hooks/use-good.spec.tsx`]: "import { a } from '../a.js';\n",
    [`${lib}/components/provider.tsx`]: 'const C = createContext(1);\nuseContext(C);\n',
};

before(() => {
    for (const [file, content] of Object.entries(files)) {
        mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
        writeFileSync(path.join(root, file), content);
    }
});

after(() => rmSync(root, { recursive: true, force: true }));

// lint-staged passes absolute paths.
function check(...names) {
    const args = names.map(name => path.join(root, lib, name));
    const result = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
    return { status: result.status, output: result.stdout + result.stderr };
}

test('accepts a correct file while another file has a violation', () => {
    const { status, output } = check('hooks/use-good.ts');

    assert.equal(status, 0, output);
});

test('refuses a file with a violation', () => {
    for (const file of ['hooks/use-bad.ts', 'components/provider.tsx']) {
        const { status, output } = check(file);

        assert.equal(status, 1, output);
        assert.match(output, new RegExp(path.basename(file)));
    }
});

test('refuses a file with a violation when its path contains a symbolic link', () => {
    const link = path.join(root, 'link');
    symlinkSync(root, link, 'junction');
    const file = path.join(link, lib, 'hooks/use-bad.ts');
    const { status, stdout } = spawnSync(process.execPath, [script, file], { cwd: root, encoding: 'utf8' });

    assert.equal(status, 1, stdout);
    assert.match(stdout, /use-bad\.ts/);
});

test('does not apply the hooks rule to a spec file', () => {
    const { status, output } = check('hooks/use-good.spec.tsx');

    assert.equal(status, 0, output);
});

test('checks all files without arguments', () => {
    const { status, output } = check();

    assert.equal(status, 1, output);
    assert.match(output, /use-bad\.ts/);
    assert.match(output, /provider\.tsx/);
    assert.doesNotMatch(output, /use-good\.spec\.tsx/);
});

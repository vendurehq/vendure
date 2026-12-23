import { CREATE_RECORD_PATH, parseCreateRecord } from '@vendure/common/lib/create-record';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { main } from './cli.js';
import type { CreateExtension } from './create-extension.js';
import { INITIAL_COMMIT_MESSAGE } from './steps.js';
import { testExtension } from './test-extension.js';

const assetsDir = path.join(import.meta.dirname, '../assets');
const NOT_INSTALLED = 'the dependencies were not installed, so `vendure mcp install` could not run';

class Capture extends Writable {
    text = '';
    _write(chunk: Buffer, _encoding: string, callback: () => void) {
        this.text += chunk.toString();
        callback();
    }
}

let workDir: string;

async function create(args: string[], env: NodeJS.ProcessEnv = {}, extension?: CreateExtension) {
    const stdout = new Capture();
    const stderr = new Capture();
    const code = await main(['node', 'create', ...args], {
        version: '4.0.0-test',
        assetsDir,
        extension,
        cwd: workDir,
        env,
        stdout,
        stderr,
    });
    return { code, stdout: stdout.text, stderr: stderr.text, json: JSON.parse(stdout.text || 'null') };
}

function readJson(...segments: string[]) {
    return JSON.parse(fs.readFileSync(path.join(workDir, ...segments), 'utf-8'));
}

function filesIn(dir: string): string[] {
    return fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter(
            entry => entry.isFile() && !path.relative(dir, entry.parentPath).startsWith('.git' + path.sep),
        )
        .filter(entry => path.relative(dir, entry.parentPath) !== '.git')
        .map(entry => path.relative(dir, path.join(entry.parentPath, entry.name)))
        .sort();
}

beforeAll(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-create-'));
    // A git identity and no user or system config, so the initial commit works the same everywhere.
    const gitConfig = path.join(workDir, '.gitconfig-empty');
    fs.writeFileSync(gitConfig, '');
    for (const [key, value] of Object.entries({
        GIT_CONFIG_GLOBAL: gitConfig,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
    })) {
        vi.stubEnv(key, value);
    }
});

afterAll(() => {
    vi.unstubAllEnvs();
    fs.rmSync(workDir, { recursive: true, force: true });
});

describe('create --yes --json', () => {
    let result: Awaited<ReturnType<typeof create>>;
    let projectDir: string;

    beforeAll(async () => {
        result = await create(['my-shop', '--yes', '--json', '--no-install'], {
            npm_config_user_agent: 'pnpm/10.0.0 npm/? node/v22.12.0 linux x64',
        });
        projectDir = path.join(workDir, 'my-shop');
    });

    it('prints only the bare result object on stdout', () => {
        expect(result.code).toBe(0);
        expect(result.json).toEqual({
            message: expect.stringContaining('sign in as superadmin'),
            projectDir,
            packageManager: 'pnpm',
            agentFiles: {
                written: [
                    'AGENTS.md',
                    '.agents/skills/vendure-cli/',
                    '.agents/skills/vendure-store-setup/',
                    '.agents/skills/vendure-tokens/',
                    '.agents/skills/vendure-troubleshooting/',
                    '.agents/skills/vendure-ui/',
                    'CLAUDE.md',
                    '.claude/settings.json',
                    '.claude/skills/vendure-cli/',
                    '.claude/skills/vendure-store-setup/',
                    '.claude/skills/vendure-tokens/',
                    '.claude/skills/vendure-troubleshooting/',
                    '.claude/skills/vendure-ui/',
                    '.mcp.json',
                    '.cursor/mcp.json',
                    '.vscode/mcp.json',
                    '.codex/config.toml',
                ],
                // With --no-install there is no CLI to run `vendure mcp install` with.
                failed: [
                    { client: 'claude', reason: NOT_INSTALLED },
                    {
                        client: 'cursor',
                        reason: `${NOT_INSTALLED}. Run \`pnpm exec vendure mcp install --client cursor\` and add the entry it prints to .cursor/mcp.json`,
                    },
                    { client: 'vscode', reason: NOT_INSTALLED },
                    { client: 'codex', reason: NOT_INSTALLED },
                ],
            },
            git: { status: 'committed' },
            next: [
                'cd my-shop',
                'pnpm install',
                'pnpm exec vendure mcp install --client claude',
                'pnpm exec vendure mcp install --client vscode',
                'pnpm exec vendure mcp install --client codex',
                // Last: it keeps running in the foreground.
                'pnpm run dev',
            ],
        });
    });

    it('writes a Cloud Config app and no self-hosted files', () => {
        expect(
            filesIn(projectDir).filter(
                file => !file.startsWith('.agents/') && !file.startsWith('.claude/skills/'),
            ),
        ).toEqual([
            '.claude/settings.json',
            '.codex/config.toml',
            '.cursor/mcp.json',
            '.gitignore',
            '.mcp.json',
            '.vendure/create.json',
            '.vscode/mcp.json',
            'AGENTS.md',
            'CLAUDE.md',
            'README.md',
            'package.json',
            'pnpm-workspace.yaml',
            'src/email/index.ts',
            'src/email/order-confirmation/definition.ts',
            'src/email/order-confirmation/template.tsx',
            'src/generated-plugins.ts',
            'src/migrations/.gitkeep',
            'src/vendure-config.ts',
            'tsconfig.json',
        ]);
        const pkg = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf-8'));
        expect(pkg.name).toBe('my-shop');
        expect(Object.keys(pkg.scripts)).toEqual(['dev', 'build', 'typecheck']);
        expect(fs.readFileSync(path.join(projectDir, 'src/vendure-config.ts'), 'utf-8')).toContain(
            'defineCloudConfig(',
        );
    });

    it("writes the emails, with the order confirmation as the project's own copy", () => {
        expect(fs.readFileSync(path.join(projectDir, 'src/email/index.ts'), 'utf-8')).toContain(
            "from './order-confirmation/definition'",
        );
        expect(
            fs.readFileSync(path.join(projectDir, 'src/email/order-confirmation/template.tsx'), 'utf-8'),
        ).toContain('defineEmailTemplate<OrderConfirmationProps>(');
        const config = fs.readFileSync(path.join(projectDir, 'src/vendure-config.ts'), 'utf-8');
        expect(config).toContain("const shopName = 'my-shop';");
        expect(config).not.toContain('{{');
        const pkg = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf-8'));
        expect(pkg.dependencies['@vendure/email']).toBe('4.0.0-test');
        expect(pkg.vendure.cli.plugins).toContain('@vendure/email');
        const tsconfig = JSON.parse(fs.readFileSync(path.join(projectDir, 'tsconfig.json'), 'utf-8'));
        expect(tsconfig.compilerOptions.jsx).toBe('react-jsx');
        expect(tsconfig.include).toContain('src/**/*.tsx');
    });

    it('ignores local Vendure state but keeps the create record', () => {
        expect(fs.readFileSync(path.join(projectDir, '.gitignore'), 'utf-8')).toContain(
            '.vendure/*\n!.vendure/create.json\n',
        );
    });

    it('writes a create record that the shared contract parses', () => {
        const parsed = parseCreateRecord(
            JSON.parse(fs.readFileSync(path.join(projectDir, CREATE_RECORD_PATH), 'utf-8')),
        );
        expect(parsed).toEqual({
            result: 'ok',
            record: {
                version: 2,
                createdWith: '4.0.0-test',
                packageManager: 'pnpm',
                seed: { regions: [], structure: null, sampleData: null },
                storefront: null,
                // The clients create wrote files for. `agentFiles.failed` says which are incomplete.
                agents: ['claude', 'cursor', 'vscode', 'codex'],
            },
        });
    });

    it('makes a git repository with one commit holding every file', () => {
        const git = (...args: string[]) =>
            execFileSync('git', args, { cwd: projectDir, encoding: 'utf-8' }).trim();
        expect(git('log', '--format=%s')).toBe(INITIAL_COMMIT_MESSAGE);
        expect(git('ls-files').split('\n').sort()).toEqual(filesIn(projectDir));
        expect(git('status', '--porcelain')).toBe('');
    });

    it('refuses the project it made, and any directory inside it, and changes nothing', async () => {
        const before = filesIn(projectDir);
        for (const directory of ['my-shop', 'my-shop/another', 'my-shop/src']) {
            const again = await create([directory, '--yes', '--json', '--no-install']);
            expect(again.code).toBe(1);
            expect(again.json.error).toMatchObject({
                code: 'create.existing-vendure-project',
                message: expect.stringContaining(`${projectDir} is already a Vendure project`),
            });
        }
        expect(filesIn(projectDir)).toEqual(before);
    });
});

describe('create in a directory that is not empty', () => {
    it('refuses a directory that already has files', async () => {
        fs.mkdirSync(path.join(workDir, 'other-files'));
        fs.writeFileSync(path.join(workDir, 'other-files/notes.txt'), '');
        const result = await create(['other-files', '--yes', '--json', '--no-install']);
        expect(result.code).toBe(1);
        expect(result.json.error.code).toBe('create.project-directory-not-empty');
    });

    it('accepts a separate repository inside a Vendure project', async () => {
        const nested = path.join(workDir, 'my-shop/nested-repository');
        fs.mkdirSync(nested);
        execFileSync('git', ['init', '--quiet', nested]);
        const result = await create([
            'my-shop/nested-repository/shop',
            '--json',
            '--no-install',
            '--agents',
            'none',
        ]);
        expect(result.code).toBe(0);
    });

    it('recognises a project of an earlier version, also as a workspace', async () => {
        for (const [root, server] of [
            ['v3', 'v3'],
            ['v3-workspace', 'v3-workspace/apps/server'],
        ]) {
            fs.mkdirSync(path.join(workDir, server, 'src'), { recursive: true });
            fs.writeFileSync(path.join(workDir, server, 'src/vendure-config.ts'), '');
            fs.writeFileSync(
                path.join(workDir, server, 'package.json'),
                JSON.stringify({ dependencies: { '@vendure/core': '3.0.0' } }),
            );
            const result = await create([root, '--yes', '--json', '--no-install']);
            expect(result.json.error.code).toBe('create.existing-vendure-project');
        }
    });
});

describe('create with an extension', () => {
    const run = (...args: string[]) =>
        create([...args, '--json', '--no-install', '--agents', 'none'], {}, testExtension);

    it('adds its files, dependencies, seed, message and next steps', async () => {
        const result = await run('extended', '--set', 'kind=small', '--set', 'colours=red,blue');
        expect(result.code).toBe(0);
        expect(result.json.message).toContain('Made a small project.\n\nDashboard:');
        expect(result.json.next).toEqual(['cd extended', 'npm install', 'npx example check', 'npm run dev']);
        const generated = path.join(workDir, 'extended/src/generated-plugins.ts');
        expect(fs.readFileSync(generated, 'utf-8')).toBe('// red, blue\n');
        const pkg = readJson('extended', 'package.json');
        expect(pkg.dependencies['@example/plugin']).toBe('4.0.0-test');
        expect(pkg.devDependencies['@example/seed']).toBe('1.0.0');
        const parsed = parseCreateRecord(readJson('extended', CREATE_RECORD_PATH));
        expect(parsed).toMatchObject({
            result: 'ok',
            record: {
                createdWith: '4.0.0-test',
                seed: {
                    regions: [{ preset: 'uk', options: {} }],
                    structure: { name: 'example', answers: { kind: 'small', colours: ['red', 'blue'] } },
                    sampleData: null,
                },
            },
        });
        // Everything is in the initial commit.
        expect(
            execFileSync('git', ['status', '--porcelain'], {
                cwd: path.join(workDir, 'extended'),
                encoding: 'utf-8',
            }),
        ).toBe('');
    });

    it('prints the list and creates nothing', async () => {
        const before = fs.readdirSync(workDir);
        const result = await create(['--list', '--json'], {}, testExtension);
        expect(result.code).toBe(0);
        expect(result.json).toEqual({ kind: ['small', 'large'] });
        expect(fs.readdirSync(workDir)).toEqual(before);
        expect(result.stderr).toBe('');
    });

    it('refuses a file outside the project before writing anything', async () => {
        for (const file of ['../outside.ts', 'src/../../outside.ts', '/outside.ts']) {
            const result = await create(
                ['outside', '--json', '--no-install', '--agents', 'none'],
                {},
                {
                    ...testExtension,
                    generate: () => ({ files: { [file]: '' } }),
                },
            );
            expect(result.code).toBe(1);
            expect(result.json.error.message).toContain('outside the project');
        }
        expect(fs.existsSync(path.join(workDir, 'outside'))).toBe(false);
    });

    it('reports an invalid --set or a missing answer before writing anything', async () => {
        for (const [args, code] of [
            [['--set', 'kind=huge'], 'example.kind-unknown'],
            [['--set', 'size=1'], 'example.answer-unknown'],
            [['--set', 'kind'], 'create.set-invalid'],
            [[], 'example.kind-missing'],
        ] as const) {
            const result = await run('refused', ...args);
            expect(result.code).toBe(1);
            expect(result.json.error.code).toBe(code);
        }
        expect(fs.existsSync(path.join(workDir, 'refused'))).toBe(false);
    });
});

describe('create choices', () => {
    it('records the preset and the other choices', async () => {
        const result = await create([
            'with-choices',
            '--json',
            '--no-install',
            '--no-git',
            '--preset',
            'uk',
            '--package-manager',
            'bun',
            '--agents',
            'none',
        ]);
        expect(result.code).toBe(0);
        expect(result.json.git).toEqual({ status: 'skipped', reason: '--no-git was given' });
        expect(result.json.message).toContain('password superadmin');
        expect(readJson('with-choices', CREATE_RECORD_PATH)).toMatchObject({
            packageManager: 'bun',
            seed: { regions: [{ preset: 'uk', options: {} }], structure: null, sampleData: null },
            agents: [],
        });
        expect(readJson('with-choices', 'package.json').trustedDependencies).toEqual([
            'bcrypt',
            'esbuild',
            'sharp',
        ]);
    });

    it('refuses --set and --list, which need an extension', async () => {
        for (const args of [['--set', 'kind=small'], ['--list']]) {
            const result = await create(['no-extension', '--json', ...args]);
            expect(result.code).toBe(1);
            expect(result.json.error.code).toBe('create.option-unavailable');
        }
        expect(fs.existsSync(path.join(workDir, 'no-extension'))).toBe(false);
    });

    it('reports an unknown flag as a coded error', async () => {
        const result = await create(['x', '--json', '--bogus']);
        expect(result.code).toBe(1);
        expect(result.json.error.code).toBe('create.invalid-arguments');
    });

    it('names the replacement of a flag the v3 create had', async () => {
        const result = await create(['x', '--json', '--use-npm']);
        expect(result.code).toBe(1);
        expect(result.json.error).toEqual({
            code: 'create.flag-removed',
            message: '--use-npm was removed in Vendure 4.',
            fix: 'Use --package-manager npm.',
        });
        const db = await create(['x', '--json', '--db=postgres']);
        expect(db.json.error.code).toBe('create.flag-removed');
    });

    it('skips git when the project is inside a repository', async () => {
        execFileSync('git', ['init', '--quiet', path.join(workDir, 'outer')]);
        const result = await create(['outer/inner', '--json', '--no-install']);
        expect(result.code).toBe(0);
        expect(result.json.git).toEqual({
            status: 'skipped',
            reason: 'the project directory is already inside a git repository',
        });
    });
});

/*
 * Runs `--help` of every command of the CLI and checks that each option that names a
 * directory, a file or a project means one thing in every command: `--dir` selects the directory of
 * the Vendure project, `--project` names a Console Project, `--out` names where a command writes its
 * output, and `--config` names the config file. The old spellings are gone. Why `--dir` is not
 * `--project` is in `src/command-host/command-flags.ts`.
 */
import { MergedManifestCommand } from '@vendure/common/lib/command/manifest';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const cliPath = join(import.meta.dirname, '..', 'dist', 'cli.js');
const manifest = JSON.parse(
    readFileSync(join(import.meta.dirname, '..', 'dist', 'vendure-commands.json'), 'utf-8'),
) as { commands: MergedManifestCommand[] };

const TIMEOUT_MS = 60_000;

/** What the help text of each option must say, so the option cannot drift to another meaning. */
const MEANING: Record<string, RegExp> = {
    '--dir': /Vendure project/,
    '--project': /Console Project/,
    '--out': /\b(directory|folder|file)\b/i,
    '--config': /config file/i,
};

/** Spellings that named one of them before. */
const REMOVED = ['--console-project', '--output-dir', '--outputDir', '--output'];

// `vendure mcp` serves MCP over stdio, so it is not in the manifest, but it selects a project.
const paths = [...manifest.commands.map(command => command.path), ['mcp']];

describe('--dir, --project, --out and --config in the help of every command', () => {
    let home: string;

    beforeAll(() => {
        home = mkdtempSync(join(tmpdir(), 'vendure-project-flags-'));
    });
    afterAll(() => rmSync(home, { recursive: true, force: true }));

    // The check above passes for a command whose options were not read, so pin where each one is.
    it.each([
        { path: ['dev'], flags: ['--dir'] },
        { path: ['mcp'], flags: ['--dir'] },
        { path: ['mcp', 'install'], flags: ['--dir'] },
        { path: ['console', 'link'], flags: ['--dir', '--project'] },
        { path: ['console', 'status'], flags: ['--dir'] },
        { path: ['schema'], flags: ['--dir', '--out', '--config'] },
        { path: ['add', 'plugin'], flags: ['--out', '--config'] },
        { path: ['migrate', 'generate'], flags: ['--dir', '--out', '--config'] },
        { path: ['migrate', 'upgrade', 'generate'], flags: ['--dir', '--out'] },
        { path: ['seed'], flags: ['--dir', '--config'] },
        { path: ['build'], flags: ['--dir'] },
        { path: ['start'], flags: ['--dir'] },
        { path: ['devserver', 'start'], flags: ['--dir'] },
        { path: ['devserver', 'status'], flags: ['--dir'] },
        { path: ['devserver', 'logs'], flags: ['--dir'] },
        { path: ['devserver', 'stop'], flags: ['--dir'] },
        { path: ['migrate', 'run'], flags: ['--dir', '--config'] },
        { path: ['migrate', 'revert'], flags: ['--dir', '--config'] },
        { path: ['migrate', 'upgrade', 'status'], flags: ['--dir'] },
        { path: ['migrate', 'upgrade', 'preview'], flags: ['--dir', '--out', '--compare'] },
        { path: ['migrate', 'upgrade', 'verify'], flags: ['--dir', '--compare'] },
        { path: ['migrate', 'upgrade', 'run'], flags: ['--dir', '--out'] },
        { path: ['migrate', 'upgrade', 'finish'], flags: ['--dir', '--out'] },
    ])(
        'vendure $path declares $flags',
        async ({ path, flags }) => {
            const options = parseOptions(await runHelp(path, home));

            for (const flag of flags) {
                expect(options.has(flag), `${flag} of vendure ${path.join(' ')}`).toBe(true);
            }
        },
        TIMEOUT_MS,
    );

    it.concurrent.each(paths.map(path => [path.join(' '), path] as const))(
        'vendure %s --help',
        async (_, path) => {
            const help = await runHelp(path, home);
            const options = parseOptions(help);

            for (const [flag, meaning] of Object.entries(MEANING)) {
                const option = options.get(flag);
                if (option !== undefined) {
                    expect(option, `${flag} of vendure ${path.join(' ')}`).toMatch(meaning);
                }
            }
            for (const removed of REMOVED) {
                expect(options.has(removed), `${removed} of vendure ${path.join(' ')}`).toBe(false);
            }
        },
        TIMEOUT_MS,
    );
});

/** The long options of a help text, each with its description on one line. */
function parseOptions(help: string): Map<string, string> {
    const options = new Map<string, string>();
    let current: string | undefined;
    for (const line of help.split('\n')) {
        const start = /^\s{2}(?:-\w, )?(--[\w-]+)(?: [<[][^\s>\]]+(?:\.\.\.)?[>\]])?\s*(.*)$/.exec(line);
        if (start) {
            current = start[1];
            options.set(current, start[2]);
        } else if (current && /^\s{10,}\S/.test(line)) {
            options.set(current, `${options.get(current)} ${line.trim()}`);
        } else {
            current = undefined;
        }
    }
    return options;
}

function runHelp(path: string[], home: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [cliPath, ...path, '--help'], {
            cwd: home,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
                PATH: process.env.PATH,
                HOME: home,
                XDG_CONFIG_HOME: home,
                CI: 'true',
                COLUMNS: '200',
                VENDURE_CLI_CONFIG_DIR: join(home, 'vendure'),
                VENDURE_DISABLE_TELEMETRY: 'true',
            },
        });
        let stdout = '';
        child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
        child.on('error', reject);
        child.on('close', () => resolve(stdout));
    });
}

/*
 * Runs `--help` of every command of the CLI and checks that the three options that name a
 * directory or a file mean one thing in every command: `--project` selects the Vendure project,
 * `--out` names where a command writes its output, and `--config` names the config file. The old spellings are
 * gone.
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
    '--project': /Vendure project/,
    '--out': /\b(directory|folder|file)\b/i,
    '--config': /config file/i,
};

/** Spellings that named one of the three before. */
const REMOVED = ['--dir', '--output-dir', '--outputDir', '--output'];

// `vendure mcp` serves MCP over stdio, so it is not in the manifest, but it selects a project.
const paths = [...manifest.commands.map(command => command.path), ['mcp']];

describe('--project, --out and --config in the help of every command', () => {
    let home: string;

    beforeAll(() => {
        home = mkdtempSync(join(tmpdir(), 'vendure-project-flags-'));
    });
    afterAll(() => rmSync(home, { recursive: true, force: true }));

    // The check above passes for a command whose options were not read, so pin where each one is.
    it.each([
        { path: ['dev'], flags: ['--project'] },
        { path: ['mcp'], flags: ['--project'] },
        { path: ['mcp', 'install'], flags: ['--project'] },
        { path: ['console', 'link'], flags: ['--project', '--console-project'] },
        { path: ['console', 'status'], flags: ['--project'] },
        { path: ['schema'], flags: ['--project', '--out', '--config'] },
        { path: ['add', 'plugin'], flags: ['--out', '--config'] },
        { path: ['migrate', 'generate'], flags: ['--project', '--out', '--config'] },
        { path: ['migrate', 'upgrade', 'generate'], flags: ['--project', '--out'] },
        { path: ['seed'], flags: ['--project', '--config'] },
        { path: ['build'], flags: ['--project'] },
        { path: ['start'], flags: ['--project'] },
        { path: ['devserver', 'start'], flags: ['--project'] },
        { path: ['devserver', 'status'], flags: ['--project'] },
        { path: ['devserver', 'logs'], flags: ['--project'] },
        { path: ['devserver', 'stop'], flags: ['--project'] },
        { path: ['migrate', 'run'], flags: ['--project', '--config'] },
        { path: ['migrate', 'revert'], flags: ['--project', '--config'] },
        { path: ['migrate', 'upgrade', 'status'], flags: ['--project'] },
        { path: ['migrate', 'upgrade', 'preview'], flags: ['--project', '--out', '--compare'] },
        { path: ['migrate', 'upgrade', 'verify'], flags: ['--project', '--compare'] },
        { path: ['migrate', 'upgrade', 'run'], flags: ['--project', '--out'] },
        { path: ['migrate', 'upgrade', 'finish'], flags: ['--project', '--out'] },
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

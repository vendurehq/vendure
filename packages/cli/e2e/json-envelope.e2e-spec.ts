/*
 * Runs every command of the CLI's own manifest with `--json` and no input, in an empty directory
 * that is not a Vendure project, and checks that stdout is one envelope of the shape every command
 * shares. When the envelope carries the command's output, the output must match the output schema
 * the manifest publishes for it.
 *
 * Nothing leaves the machine: the Console API is a closed loopback port, and the CLI's config
 * directory and the home directory are temporary.
 */
import { COMMAND_EXIT_CODES } from '@vendure/common/lib/command';
import { MergedManifestCommand } from '@vendure/common/lib/command/manifest';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { commandEnvelopeSchema } from './envelope-schema.js';

const cliPath = join(import.meta.dirname, '..', 'dist', 'cli.js');
const manifest = JSON.parse(
    readFileSync(join(import.meta.dirname, '..', 'dist', 'vendure-commands.json'), 'utf-8'),
) as { commands: MergedManifestCommand[] };

const COMMAND_TIMEOUT_MS = 60_000;

/**
 * `mcp` is here for `vendure mcp install`. `vendure mcp` itself serves MCP over stdio, has no
 * envelope, and is not in the manifest.
 */
const TOP_LEVEL_COMMANDS = [
    'add',
    'api',
    'auth',
    'build',
    'codemod',
    'commands',
    'console',
    'dev',
    'devserver',
    'doctor',
    'explain',
    'guide',
    'mcp',
    'migrate',
    'plugins',
    'schema',
    'seed',
    'start',
    'store',
    'superadmin',
];

describe('--json on every command of the CLI', () => {
    let cwd: string;
    let home: string;

    beforeAll(() => {
        cwd = mkdtempSync(join(tmpdir(), 'vendure-json-envelope-'));
        home = mkdtempSync(join(tmpdir(), 'vendure-json-envelope-home-'));
    });

    afterAll(() => {
        rmSync(cwd, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
    });

    // A command dropped from the manifest would otherwise go unchecked.
    it('checks every top-level command of the CLI', () => {
        expect([...new Set(manifest.commands.map(command => command.path[0]))].sort()).toEqual(
            TOP_LEVEL_COMMANDS,
        );
    });

    it.concurrent.each(manifest.commands.map(command => [command.path.join(' '), command] as const))(
        'vendure %s --json writes one envelope',
        async (_, command) => {
            const { stdout, exitCode } = await runJson(command.path, cwd, home);

            const envelope = commandEnvelopeSchema.parse(JSON.parse(stdout));
            // An error carries its own exit code.
            expect(exitCode).toBe(
                envelope.status === 'error' ? envelope.error.exit : COMMAND_EXIT_CODES[envelope.status],
            );
            if (envelope.status === 'ok' || envelope.status === 'failed') {
                const output = z.fromJSONSchema(command.output as Parameters<typeof z.fromJSONSchema>[0]);
                expect(output.safeParse(envelope.output).error).toBeUndefined();
            }
        },
        COMMAND_TIMEOUT_MS,
    );
});

function runJson(
    path: string[],
    cwd: string,
    home: string,
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [cliPath, ...path, '--json'], {
            cwd,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
                PATH: process.env.PATH,
                HOME: home,
                XDG_CONFIG_HOME: home,
                CI: 'true',
                VENDURE_CLI_CONFIG_DIR: join(home, 'vendure'),
                VENDURE_CONSOLE_API_URL: 'http://127.0.0.1:9',
                VENDURE_CONSOLE_APP_URL: 'http://127.0.0.1:9',
                VENDURE_DISABLE_TELEMETRY: 'true',
            },
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
        child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error(`vendure ${path.join(' ')} --json did not end. stderr: ${stderr}`));
        }, COMMAND_TIMEOUT_MS - 5_000);
        child.on('error', reject);
        child.on('close', exitCode => {
            clearTimeout(timer);
            resolve({ stdout, stderr, exitCode });
        });
    });
}

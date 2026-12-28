import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../command-host/__tests__/command-harness.js';
import { hostErrors } from '../../command-host/host-errors.js';

import { startDefinition } from './start.command.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

/** A fake process that writes `text` to stdout, then ends with `exitCode`. */
function fakeProcess(text: string, exitCode: number) {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
        exitCode: null,
        killed: false,
        stdout,
        stderr,
        kill: () => {
            child.emit('close', 0, null);
            return true;
        },
    });
    setTimeout(() => {
        stdout.end(text);
        stderr.end();
        setTimeout(() => child.emit('close', exitCode, null), 5);
    }, 0);
    return child as unknown as ReturnType<typeof spawn>;
}

/** A fake process that runs until it is sent a signal. */
function runningProcess() {
    const child = Object.assign(new EventEmitter(), {
        exitCode: null,
        killed: false,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: (signal: NodeJS.Signals) => {
            setTimeout(() => child.emit('close', null, signal), 0);
            return true;
        },
    });
    return child as unknown as ReturnType<typeof spawn>;
}

/** Runs `vendure start` through the command host with the real run and fake processes. */
describe('vendure start through the command host', () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(path.join(tmpdir(), 'vendure-start-host-'));
        mkdirSync(path.join(dir, 'dist'), { recursive: true });
        writeFileSync(
            path.join(dir, 'package.json'),
            JSON.stringify({ dependencies: { '@vendure/core': '4.0.0' } }),
        );
        writeFileSync(path.join(dir, 'dist/index.js'), '');
        writeFileSync(path.join(dir, 'dist/index-worker.js'), '');
        vi.spyOn(process, 'cwd').mockReturnValue(dir);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.mocked(spawn).mockReset();
        rmSync(dir, { recursive: true, force: true });
    });

    it('starts the server and the worker, and passes their output on with a prefix', async () => {
        vi.mocked(spawn).mockImplementation(() => fakeProcess('ready\n', 0));

        const result = await runCommandInHarness(startDefinition, {}, { projectRoot: dir });

        expect(result.envelope).toMatchObject({
            status: 'ok',
            output: { processExitCode: 0, stopped: false },
        });
        expect(spawn).toHaveBeenCalledTimes(2);
        const texts = result.events.filter(event => event.type === 'output').map(event => event.text);
        expect(texts.map(text => String(text).replace(/\u001b\[[0-9;]*m/g, ''))).toEqual(
            expect.arrayContaining(['[server] ready\n', '[worker] ready\n']),
        );
    });

    it('passes the output of one target on unchanged', async () => {
        vi.mocked(spawn).mockImplementation(() => fakeProcess('ready\n', 0));

        const result = await runCommandInHarness(startDefinition, { target: 'server' }, { projectRoot: dir });

        expect(spawn).toHaveBeenCalledTimes(1);
        expect(vi.mocked(spawn).mock.calls[0][1]).toEqual(['./dist/index.js']);
        expect(result.events).toContainEqual(
            expect.objectContaining({ type: 'output', stream: 'stdout', text: 'ready\n' }),
        );
    });

    it('fails when a process ends with an error', async () => {
        vi.mocked(spawn).mockImplementation(() => fakeProcess('', 1));

        const result = await runCommandInHarness(startDefinition, { target: 'worker' }, { projectRoot: dir });

        expect(result.envelope).toMatchObject({
            status: 'failed',
            output: { processExitCode: 1, stopped: false },
        });
        expect(result.exitCode).toBe(1);
    });

    // A stopped run ended as it should, so it exits 0, as `vendure dev` does.
    it('ends with exit code 0 when the run is stopped', async () => {
        vi.mocked(spawn).mockImplementation(() => runningProcess());
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 20);

        const result = await runCommandInHarness(
            startDefinition,
            { target: 'server' },
            { projectRoot: dir, signal: controller.signal },
        );

        expect(result.envelope).toMatchObject({ status: 'ok', output: { stopped: true } });
        expect(result.exitCode).toBe(0);
    });

    it('names a missing entry file, and starts nothing', async () => {
        const result = await runCommandInHarness(
            startDefinition,
            { serverEntry: './build/server.js' },
            { projectRoot: dir },
        );

        expect(result.envelope.error).toMatchObject({
            code: 'start.start-failed',
            message: expect.stringContaining('Could not find ./build/server.js'),
        });
        expect(spawn).not.toHaveBeenCalled();
    });

    it('refuses a target it cannot start', async () => {
        const result = await runCommandInHarness(
            startDefinition,
            { target: 'dashboard' },
            { projectRoot: dir },
        );

        expect(result.envelope.error?.code).toBe(hostErrors.inputInvalid.code);
        expect(spawn).not.toHaveBeenCalled();
    });
});

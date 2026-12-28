import { ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import pc from 'picocolors';

import {
    forEachLine,
    getProcessPrefix,
    waitForChildProcesses,
    writePrefixedLines,
} from '../../shared/cli-process-utils.js';
import { withoutLocalTrustSecret } from '../../shared/local-trust-env.js';
import type { DevIo } from '../dev/dev.js';
import { resolveVendureProjectDirectory } from '../dev/dev.js';

export type StartTarget = 'all' | 'server' | 'worker';

interface StartProcessDefinition {
    target: Exclude<StartTarget, 'all'>;
    args: string[];
    requiredFile: string;
    color: (text: string) => string;
}

export interface StartOptions {
    serverEntry?: string;
    workerEntry?: string;
}

/** How a start run ended. */
export interface StartRunResult {
    exitCode: number;
    /** The run was stopped from outside, by `signal`, not by a process ending. */
    stopped: boolean;
    /** Why the run could not start its processes, such as a missing entry file. */
    startError?: string;
}

export interface RunStartOptions {
    io: Pick<DevIo, 'write' | 'error'>;
    /** Stops the processes with SIGINT when it aborts, as Ctrl+C does. */
    signal: AbortSignal;
    /** The directory the project is resolved from. */
    cwd: string;
}

/** Runs the compiled server and worker of a project until they end or the run is stopped. */
export async function runStart(
    target: StartTarget,
    options: StartOptions,
    { io, signal, cwd }: RunStartOptions,
): Promise<StartRunResult> {
    let children: ChildProcess[];
    try {
        const projectDir = resolveVendureProjectDirectory(cwd);
        const processes = getStartProcessesForTarget(target, getStartProcessDefinitions(options));
        const prefixOutput = processes.length > 1;

        validateProjectFiles(projectDir, processes);

        children = processes.map(processDefinition =>
            startProcess(projectDir, processDefinition, { prefixOutput, io }),
        );
    } catch (e: unknown) {
        return { exitCode: 1, stopped: false, startError: e instanceof Error ? e.message : String(e) };
    }
    let stopped = false;
    const exitCode = await waitForChildProcesses(children, {
        onError: error => io.error(error.message),
        onShutdownSignal: () => (stopped = true),
        signal,
    });
    return { exitCode, stopped };
}

export function getStartProcessDefinitions(
    options: StartOptions = {},
): Record<Exclude<StartTarget, 'all'>, StartProcessDefinition> {
    const serverEntry = options.serverEntry ?? './dist/index.js';
    const workerEntry = options.workerEntry ?? './dist/index-worker.js';

    return {
        server: {
            target: 'server',
            args: [serverEntry],
            requiredFile: serverEntry,
            color: pc.blue,
        },
        worker: {
            target: 'worker',
            args: [workerEntry],
            requiredFile: workerEntry,
            color: pc.cyan,
        },
    };
}

export function getStartProcessesForTarget(
    target: StartTarget,
    startProcessDefinitions: Record<Exclude<StartTarget, 'all'>, StartProcessDefinition>,
): StartProcessDefinition[] {
    if (target === 'all') {
        return [startProcessDefinitions.server, startProcessDefinitions.worker];
    }
    return [startProcessDefinitions[target]];
}

function startProcess(
    projectDir: string,
    processDefinition: StartProcessDefinition,
    options: { prefixOutput: boolean; io: RunStartOptions['io'] },
): ChildProcess {
    const child = spawn(process.execPath, processDefinition.args, {
        cwd: projectDir,
        env: {
            // Local trust is for `vendure dev` only, so a secret set in the shell never reaches a
            // server started by `vendure start`.
            ...withoutLocalTrustSecret(process.env),
            FORCE_COLOR: process.env.FORCE_COLOR ?? '1',
        },
        // The output goes through the command host, so that `--json` keeps stdout for the envelope.
        stdio: [options.prefixOutput ? 'ignore' : 'inherit', 'pipe', 'pipe'],
    });
    for (const stream of ['stdout', 'stderr'] as const) {
        const write = (text: string) => options.io.write(stream, text);
        if (options.prefixOutput) {
            const prefix = `${getProcessPrefix(processDefinition)} `;
            forEachLine(child[stream], line => writePrefixedLines({ write }, prefix, line));
        } else {
            child[stream]?.setEncoding('utf8');
            child[stream]?.on('data', write);
        }
    }
    return child;
}

function validateProjectFiles(projectDir: string, processes: StartProcessDefinition[]) {
    for (const processDefinition of processes) {
        assertFileExists(projectDir, processDefinition.requiredFile);
    }
}

function assertFileExists(projectDir: string, relativePath: string) {
    if (!existsSync(path.join(projectDir, relativePath))) {
        throw new Error(
            `Could not find ${relativePath}. Run this command after building your Vendure server project.`,
        );
    }
}

import { ChildProcess, spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import pc from 'picocolors';

import {
    forEachLine,
    getProcessPrefix,
    resolvePackageBin,
    signalToExitCode,
    writePrefixedLines,
} from '../../shared/cli-process-utils.js';
import {
    compilesWithTypeScript7,
    getBuildTypeScriptVersion,
    TYPESCRIPT_7_UPGRADE_GUIDE_URL,
} from '../../shared/project-typescript.js';
import {
    formatTsDiagnostics,
    getTsConfigProgramErrors,
    parseTsConfigFile,
    TSCONFIG_MIGRATION_HINT,
} from '../../shared/typescript-api.js';
import { resolveVendureProjectDirectory } from '../dev/dev.js';

export type BuildTarget = 'all' | 'server' | 'worker' | 'dashboard';

export interface BuildProcessDefinition {
    target: Exclude<BuildTarget, 'all'>;
    displayLabel?: string;
    prefixLabel?: string;
    tsconfig?: string;
    packageName: string;
    binName: string;
    args: string[];
    captureOutput: boolean;
    color: (text: string) => string;
}

interface RunningBuildProcess {
    child: ChildProcess;
    processDefinition: BuildProcessDefinition;
    prefixOutput: boolean;
    startedAt: number;
    output?: CapturedBuildOutput;
}

interface CapturedBuildOutput {
    stdout: string;
    stderr: string;
}

interface WaitForBuildProcessesOptions {
    io: BuildIo;
    progressRenderer?: BuildProgressRenderer;
    signal: AbortSignal;
    onShutdownSignal: () => void;
}

interface BuildProcessGroupsForTargetOptions {
    runDashboardFirst?: boolean;
}

interface BuildProgressRenderer {
    start(buildProcesses: RunningBuildProcess[]): void;
    complete(buildProcess: RunningBuildProcess): void;
    fail(buildProcess: RunningBuildProcess, message: string): void;
    stop(): void;
}

export interface BuildOptions {
    tsconfig?: string;
    workerTsconfig?: string;
    viteConfig?: string;
    clean?: boolean;
    progress?: boolean;
    verbose?: boolean;
    watch?: boolean;
}

/** Where a build run reports. `vendure build` passes the command context's output and notices. */
export interface BuildIo {
    /** Text from a build tool, a status line, or a frame of the progress display. */
    write(stream: 'stdout' | 'stderr', text: string): void;
    info(message: string): void;
    warn(message: string): void;
    /** A person watches the run at a terminal, so progress can be drawn in place. */
    interactive: boolean;
}

/** How a build run ended. */
export interface BuildRunResult {
    exitCode: number;
    /** The run was stopped from outside, such as a watch build stopped with Ctrl+C. */
    stopped: boolean;
    /** Why the run failed before a build tool started, such as an invalid tsconfig. */
    startError?: string;
}

export interface BuildTsConfigPaths {
    serverTsconfig: string;
    workerTsconfig: string;
}

const serverTsConfigCandidates = ['./tsconfig.server.json', './tsconfig.build.json', './tsconfig.json'];
const workerTsConfigCandidates = ['./tsconfig.worker.json', './tsconfig.build.json', './tsconfig.json'];

/** Builds the targets of a project, or watches and rebuilds them until the run is stopped. */
export async function runBuild(
    target: BuildTarget,
    options: BuildOptions,
    { io, signal, cwd }: { io: BuildIo; signal: AbortSignal; cwd: string },
): Promise<BuildRunResult> {
    let processGroups: BuildProcessDefinition[][];
    let projectDir: string;
    let useProgress: boolean;
    try {
        projectDir = resolveVendureProjectDirectory(cwd);
        const tsconfigs = resolveBuildTsConfigs(projectDir, options);

        const typescriptVersion = getBuildTypeScriptVersion(projectDir);
        if (!compilesWithTypeScript7(typescriptVersion)) {
            io.info(
                `Your project compiles with TypeScript ${String(typescriptVersion)}, so the TypeScript 7 ` +
                    `tsconfig checks are skipped. TypeScript 7 is recommended: ${TYPESCRIPT_7_UPGRADE_GUIDE_URL}`,
            );
        }
        for (const tsconfig of getBuildTsConfigsForTarget(target, tsconfigs)) {
            validateTsConfig(projectDir, tsconfig, typescriptVersion);
        }

        if (options.clean) {
            cleanBuildOutputs(projectDir, target, tsconfigs, io);
        }

        const buildProcessDefinitions = getBuildProcessDefinitions(options, tsconfigs);
        const safeBuildProcessDefinitions = disableDashboardEmptyOutDirForParallelWatchBuilds(
            target,
            options,
            buildProcessDefinitions,
        );
        useProgress = shouldUseProgress(options, io.interactive);
        processGroups = getBuildProcessGroupsForTarget(target, safeBuildProcessDefinitions, {
            runDashboardFirst: !options.watch,
        });
    } catch (e: unknown) {
        return { exitCode: 1, stopped: false, startError: e instanceof Error ? e.message : String(e) };
    }

    let stopped = false;
    for (const processes of processGroups) {
        if (signal.aborted) {
            return { exitCode: 0, stopped: true };
        }
        const prefixOutput = processes.length > 1;
        const progressRenderer =
            useProgress && shouldUseProgressRenderer(processes)
                ? createBuildProgressRenderer({
                      write: text => io.write('stdout', text),
                      isTTY: io.interactive,
                  })
                : undefined;

        let children: RunningBuildProcess[];
        try {
            children = processes.map(processDefinition =>
                startBuildProcess(projectDir, processDefinition, {
                    prefixOutput,
                    suppressStatus: progressRenderer != null,
                    io,
                }),
            );
        } catch (e: unknown) {
            progressRenderer?.stop();
            return { exitCode: 1, stopped, startError: e instanceof Error ? e.message : String(e) };
        }
        progressRenderer?.start(children);
        const exitCode = await waitForBuildProcesses(children, {
            io,
            progressRenderer,
            signal,
            onShutdownSignal: () => (stopped = true),
        });
        if (exitCode !== 0 || stopped) {
            return { exitCode, stopped };
        }
    }
    return { exitCode: 0, stopped };
}

export function getBuildProcessDefinitions(
    options: BuildOptions = {},
    tsconfigs: BuildTsConfigPaths = resolveBuildTsConfigs(process.cwd(), options),
): Record<Exclude<BuildTarget, 'all'>, BuildProcessDefinition> {
    const compilerPackageName = 'typescript';
    const compilerBinName = 'tsc';
    const dashboardArgs = ['build'];
    if (options.watch) {
        dashboardArgs.push('--watch');
    }
    if (options.viteConfig) {
        dashboardArgs.push('--config', options.viteConfig);
    }
    if (options.clean) {
        dashboardArgs.push('--emptyOutDir');
    }
    if (!options.verbose) {
        dashboardArgs.push('--logLevel', 'warn');
    }
    const compilerArgs = (tsconfig: string) => {
        const args = ['-p', tsconfig, '--noEmitOnError'];
        if (options.watch) {
            args.push('--watch');
        }
        return args;
    };

    return {
        server: {
            target: 'server',
            tsconfig: tsconfigs.serverTsconfig,
            packageName: compilerPackageName,
            binName: compilerBinName,
            args: compilerArgs(tsconfigs.serverTsconfig),
            captureOutput: !options.verbose && !options.watch,
            color: pc.blue,
        },
        worker: {
            target: 'worker',
            tsconfig: tsconfigs.workerTsconfig,
            packageName: compilerPackageName,
            binName: compilerBinName,
            args: compilerArgs(tsconfigs.workerTsconfig),
            captureOutput: !options.verbose && !options.watch,
            color: pc.cyan,
        },
        dashboard: {
            target: 'dashboard',
            packageName: 'vite',
            binName: 'vite',
            args: dashboardArgs,
            captureOutput: !options.verbose && !options.watch,
            color: pc.magenta,
        },
    };
}

export function getBuildProcessesForTarget(
    target: BuildTarget,
    buildProcessDefinitions: Record<Exclude<BuildTarget, 'all'>, BuildProcessDefinition>,
): BuildProcessDefinition[] {
    if (target === 'all') {
        if (buildProcessDefinitions.server.tsconfig !== buildProcessDefinitions.worker.tsconfig) {
            return [
                buildProcessDefinitions.server,
                buildProcessDefinitions.worker,
                buildProcessDefinitions.dashboard,
            ];
        }
        return [
            {
                ...buildProcessDefinitions.server,
                displayLabel: 'server and worker',
                prefixLabel: 'server/worker',
            },
            buildProcessDefinitions.dashboard,
        ];
    }
    return [buildProcessDefinitions[target]];
}

export function getBuildProcessGroupsForTarget(
    target: BuildTarget,
    buildProcessDefinitions: Record<Exclude<BuildTarget, 'all'>, BuildProcessDefinition>,
    options: BuildProcessGroupsForTargetOptions = {},
): BuildProcessDefinition[][] {
    const processes = getBuildProcessesForTarget(target, buildProcessDefinitions);
    if (target !== 'all' || options.runDashboardFirst === false) {
        return [processes];
    }

    const dashboardProcess = processes.find(processDefinition => processDefinition.target === 'dashboard');
    if (!dashboardProcess) {
        return [processes];
    }

    const serverProcesses = processes.filter(processDefinition => processDefinition.target !== 'dashboard');
    if (serverProcesses.length === 0) {
        return [[dashboardProcess]];
    }
    // Vite empties its outDir at build start, so run it before TypeScript can emit server files.
    return [[dashboardProcess], serverProcesses];
}

function disableDashboardEmptyOutDirForParallelWatchBuilds(
    target: BuildTarget,
    options: BuildOptions,
    buildProcessDefinitions: Record<Exclude<BuildTarget, 'all'>, BuildProcessDefinition>,
): Record<Exclude<BuildTarget, 'all'>, BuildProcessDefinition> {
    if (target !== 'all' || !options.watch) {
        return buildProcessDefinitions;
    }
    // Watch builds must run in parallel, so prevent Vite from emptying a shared outDir.
    return {
        ...buildProcessDefinitions,
        dashboard: {
            ...buildProcessDefinitions.dashboard,
            args: [...buildProcessDefinitions.dashboard.args, '--no-emptyOutDir'],
        },
    };
}

export function resolveBuildTsConfigs(projectDir: string, options: BuildOptions = {}): BuildTsConfigPaths {
    const serverTsconfig = options.tsconfig ?? discoverTsConfig(projectDir, serverTsConfigCandidates);
    const workerTsconfig =
        options.workerTsconfig ?? options.tsconfig ?? discoverTsConfig(projectDir, workerTsConfigCandidates);
    return { serverTsconfig, workerTsconfig };
}

export function getBuildTsConfigsForTarget(target: BuildTarget, tsconfigs: BuildTsConfigPaths): string[] {
    if (target === 'dashboard') {
        return [];
    }
    if (target === 'worker') {
        return [tsconfigs.workerTsconfig];
    }
    if (target === 'all') {
        return Array.from(new Set([tsconfigs.serverTsconfig, tsconfigs.workerTsconfig]));
    }
    return [tsconfigs.serverTsconfig];
}

/**
 * Whether the progress display can show the builds: only when the build tools' own output is held
 * back, since anything they print would be drawn over.
 */
export function shouldUseProgressRenderer(processes: BuildProcessDefinition[]): boolean {
    return processes.every(processDefinition => processDefinition.captureOutput);
}

export function getBuildCleanPathsForTarget(
    projectDir: string,
    target: BuildTarget,
    tsconfigs: BuildTsConfigPaths,
): string[] {
    const cleanPaths = getBuildTsConfigsForTarget(target, tsconfigs)
        .map(tsconfig => getTsConfigOutDir(projectDir, tsconfig))
        .filter((outDir): outDir is string => outDir != null);
    return Array.from(new Set(cleanPaths));
}

export function getTsConfigOutDir(projectDir: string, tsconfig: string): string | undefined {
    const parsed = parseTsConfig(projectDir, tsconfig);
    const outDir = parsed.options.outDir;
    if (!outDir) {
        return;
    }
    return path.isAbsolute(outDir) ? outDir : path.resolve(projectDir, outDir);
}

/**
 * Checks that the tsconfig file can be read. If the project compiles with TypeScript 7 or
 * newer, it also checks that the tsconfig does not use options which TypeScript 7 no longer
 * supports (e.g. `baseUrl`, `moduleResolution: "node"`, or an implicit `rootDir`), so that
 * the build fails early with a migration hint rather than once tsc has started.
 *
 * Projects that still compile with TypeScript 5.x or 6.x accept those options, so for them
 * the TypeScript 7 checks are skipped.
 *
 * @param typescriptVersion - the version of the TypeScript whose `tsc` the build runs.
 *   Defaults to the one resolved from the project directory.
 */
export function validateTsConfig(
    projectDir: string,
    tsconfig: string = './tsconfig.json',
    typescriptVersion: string | undefined = getBuildTypeScriptVersion(projectDir),
) {
    parseTsConfig(projectDir, tsconfig);
    if (!compilesWithTypeScript7(typescriptVersion)) {
        return;
    }
    const errors = getTsConfigProgramErrors(path.resolve(projectDir, tsconfig));
    if (errors.length) {
        throw new Error(
            `${tsconfig} is not compatible with TypeScript 7:\n\n${formatTsDiagnostics(errors)}\n` +
                TSCONFIG_MIGRATION_HINT,
        );
    }
}

function parseTsConfig(projectDir: string, tsconfig: string = './tsconfig.json') {
    const tsconfigPath = path.resolve(projectDir, tsconfig);
    if (!existsSync(tsconfigPath)) {
        throw new Error(`Could not find TypeScript config file: ${tsconfig}`);
    }
    return parseTsConfigFile(tsconfigPath);
}

function discoverTsConfig(projectDir: string, candidates: string[]): string {
    return candidates.find(candidate => existsSync(path.resolve(projectDir, candidate))) ?? './tsconfig.json';
}

function cleanBuildOutputs(
    projectDir: string,
    target: BuildTarget,
    tsconfigs: BuildTsConfigPaths,
    io: BuildIo,
) {
    const cleanPaths = getBuildCleanPathsForTarget(projectDir, target, tsconfigs);
    for (const cleanPath of cleanPaths) {
        assertSafeCleanPath(projectDir, cleanPath);
        rmSync(cleanPath, { recursive: true, force: true });
        io.info(`Cleaned ${path.relative(projectDir, cleanPath)}`);
    }
}

function assertSafeCleanPath(projectDir: string, cleanPath: string) {
    const relativePath = path.relative(projectDir, cleanPath);
    if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        throw new Error(`Refusing to clean output directory outside the project: ${cleanPath}`);
    }
}

function startBuildProcess(
    projectDir: string,
    processDefinition: BuildProcessDefinition,
    options: { prefixOutput: boolean; suppressStatus?: boolean; io: BuildIo },
): RunningBuildProcess {
    const { io } = options;
    const binPath = resolvePackageBin(processDefinition.packageName, processDefinition.binName, projectDir);
    const shouldPipeOutput = options.prefixOutput && !processDefinition.captureOutput;
    const buildLabel = getBuildProcessLabel(processDefinition);
    if (!options.suppressStatus) {
        writeBuildStatus(
            io,
            processDefinition,
            options.prefixOutput,
            `Building ${buildLabel} with ${processDefinition.binName}...`,
        );
    }
    const startedAt = Date.now();
    const output: CapturedBuildOutput | undefined = processDefinition.captureOutput
        ? { stdout: '', stderr: '' }
        : undefined;
    // The output goes through the command host, so that `--json` keeps stdout for the envelope.
    const child = spawn(process.execPath, [binPath, ...processDefinition.args], {
        cwd: projectDir,
        env: getChildProcessEnv(),
        stdio: [options.prefixOutput ? 'ignore' : 'inherit', 'pipe', 'pipe'],
    });
    for (const stream of ['stdout', 'stderr'] as const) {
        const write = (text: string) => io.write(stream, text);
        if (output) {
            captureBuildOutput(child[stream], stream, output);
        } else if (shouldPipeOutput) {
            const prefix = `${getProcessPrefix(processDefinition)} `;
            forEachLine(child[stream], line => writePrefixedLines({ write }, prefix, line));
        } else {
            child[stream]?.setEncoding('utf8');
            child[stream]?.on('data', write);
        }
    }
    return {
        child,
        processDefinition,
        prefixOutput: options.prefixOutput,
        startedAt,
        output,
    };
}

function waitForBuildProcesses(
    buildProcesses: RunningBuildProcess[],
    options: WaitForBuildProcessesOptions,
): Promise<number> {
    const { io } = options;
    if (buildProcesses.length === 0) {
        return Promise.resolve(0);
    }

    return new Promise(resolve => {
        let resolved = false;
        let shutdownRequested = false;
        let shutdownExitCode: number | undefined;
        let progressRendererStopped = false;
        let remainingChildren = buildProcesses.length;
        let firstNonZeroExitCode = 0;

        const cleanup = () => {
            options.signal.removeEventListener('abort', handleAbort);
        };
        const resolveOnce = (code: number) => {
            if (!resolved) {
                resolved = true;
                cleanup();
                resolve(code);
            }
        };
        const stopProgressRenderer = () => {
            if (!progressRendererStopped) {
                options.progressRenderer?.stop();
                progressRendererStopped = true;
            }
        };
        const stopChildren = (signal: NodeJS.Signals = 'SIGTERM', exitCode?: number) => {
            shutdownRequested = true;
            shutdownExitCode ??= exitCode;
            for (const { child } of buildProcesses) {
                if (!child.killed && child.exitCode === null) {
                    child.kill(signal);
                }
            }
        };
        // The command host aborts the run on SIGINT, on SIGTERM and on a cancel from `vendure mcp`.
        const handleAbort = () => {
            if (!shutdownRequested) {
                options.onShutdownSignal();
            }
            stopChildren('SIGINT', signalToExitCode('SIGINT'));
        };
        if (options.signal.aborted) {
            handleAbort();
        } else {
            options.signal.addEventListener('abort', handleAbort, { once: true });
        }

        for (const buildProcess of buildProcesses) {
            const { child, processDefinition, prefixOutput, startedAt, output } = buildProcess;
            child.once('error', error => {
                options.progressRenderer?.fail(buildProcess, error.message);
                stopProgressRenderer();
                if (!options.progressRenderer) {
                    writeBuildStatus(io, processDefinition, prefixOutput, error.message, 'stderr');
                }
                stopChildren('SIGTERM');
                resolveOnce(1);
            });
            child.once('close', (code, signal) => {
                remainingChildren--;
                const exitCode = code ?? signalToExitCode(signal) ?? 0;
                if (shutdownRequested) {
                    if (remainingChildren === 0) {
                        stopProgressRenderer();
                        resolveOnce(firstNonZeroExitCode || (shutdownExitCode ?? exitCode));
                    }
                    return;
                }
                if (exitCode !== 0) {
                    firstNonZeroExitCode = exitCode;
                    const message = `Failed to build ${getBuildProcessLabel(processDefinition)} after ${formatDuration(
                        startedAt,
                    )}.`;
                    options.progressRenderer?.fail(buildProcess, message);
                    stopProgressRenderer();
                    flushCapturedOutput(io, output, processDefinition, prefixOutput);
                    if (!options.progressRenderer) {
                        writeBuildStatus(io, processDefinition, prefixOutput, message, 'stderr');
                    }
                    stopChildren('SIGTERM');
                } else if (firstNonZeroExitCode === 0) {
                    const message = pc.green(
                        `Built ${getBuildProcessLabel(processDefinition)} successfully in ${formatDuration(
                            startedAt,
                        )}.`,
                    );
                    options.progressRenderer?.complete(buildProcess);
                    if (!options.progressRenderer) {
                        writeBuildStatus(io, processDefinition, prefixOutput, message);
                    }
                }
                if (remainingChildren === 0) {
                    stopProgressRenderer();
                    resolveOnce(firstNonZeroExitCode);
                }
            });
        }
    });
}

function getChildProcessEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    if (!env.NO_COLOR && !env.FORCE_COLOR) {
        env.FORCE_COLOR = '1';
    }
    return env;
}

/**
 * Whether to draw the progress display. It is drawn in place, so only for a person at a terminal,
 * and not for a watch build, whose tools keep printing.
 */
export function shouldUseProgress(
    options: Pick<BuildOptions, 'progress' | 'watch'>,
    interactive: boolean,
): boolean {
    return options.progress !== false && !options.watch && interactive;
}

function captureBuildOutput(
    stream: NodeJS.ReadableStream | null,
    streamName: keyof CapturedBuildOutput,
    output: CapturedBuildOutput,
) {
    stream?.on('data', data => {
        output[streamName] += data.toString();
    });
}

function flushCapturedOutput(
    io: BuildIo,
    output: CapturedBuildOutput | undefined,
    processDefinition: BuildProcessDefinition,
    prefixOutput: boolean,
) {
    if (!output) {
        return;
    }
    if (output.stdout.length) {
        writeCapturedOutput(output.stdout, text => io.write('stdout', text), processDefinition, prefixOutput);
    }
    if (output.stderr.length) {
        writeCapturedOutput(output.stderr, text => io.write('stderr', text), processDefinition, prefixOutput);
    }
}

function writeCapturedOutput(
    output: string,
    write: (text: string) => void,
    processDefinition: BuildProcessDefinition,
    prefixOutput: boolean,
) {
    if (!prefixOutput) {
        write(output);
        return;
    }

    const prefix = getProcessPrefix(processDefinition);
    for (const line of output.split(/\r?\n/)) {
        if (line.length) {
            write(`${prefix} ${line}\n`);
        }
    }
}

function writeBuildStatus(
    io: BuildIo,
    processDefinition: BuildProcessDefinition,
    prefixOutput: boolean,
    message: string,
    stream: 'stdout' | 'stderr' = 'stdout',
) {
    const prefix = getProcessPrefix(processDefinition);
    io.write(stream, prefixOutput ? `${prefix} ${message}\n` : `${message}\n`);
}

function getBuildProcessLabel(processDefinition: BuildProcessDefinition): string {
    return processDefinition.displayLabel ?? processDefinition.target;
}

function createBuildProgressRenderer(output: {
    write(text: string): void;
    isTTY: boolean;
}): BuildProgressRenderer {
    const frames = ['-', '\\', '|', '/'];
    const isInteractive = output.isTTY === true;
    const items = new Map<RunningBuildProcess, BuildProgressItem>();
    let frameIndex = 0;
    let interval: ReturnType<typeof setInterval> | undefined;
    let renderedLines = 0;
    let stopped = false;

    const render = () => {
        if (!isInteractive || stopped) {
            return;
        }
        const lines = Array.from(items.values()).map(item =>
            formatBuildProgressLine(item, frames[frameIndex % frames.length]),
        );
        frameIndex++;
        if (renderedLines > 0) {
            output.write(`\x1b[${renderedLines}A`);
        }
        for (const line of lines) {
            output.write(`\x1b[2K\r${line}\n`);
        }
        renderedLines = lines.length;
    };

    return {
        start(buildProcesses) {
            for (const buildProcess of buildProcesses) {
                items.set(buildProcess, {
                    buildProcess,
                    status: 'running',
                    startedAt: buildProcess.startedAt,
                });
            }
            if (isInteractive) {
                output.write('\x1b[?25l');
                render();
                interval = setInterval(render, 100);
            } else {
                for (const item of items.values()) {
                    output.write(`${formatBuildProgressStartLine(item)}\n`);
                }
            }
        },
        complete(buildProcess) {
            const item = items.get(buildProcess);
            if (item?.status !== 'running') {
                return;
            }
            item.status = 'success';
            item.finishedAt = Date.now();
            if (isInteractive) {
                render();
            } else {
                output.write(`${formatBuildProgressLine(item, '')}\n`);
            }
        },
        fail(buildProcess, message) {
            const item = items.get(buildProcess);
            if (!item) {
                return;
            }
            if (item.status === 'failure') {
                return;
            }
            item.status = 'failure';
            item.finishedAt = Date.now();
            item.message = message;
            if (isInteractive) {
                render();
            } else {
                output.write(`${formatBuildProgressLine(item, '')}\n`);
            }
        },
        stop() {
            if (stopped) {
                return;
            }
            stopped = true;
            if (interval) {
                clearInterval(interval);
            }
            if (isInteractive) {
                const lines = Array.from(items.values()).map(item => formatBuildProgressLine(item, ''));
                if (renderedLines > 0) {
                    output.write(`\x1b[${renderedLines}A`);
                }
                for (const line of lines) {
                    output.write(`\x1b[2K\r${line}\n`);
                }
                output.write('\x1b[?25h');
            }
        },
    };
}

interface BuildProgressItem {
    buildProcess: RunningBuildProcess;
    status: 'running' | 'success' | 'failure';
    startedAt: number;
    finishedAt?: number;
    message?: string;
}

function formatBuildProgressStartLine(item: BuildProgressItem): string {
    const { processDefinition } = item.buildProcess;
    return `${getProcessPrefix(processDefinition)} Building ${getBuildProcessLabel(
        processDefinition,
    )} with ${processDefinition.binName}...`;
}

function formatBuildProgressLine(item: BuildProgressItem, frame: string): string {
    const { processDefinition } = item.buildProcess;
    const label = getBuildProcessLabel(processDefinition);
    const elapsed = pc.dim(`(${formatDuration(item.startedAt, item.finishedAt)})`);
    const prefix = getProcessPrefix(processDefinition);

    if (item.status === 'success') {
        return `${prefix} ${pc.green('OK')} Built ${label} with ${processDefinition.binName} ${elapsed}`;
    }
    if (item.status === 'failure') {
        return `${prefix} ${pc.red('ERR')} Failed to build ${label} with ${processDefinition.binName} ${elapsed}`;
    }
    return `${prefix} ${frame} Building ${label} with ${processDefinition.binName} ${elapsed}`;
}

function formatDuration(startedAt: number, finishedAt: number = Date.now()): string {
    const duration = finishedAt - startedAt;
    if (duration < 1000) {
        return `${duration}ms`;
    }
    return `${(duration / 1000).toFixed(1)}s`;
}

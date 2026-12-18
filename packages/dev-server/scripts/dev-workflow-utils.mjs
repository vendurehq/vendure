import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RESTART_DEBOUNCE_MS = 200;
export const WATCHER_READINESS_TIMEOUT_MS = 120_000;
export const WATCHER_TIMEOUT_ENV = 'VENDURE_DEV_WATCH_TIMEOUT_SECONDS';

/**
 * Reads the watch-build idle limit from the environment. The limit counts seconds without
 * watcher output, not seconds since start. Unset or invalid values fall back to the default.
 */
export function resolveWatcherReadinessTimeoutMs(env = process.env) {
    const seconds = Number(env[WATCHER_TIMEOUT_ENV]);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : WATCHER_READINESS_TIMEOUT_MS;
}

export function resolvePackageBin(packageEntryUrl, packageName, binName) {
    let currentDirectory = path.dirname(fileURLToPath(packageEntryUrl));

    while (true) {
        const packageJsonPath = path.join(currentDirectory, 'package.json');
        if (existsSync(packageJsonPath)) {
            const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
            if (packageJson.name === packageName) {
                const binPath =
                    typeof packageJson.bin === 'string' ? packageJson.bin : packageJson.bin?.[binName];
                if (!binPath) {
                    throw new Error(`Package ${packageName} does not declare a "${binName}" executable`);
                }
                return path.resolve(currentDirectory, binPath);
            }
        }

        const parentDirectory = path.dirname(currentDirectory);
        if (parentDirectory === currentDirectory) {
            throw new Error(`Could not find package metadata for ${packageName}`);
        }
        currentDirectory = parentDirectory;
    }
}

export class RestartReadinessCoordinator {
    constructor({ updateStatus, now = () => new Date().toISOString() }) {
        this.updateStatus = updateStatus;
        this.now = now;
        this.pending = new Map();
        this.sequence = 0;
    }

    begin(label) {
        const token = ++this.sequence;
        this.pending.set(label, token);
        this.updateStatus({
            status: 'starting',
            readyAt: undefined,
        });
        return token;
    }

    async complete(label, token, waitUntilReady) {
        await waitUntilReady();
        if (this.pending.get(label) !== token) {
            return false;
        }

        this.pending.delete(label);
        if (this.pending.size === 0) {
            this.updateStatus({
                status: 'ready',
                readyAt: this.now(),
            });
        }
        return true;
    }
}

export class RestartableProcess {
    constructor({
        label,
        spawnProcess,
        onUnexpectedExit,
        shouldRestart = () => true,
        onRestarting = () => undefined,
        onRestarted = () => undefined,
        onRestartFailure = error => {
            throw error;
        },
        restartDebounceMs = RESTART_DEBOUNCE_MS,
    }) {
        this.label = label;
        this.spawnProcess = spawnProcess;
        this.onUnexpectedExit = onUnexpectedExit;
        this.shouldRestart = shouldRestart;
        this.onRestarting = onRestarting;
        this.onRestarted = onRestarted;
        this.onRestartFailure = onRestartFailure;
        this.restartDebounceMs = restartDebounceMs;
    }

    /**
     * The replacement starts on `close` of the old child, never on `exit`. `portless run` exits as
     * soon as it has signalled its app, while the app (`vendure dev`, which holds the project
     * state file) is still shutting down. The app inherits the child's pipes, so `close` comes
     * only after it has exited.
     */
    start({ restartToken } = {}) {
        const current = { child: undefined, closed: false, replacing: false, signalled: false };
        this.current = current;
        current.child = this.spawnProcess((code, signal) => {
            // Each child closes once. A second callback (spawn `error`, then `close`) and the close
            // of a child that is no longer current must not start or report anything.
            if (current.closed) {
                return;
            }
            current.closed = true;
            if (this.current !== current) {
                return;
            }
            if (current.replacing) {
                this.start({ restartToken: this.restartToken });
            } else {
                this.onUnexpectedExit(this.label, code, signal);
            }
        });

        if (restartToken !== undefined) {
            Promise.resolve(this.onRestarted(this.label, restartToken)).catch(this.onRestartFailure);
        }
    }

    restart() {
        clearTimeout(this.restartTimer);
        this.restartTimer = setTimeout(() => {
            if (!this.shouldRestart()) {
                return;
            }
            const current = this.current;
            const open = current && !current.closed;
            if (open && !current.replacing && hasExited(current.child)) {
                // The child exited on its own. Its close reports the unexpected exit.
                return;
            }
            const restartToken = this.onRestarting(this.label);
            this.restartToken = restartToken;
            if (!open) {
                this.start({ restartToken });
                return;
            }
            // A restart that is already waiting for this child's close only takes the newer token.
            current.replacing = true;
            signalOnce(current, 'SIGTERM');
        }, this.restartDebounceMs);
    }

    stop(signal = 'SIGTERM') {
        clearTimeout(this.restartTimer);
        const current = this.current;
        if (!current || current.closed) {
            return;
        }
        current.replacing = false;
        signalOnce(current, signal);
    }
}

/**
 * Signals a child at most once. `vendure dev` handles only its first SIGINT or SIGTERM, so a second
 * signal ends it without its graceful shutdown.
 */
function signalOnce(current, signal) {
    if (current.signalled || hasExited(current.child)) {
        return;
    }
    current.signalled = true;
    current.child.kill(signal);
}

function hasExited(child) {
    return child.exitCode !== null || child.signalCode !== null;
}

export function createWatcherBuildDetector({ onInitialBuild, onSuccessfulRebuild }) {
    let successfulBuildCount = 0;

    return line => {
        if (!line.includes('Found 0 errors. Watching for file changes.')) {
            return;
        }
        successfulBuildCount++;
        if (successfulBuildCount === 1) {
            onInitialBuild();
        } else {
            onSuccessfulRebuild();
        }
    };
}

export function createWatcherReadiness({
    label,
    onSuccessfulRebuild,
    timeoutMs = WATCHER_READINESS_TIMEOUT_MS,
    scheduleTimeout = setTimeout,
    cancelTimeout = clearTimeout,
}) {
    let ready = false;
    let resolveReady;
    let rejectReady;
    const readyPromise = new Promise((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
    });
    let readinessTimer;
    const armTimer = () => {
        cancelTimeout(readinessTimer);
        readinessTimer = scheduleTimeout(() => {
            rejectReady(
                new Error(
                    `${label} printed no TypeScript watch output for ${
                        timeoutMs / 1000
                    } seconds and has not reported a successful build. ` +
                        `Raise the limit with ${WATCHER_TIMEOUT_ENV}=<seconds> if the machine is busy.`,
                ),
            );
        }, timeoutMs);
    };
    armTimer();
    const detectBuild = createWatcherBuildDetector({
        onInitialBuild() {
            ready = true;
            cancelTimeout(readinessTimer);
            resolveReady();
        },
        onSuccessfulRebuild,
    });
    // Any watcher output means the build is still alive, so the idle timer starts over.
    const handleLine = line => {
        detectBuild(line);
        if (!ready) {
            armTimer();
        }
    };

    return {
        ready: readyPromise,
        handleLine,
        fail(error) {
            cancelTimeout(readinessTimer);
            if (!ready) {
                rejectReady(error);
            }
        },
        get isReady() {
            return ready;
        },
    };
}

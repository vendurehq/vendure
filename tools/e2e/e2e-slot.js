const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

/**
 * The number of slots.
 */
const SLOT_COUNT = 14;
/**
 * Slot 0 is for CI and for checkouts that do not know about slots yet. A local run leases one of
 * the slots from 1, so that it never clashes with a checkout on older code, which uses the ports
 * and database names of slot 0.
 */
const FIRST_LOCAL_SLOT = 1;
/**
 * The lease of slot n is a listening socket on 127.0.0.1, port LOCK_BASE_PORT + n. These ports
 * are above the fixed e2e port ranges of older code and below the ephemeral port range.
 */
const LOCK_BASE_PORT = 31200;
/**
 * The dashboard Playwright e2e tests of slot n use the ports DASHBOARD_BASE_PORT + 2n and + 2n + 1.
 * These ports are clear of the fixed e2e port ranges of older code (11000 to 16599 and 20000 to
 * 31199), of the Jaeger UI port (16686) of `docker-compose.yml` and of the ephemeral port range
 * from which the e2e test servers get their ports.
 */
const DASHBOARD_BASE_PORT = 19900;
const DEFAULT_SLOT_DIR = path.join(os.tmpdir(), 'vendure-e2e-slots');
const LOCK_TIMEOUT_MS = 30_000;
const WAIT_FOR_SLOT_MS = 15 * 60_000;
const WAIT_INTERVAL_MS = 2000;
/**
 * The env var that marks E2E_SLOT as leased by a parent process of this run, as opposed to set by
 * hand.
 */
const LEASED_ENV = 'E2E_SLOT_LEASED';
/**
 * The content of the slot file of a leased slot. Code from before leases (#6228) keeps a slot
 * whose file holds the path of an existing folder, so it never takes a leased slot.
 */
const leaseMarker = slotDir => slotDir;
/**
 * A string that only the leasing version of this file contains. A checkout whose copy of this file
 * contains it no longer uses the slot it claimed with older code.
 */
const LEASE_CODE_MARKER = 'vendure-e2e-slot-lease-v1';

/**
 * Returns the e2e slot of this run. The e2e tests derive their database names, Redis key prefixes
 * and dashboard Playwright ports from it, so that the e2e tests of several runs on one machine (for example
 * in several git worktrees, or several packages that Nx runs at once) never clash.
 *
 * The slot comes from `E2E_SLOT`, which `leaseE2eSlot()` sets in the top-level process of the run,
 * so that its workers and child processes all get the same slot. In GitHub Actions the slot is 0.
 *
 * @return {number}
 */
function getE2eSlot() {
    const slot = slotFromEnv(process.env);
    if (slot === undefined) {
        throw new Error(
            'No e2e slot is leased for this process. The e2e Vitest config (tools/e2e/vitest.config.mts) ' +
                'and the dashboard Playwright config lease one in their top-level process. ' +
                'Run the tests through them, or set E2E_SLOT.',
        );
    }
    return slot;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @return {number | undefined}
 */
function slotFromEnv(env) {
    if (env.E2E_SLOT !== undefined && env.E2E_SLOT !== '') {
        const slot = Number(env.E2E_SLOT);
        if (!Number.isInteger(slot) || slot < 0 || slot >= SLOT_COUNT) {
            throw new Error(
                `E2E_SLOT must be an integer from 0 to ${SLOT_COUNT - 1}, not "${env.E2E_SLOT}".`,
            );
        }
        return slot;
    }
    if (env.GITHUB_ACTIONS === 'true') {
        return 0;
    }
    return undefined;
}

/** @type {Promise<number> | undefined} */
let leasing;

/**
 * Leases an e2e slot for the run of this process, and sets `E2E_SLOT`, so that the workers and
 * child processes that this process starts afterwards get the same slot. Call it in the top-level
 * process of a run, before it starts any worker. The lease ends when the process exits, also when
 * it crashes, because the kernel closes the socket that holds it.
 *
 * - With `E2E_SLOT` set, or in GitHub Actions, there is no lease. A slot set by hand is held when
 *   it is free, so that no leased run gets it.
 * - Otherwise the process waits until a slot is free. The Redis keys of the slot are deleted,
 *   because they come from an earlier run, maybe of another checkout.
 *
 * @return {Promise<number>}
 */
function leaseE2eSlot() {
    if (!leasing) {
        leasing = leaseForProcess();
    }
    return leasing;
}

/** @return {Promise<number>} */
async function leaseForProcess() {
    const fromEnv = slotFromEnv(process.env);
    if (fromEnv !== undefined) {
        if (fromEnv !== 0 && process.env[LEASED_ENV] !== String(fromEnv)) {
            // Set by hand. Hold it if it is free, so that no leasing run gets it.
            if (await listenOnLockPort(LOCK_BASE_PORT, fromEnv)) {
                // The child processes of this run use the slot that this process holds.
                process.env[LEASED_ENV] = String(fromEnv);
            } else {
                // eslint-disable-next-line no-console
                console.warn(`E2E_SLOT=${fromEnv} is in use by another e2e run. The two runs may clash.`);
            }
        }
        return fromEnv;
    }
    const lease = await acquireSlot({ wait: true, onWait: logWaiting });
    process.env.E2E_SLOT = String(lease.slot);
    process.env[LEASED_ENV] = String(lease.slot);
    process.on('exit', () => lease.release());
    await clearRedisKeys(lease.slot);
    return lease.slot;
}

/** @param {string} inUse */
function logWaiting(inUse) {
    // eslint-disable-next-line no-console
    console.log(`All e2e slots are in use. Waiting for a free one.\n${inUse}`);
}

/**
 * @typedef {{ slot: number, release: () => void }} SlotLease
 * @typedef {{
 *     slotDir?: string,
 *     lockBasePort?: number,
 *     wait?: boolean,
 *     waitMs?: number,
 *     onWait?: (inUse: string) => void,
 * }} AcquireOptions
 */

/**
 * Leases a free slot. A slot is free when no process listens on its lock port, and no checkout on
 * code from before leases has claimed it (see `isOldClaimLive()`).
 *
 * @param {AcquireOptions} [options]
 * @return {Promise<SlotLease>}
 */
async function acquireSlot(options = {}) {
    const slotDir = options.slotDir ?? DEFAULT_SLOT_DIR;
    const lockBasePort = options.lockBasePort ?? LOCK_BASE_PORT;
    const deadline = Date.now() + (options.waitMs ?? WAIT_FOR_SLOT_MS);
    fs.mkdirSync(slotDir, { recursive: true });
    let warned = false;
    for (;;) {
        const lease = await tryAcquireSlot(slotDir, lockBasePort);
        if (lease) {
            return lease;
        }
        const inUse = describeSlots(slotDir);
        if (!options.wait || Date.now() > deadline) {
            throw new Error(
                `All e2e slots (${FIRST_LOCAL_SLOT} to ${SLOT_COUNT - 1}) are in use:\n${inUse}\n` +
                    'Wait for a run to end, or set E2E_SLOT.',
            );
        }
        if (!warned) {
            options.onWait?.(inUse);
            warned = true;
        }
        await new Promise(resolve => setTimeout(resolve, WAIT_INTERVAL_MS));
    }
}

/**
 * @param {string} slotDir
 * @param {number} lockBasePort
 * @return {Promise<SlotLease | undefined>}
 */
async function tryAcquireSlot(slotDir, lockBasePort) {
    for (let slot = FIRST_LOCAL_SLOT; slot < SLOT_COUNT; slot++) {
        const server = await listenOnLockPort(lockBasePort, slot);
        if (!server) {
            continue;
        }
        if (takeSlotFile(slotDir, slot)) {
            return {
                slot,
                release: () => {
                    releaseSlotFile(slotDir, slot);
                    server.close();
                },
            };
        }
        server.close();
    }
    return undefined;
}

/**
 * Listens on the lock port of `slot`. The kernel closes the socket when the process exits, so a
 * crashed run never keeps its slot. Child processes do not inherit the socket.
 *
 * @param {number} lockBasePort
 * @param {number} slot
 * @return {Promise<net.Server | undefined>} undefined when another process listens on the port.
 */
function listenOnLockPort(lockBasePort, slot) {
    return new Promise((resolve, reject) => {
        const server = net.createServer(socket => socket.destroy());
        server.once('error', (/** @type {NodeJS.ErrnoException} */ e) => {
            if (e.code === 'EADDRINUSE') {
                resolve(undefined);
            } else {
                reject(e);
            }
        });
        server.listen({ host: '127.0.0.1', port: lockBasePort + slot, exclusive: true }, () => {
            // The lease must not keep the process alive.
            server.unref();
            resolve(server);
        });
    });
}

/**
 * Marks `slot` as leased in its slot file, unless a checkout on code from before leases has
 * claimed it. The caller holds the lock port of the slot, so no other leasing run uses the slot.
 * Code from before leases takes the lock of `slotDir` when it changes slot files, so this does too.
 *
 * @param {string} slotDir
 * @param {number} slot
 * @return {boolean} false when an older checkout has claimed the slot.
 */
function takeSlotFile(slotDir, slot) {
    return withLock(slotDir, () => {
        const file = path.join(slotDir, String(slot));
        const owner = readFile(file);
        if (owner === leaseMarker(slotDir)) {
            // Left behind by a run that crashed.
            return true;
        }
        if (owner !== undefined && isOldClaimLive(owner)) {
            return false;
        }
        writeFileAtomically(file, leaseMarker(slotDir));
        return true;
    });
}

/**
 * @param {string} slotDir
 * @param {number} slot
 */
function releaseSlotFile(slotDir, slot) {
    try {
        withLock(slotDir, () => {
            const file = path.join(slotDir, String(slot));
            if (readFile(file) === leaseMarker(slotDir)) {
                fs.rmSync(file, { force: true });
            }
        });
    } catch (e) {
        // A slot file left behind is taken again by the next leasing run.
    }
}

/**
 * Code from before leases claims a slot for a checkout and keeps it until the checkout folder is
 * deleted. Its slot file holds the path of the checkout. That claim is still live when the folder
 * exists and its code still claims slots that way. The checkout can have newer code since its
 * claim. Checkouts on current code keep this file at `tools/e2e/e2e-slot.js`. Checkouts on older
 * code keep it at `e2e-common/e2e-slot.js`. Read both.
 *
 * @param {string} owner
 * @return {boolean}
 */
function isOldClaimLive(owner) {
    if (!fs.existsSync(owner)) {
        return false;
    }
    const ownerCode =
        readFile(path.join(owner, 'tools', 'e2e', 'e2e-slot.js')) ??
        readFile(path.join(owner, 'e2e-common', 'e2e-slot.js'));
    return ownerCode === undefined || !ownerCode.includes(LEASE_CODE_MARKER);
}

/**
 * @param {string} slotDir
 * @return {string}
 */
function describeSlots(slotDir) {
    const lines = [];
    for (let slot = FIRST_LOCAL_SLOT; slot < SLOT_COUNT; slot++) {
        const owner = readFile(path.join(slotDir, String(slot)));
        if (owner === undefined || owner === leaseMarker(slotDir)) {
            lines.push(`  ${slot}: an e2e run`);
        } else {
            lines.push(`  ${slot}: claimed by ${owner}, which runs code from before e2e slot leases`);
        }
    }
    return lines.join('\n');
}

/**
 * Deletes the Redis keys of `slot` (the keys that start with `s<slot>-`, see `withE2eSlot()`) on
 * the local Redis server, when there is one.
 *
 * @param {number} slot
 * @param {{ host?: string, port?: number }} [options]
 * @return {Promise<number>} The number of deleted keys.
 */
function clearRedisKeys(slot, options = {}) {
    const script =
        "local cursor = '0' local n = 0 repeat " +
        "local r = redis.call('SCAN', cursor, 'MATCH', ARGV[1], 'COUNT', 1000) cursor = r[1] " +
        "for _, key in ipairs(r[2]) do redis.call('UNLINK', key) n = n + 1 end " +
        "until cursor == '0' return n";
    const args = ['EVAL', script, '0', `${withE2eSlot('', slot)}*`];
    const command = `*${args.length}\r\n${args.map(arg => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join('')}`;
    return new Promise(resolve => {
        const socket = net.connect({ host: options.host ?? '127.0.0.1', port: options.port ?? 6379 });
        let reply = '';
        const done = (/** @type {number} */ count) => {
            socket.destroy();
            resolve(count);
        };
        socket.setTimeout(2000, () => done(0));
        socket.on('error', () => done(0));
        socket.on('connect', () => socket.write(command));
        socket.on('data', data => {
            reply += data.toString();
            if (reply.endsWith('\r\n')) {
                done(reply.startsWith(':') ? Number(reply.slice(1, -2)) : 0);
            }
        });
    });
}

/**
 * @param {string} file
 * @return {string | undefined} undefined when the file is missing.
 */
function readFile(file) {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (e) {
        return undefined;
    }
}

/**
 * @param {string} file
 * @param {string} content
 */
function writeFileAtomically(file, content) {
    const tempFile = uniqueName(file);
    fs.writeFileSync(tempFile, content);
    fs.renameSync(tempFile, file);
}

/**
 * Creates `file` with `content`, unless it exists. The content goes to a temporary file first,
 * which is then linked to `file`, so that a reader never sees `file` without its content, and
 * `link()` fails when `file` exists.
 *
 * @param {string} file
 * @param {string} content
 * @return {boolean} false when the file exists.
 */
function createFileExclusively(file, content) {
    const tempFile = uniqueName(file);
    fs.writeFileSync(tempFile, content);
    try {
        fs.linkSync(tempFile, file);
        return true;
    } catch (e) {
        if (/** @type {NodeJS.ErrnoException} */ (e).code === 'EEXIST') {
            return false;
        }
        throw e;
    } finally {
        fs.rmSync(tempFile, { force: true });
    }
}

/**
 * A name next to `file` that no other process or thread uses.
 *
 * @param {string} file
 * @return {string}
 */
function uniqueName(file) {
    const random = Math.random().toString(36).slice(2);
    return path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${random}.tmp`);
}

/**
 * Runs `fn` while it holds the lock of `slotDir`, which code from before leases also takes when it
 * claims a slot. The lock file holds the pid of its holder, and is held only while slot files
 * change. A lock whose holder has exited is removed.
 *
 * @template T
 * @param {string} slotDir
 * @param {() => T} fn
 * @return {T}
 */
function withLock(slotDir, fn) {
    const lockFile = path.join(slotDir, '.lock');
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    while (!createFileExclusively(lockFile, String(process.pid))) {
        const holder = readPid(lockFile);
        if (holder !== undefined && !isRunning(holder)) {
            removeStaleLock(lockFile, holder);
            continue;
        }
        if (Date.now() > deadline) {
            throw new Error(`Timed out waiting for the e2e slot lock ${lockFile} (held by pid ${holder}).`);
        }
        sleep(10 + Math.random() * 20);
    }
    try {
        return fn();
    } finally {
        fs.rmSync(lockFile, { force: true });
    }
}

/**
 * Removes the lock of an exited holder. Another process may have removed that lock and taken a new
 * one since this process read the pid, so the lock is first moved aside, and put back when it turns
 * out to be the new one.
 *
 * @param {string} lockFile
 * @param {number} deadHolder
 */
function removeStaleLock(lockFile, deadHolder) {
    const aside = uniqueName(lockFile);
    try {
        fs.renameSync(lockFile, aside);
    } catch (e) {
        // Removed by another process
        return;
    }
    if (readPid(aside) !== deadHolder) {
        try {
            fs.linkSync(aside, lockFile);
        } catch (e) {
            // A third process took the lock in the meantime.
        }
    }
    fs.rmSync(aside, { force: true });
}

/**
 * @param {string} file
 * @return {number | undefined} undefined when the file is missing.
 */
function readPid(file) {
    const pid = Number(readFile(file));
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

/**
 * @param {number} pid
 * @return {boolean}
 */
function isRunning(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
    }
}

/** @param {number} ms */
function sleep(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Returns `name` with the slot in front, for names that the e2e tests of several runs share, such
 * as Redis key prefixes. Slot 0 keeps the name as it is.
 *
 * @param {string} name
 * @param {number} [slot]
 * @return {string}
 */
function withE2eSlot(name, slot = getE2eSlot()) {
    return slot === 0 ? name : `s${slot}-${name}`;
}

/**
 * Returns the ports of the dashboard Playwright e2e tests in a slot. Playwright needs them when it
 * loads its config, before any server starts, so they are fixed per slot. The e2e test servers of
 * all other e2e tests listen on port 0 and get a free port from the operating system.
 *
 * @param {number} slot
 * @return {{ vendurePort: number, vitePort: number }}
 */
function getDashboardE2ePorts(slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= SLOT_COUNT) {
        throw new Error(`The e2e slot must be an integer from 0 to ${SLOT_COUNT - 1}, not ${slot}.`);
    }
    const vendurePort = DASHBOARD_BASE_PORT + slot * 2;
    return { vendurePort, vitePort: vendurePort + 1 };
}

module.exports = {
    SLOT_COUNT,
    FIRST_LOCAL_SLOT,
    LOCK_BASE_PORT,
    LEASE_CODE_MARKER,
    getE2eSlot,
    leaseE2eSlot,
    acquireSlot,
    clearRedisKeys,
    withE2eSlot,
    getDashboardE2ePorts,
};

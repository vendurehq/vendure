const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * The number of slots. The port ranges in `e2e-ports.js` have room for exactly this many.
 */
const SLOT_COUNT = 14;
/**
 * Slot 0 is for CI and for checkouts that do not know about slots yet. A local checkout claims
 * one of the slots from 1, so that it never clashes with a checkout on older code, which uses
 * the ports and database names of slot 0.
 */
const FIRST_LOCAL_SLOT = 1;
const DEFAULT_SLOT_DIR = path.join(os.tmpdir(), 'vendure-e2e-slots');
const CHECKOUT_ROOT = fs.realpathSync(path.join(__dirname, '..'));
const LOCK_TIMEOUT_MS = 30_000;

/** @type {number | undefined} */
let cachedSlot;

/**
 * Returns the e2e slot of this checkout. The e2e tests derive their server ports, database names
 * and Redis key prefixes from it, so that the e2e tests of several checkouts (for example git
 * worktrees) on one machine can run at the same time.
 *
 * - With `E2E_SLOT` set, the slot is that value.
 * - In GitHub Actions the slot is 0.
 * - Otherwise the checkout claims a slot in `os.tmpdir()/vendure-e2e-slots` on its first e2e run,
 *   and keeps it on later runs. A slot whose checkout no longer exists is free again.
 *
 * @return {number}
 */
function getE2eSlot() {
    if (cachedSlot === undefined) {
        cachedSlot = resolveSlot(process.env, DEFAULT_SLOT_DIR, CHECKOUT_ROOT);
    }
    return cachedSlot;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {string} slotDir
 * @param {string} checkoutRoot
 * @return {number}
 */
function resolveSlot(env, slotDir, checkoutRoot) {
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
    return claimSlot(slotDir, checkoutRoot);
}

/**
 * Claims a slot for `checkoutRoot`, or returns the slot it already has.
 *
 * Each claimed slot is a file named after the slot number, which holds the path of its checkout.
 * A slot file is created with `link()`, which fails when the file exists, so two checkouts never
 * get the same slot. A lock makes the claim and the reclaim of stale slots one step, so that
 * concurrent first runs of one checkout (Nx runs several packages at once, and each Vitest worker
 * asks for the slot) all get the same slot.
 *
 * @param {string} slotDir
 * @param {string} checkoutRoot
 * @return {number}
 */
function claimSlot(slotDir, checkoutRoot) {
    fs.mkdirSync(slotDir, { recursive: true });
    const existing = findSlotOf(slotDir, checkoutRoot);
    if (existing !== undefined) {
        return existing;
    }
    return withLock(slotDir, () => {
        const claimed = findSlotOf(slotDir, checkoutRoot);
        if (claimed !== undefined) {
            return claimed;
        }
        const owners = readSlots(slotDir);
        for (let slot = FIRST_LOCAL_SLOT; slot < SLOT_COUNT; slot++) {
            const owner = owners.get(slot);
            if (owner !== undefined && fs.existsSync(owner)) {
                continue;
            }
            if (owner !== undefined) {
                // The checkout of this slot was deleted.
                fs.rmSync(path.join(slotDir, String(slot)), { force: true });
            }
            if (createSlotFile(slotDir, slot, checkoutRoot)) {
                return slot;
            }
        }
        const inUse = [...readSlots(slotDir)].map(([slot, owner]) => `  ${slot}: ${owner}`).join('\n');
        throw new Error(
            `All e2e slots (${FIRST_LOCAL_SLOT} to ${SLOT_COUNT - 1}) are in use:\n${inUse}\n` +
                `Delete the file of a slot in ${slotDir} whose checkout you no longer use, or set E2E_SLOT.`,
        );
    });
}

/**
 * @param {string} slotDir
 * @param {string} checkoutRoot
 * @return {number | undefined}
 */
function findSlotOf(slotDir, checkoutRoot) {
    for (const [slot, owner] of readSlots(slotDir)) {
        if (owner === checkoutRoot) {
            return slot;
        }
    }
    return undefined;
}

/**
 * @param {string} slotDir
 * @return {Map<number, string>} The checkout of each claimed slot, by slot, in slot order.
 */
function readSlots(slotDir) {
    /** @type {Map<number, string>} */
    const slots = new Map();
    const names = fs
        .readdirSync(slotDir)
        .filter(name => /^\d+$/.test(name))
        .sort((a, b) => Number(a) - Number(b));
    for (const name of names) {
        try {
            slots.set(Number(name), fs.readFileSync(path.join(slotDir, name), 'utf8'));
        } catch (e) {
            // Deleted since readdir
        }
    }
    return slots;
}

/**
 * @param {string} slotDir
 * @param {number} slot
 * @param {string} checkoutRoot
 * @return {boolean} false when the slot file exists.
 */
function createSlotFile(slotDir, slot, checkoutRoot) {
    return createFileExclusively(path.join(slotDir, String(slot)), checkoutRoot);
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
 * A name next to `file` that no other process or thread uses. Vitest workers can be threads of one
 * process, so the pid alone is not enough.
 *
 * @param {string} file
 * @return {string}
 */
function uniqueName(file) {
    const random = Math.random().toString(36).slice(2);
    return path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${random}.tmp`);
}

/**
 * Runs `fn` while it holds the lock of `slotDir`. The lock file holds the pid of its holder. A lock
 * whose holder has exited is removed.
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
    try {
        const pid = Number(fs.readFileSync(file, 'utf8'));
        return Number.isInteger(pid) && pid > 0 ? pid : undefined;
    } catch (e) {
        return undefined;
    }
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
 * Returns `name` with the slot in front, for names that the e2e tests of several checkouts share,
 * such as Redis key prefixes. Slot 0 keeps the name as it is.
 *
 * @param {string} name
 * @param {number} [slot]
 * @return {string}
 */
function withE2eSlot(name, slot = getE2eSlot()) {
    return slot === 0 ? name : `s${slot}-${name}`;
}

module.exports = { SLOT_COUNT, FIRST_LOCAL_SLOT, getE2eSlot, resolveSlot, claimSlot, withE2eSlot };

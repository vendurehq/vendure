const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
    acquireSlot,
    clearRedisKeys,
    FIRST_LOCAL_SLOT,
    getDashboardE2ePorts,
    getE2eSlot,
    LEASE_CODE_MARKER,
    LOCK_BASE_PORT,
    SLOT_COUNT,
    withE2eSlot,
} = require('./e2e-slot');

const SLOT_MODULE = path.join(__dirname, 'e2e-slot.js');
const LOCAL_SLOTS = SLOT_COUNT - FIRST_LOCAL_SLOT;
/**
 * Each test uses its own lock ports, clear of the lock ports of real e2e runs (31201 to 31213),
 * so that the tests can run while e2e tests run.
 */
let nextLockBasePort = 31300;
function lockBasePort() {
    const port = nextLockBasePort;
    nextLockBasePort += SLOT_COUNT;
    return port;
}

function tempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A folder which stands for a checkout on code from before leases. */
function createOldCheckout() {
    const checkout = tempDir('vendure-e2e-slot-checkout-');
    fs.mkdirSync(path.join(checkout, 'e2e-common'));
    fs.writeFileSync(path.join(checkout, 'e2e-common', 'e2e-slot.js'), 'function claimSlot() {}');
    return checkout;
}

/**
 * Starts a child process which leases a slot, prints it, and holds the lease until it is killed
 * or its stdin closes.
 */
function leaseInChild(slotDir, basePort, startAt = 0, env = {}) {
    const script = `
        const { acquireSlot } = require(${JSON.stringify(SLOT_MODULE)});
        while (Date.now() < ${startAt}) {}
        acquireSlot({ slotDir: ${JSON.stringify(slotDir)}, lockBasePort: ${basePort} }).then(lease => {
            process.on('exit', () => lease.release());
            process.stdout.write(String(lease.slot) + '\\n');
            process.stdin.on('end', () => process.exit(0));
            process.stdin.resume();
        }, e => {
            process.stderr.write(e.message);
            process.exit(1);
        });
    `;
    const child = spawn(process.execPath, ['-e', script], {
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    const slot = new Promise((resolve, reject) => {
        let out = '';
        let err = '';
        child.stdout.on('data', data => {
            out += data;
            if (out.endsWith('\n')) {
                resolve(Number(out));
            }
        });
        child.stderr.on('data', data => (err += data));
        child.on('exit', code => reject(new Error(`exited with ${code}: ${err}`)));
    });
    const exited = new Promise(resolve => child.on('exit', resolve));
    return { child, slot, exited };
}

test('concurrent leases never get the same slot', async () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const basePort = lockBasePort();
    const startAt = Date.now() + 1500;
    const children = Array.from({ length: LOCAL_SLOTS }, () => leaseInChild(slotDir, basePort, startAt));
    try {
        const slots = await Promise.all(children.map(c => c.slot));
        assert.equal(new Set(slots).size, LOCAL_SLOTS);
        for (const slot of slots) {
            assert.ok(slot >= FIRST_LOCAL_SLOT && slot < SLOT_COUNT, `slot ${slot}`);
            assert.equal(fs.readFileSync(path.join(slotDir, String(slot)), 'utf8'), slotDir);
        }
        await assert.rejects(acquireSlot({ slotDir, lockBasePort: basePort }), /All e2e slots \(1 to 13\)/);
    } finally {
        children.forEach(c => c.child.kill());
        await Promise.all(children.map(c => c.exited));
    }
});

test('a released slot is free again, and its slot file is removed', async () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const basePort = lockBasePort();
    const a = await acquireSlot({ slotDir, lockBasePort: basePort });
    const b = await acquireSlot({ slotDir, lockBasePort: basePort });
    assert.deepEqual([a.slot, b.slot], [1, 2]);
    a.release();
    assert.equal(fs.existsSync(path.join(slotDir, '1')), false);
    const c = await acquireSlot({ slotDir, lockBasePort: basePort });
    assert.equal(c.slot, 1);
    b.release();
    c.release();
});

test('a run that ends frees its slot', async () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const basePort = lockBasePort();
    const run = leaseInChild(slotDir, basePort);
    assert.equal(await run.slot, 1);
    run.child.stdin.end();
    await run.exited;
    assert.equal(fs.existsSync(path.join(slotDir, '1')), false);
    const next = await acquireSlot({ slotDir, lockBasePort: basePort });
    assert.equal(next.slot, 1);
    next.release();
});

test('a crashed run frees its slot', async () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const basePort = lockBasePort();
    const run = leaseInChild(slotDir, basePort);
    assert.equal(await run.slot, 1);
    run.child.kill('SIGKILL');
    await run.exited;
    // The slot file stays behind, but the kernel has closed the lock socket.
    assert.equal(fs.readFileSync(path.join(slotDir, '1'), 'utf8'), slotDir);
    const next = await acquireSlot({ slotDir, lockBasePort: basePort });
    assert.equal(next.slot, 1);
    next.release();
});

test('a slot whose lock port another process listens on is skipped', async () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const basePort = lockBasePort();
    const other = net.createServer();
    await new Promise(resolve => other.listen(basePort + 1, '127.0.0.1', resolve));
    try {
        const lease = await acquireSlot({ slotDir, lockBasePort: basePort });
        assert.equal(lease.slot, 2);
        lease.release();
    } finally {
        other.close();
    }
});

test('waits for a free slot when all are in use', async () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const basePort = lockBasePort();
    const leases = [];
    for (let i = 0; i < LOCAL_SLOTS; i++) {
        leases.push(await acquireSlot({ slotDir, lockBasePort: basePort }));
    }
    let waited = '';
    const waiting = acquireSlot({ slotDir, lockBasePort: basePort, wait: true, onWait: s => (waited = s) });
    setTimeout(() => leases[4].release(), 200);
    assert.equal((await waiting).slot, leases[4].slot);
    assert.match(waited, / 5: an e2e run/);
    leases.forEach(lease => lease.release());
});

test('keeps the slots that checkouts on older code claimed, and takes the stale ones', async () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const basePort = lockBasePort();
    const live = createOldCheckout();
    const deleted = createOldCheckout();
    const updated = createOldCheckout();
    const moved = createOldCheckout();
    fs.writeFileSync(path.join(slotDir, '1'), live);
    fs.writeFileSync(path.join(slotDir, '2'), deleted);
    fs.writeFileSync(path.join(slotDir, '3'), updated);
    fs.writeFileSync(path.join(slotDir, '4'), moved);
    fs.rmSync(deleted, { recursive: true });
    // This checkout now runs the leasing code, so it no longer uses its old claim.
    fs.writeFileSync(path.join(updated, 'e2e-common', 'e2e-slot.js'), `// ${LEASE_CODE_MARKER}`);
    // This checkout runs the leasing code from its new folder `tools/e2e`.
    fs.rmSync(path.join(moved, 'e2e-common'), { recursive: true });
    fs.mkdirSync(path.join(moved, 'tools', 'e2e'), { recursive: true });
    fs.writeFileSync(path.join(moved, 'tools', 'e2e', 'e2e-slot.js'), `// ${LEASE_CODE_MARKER}`);

    const a = await acquireSlot({ slotDir, lockBasePort: basePort });
    const b = await acquireSlot({ slotDir, lockBasePort: basePort });
    const c = await acquireSlot({ slotDir, lockBasePort: basePort });
    const d = await acquireSlot({ slotDir, lockBasePort: basePort });
    assert.deepEqual([a.slot, b.slot, c.slot, d.slot], [2, 3, 4, 5]);
    assert.equal(fs.readFileSync(path.join(slotDir, '1'), 'utf8'), live);
    // Code from before leases keeps a slot whose file holds an existing path.
    assert.ok(fs.existsSync(fs.readFileSync(path.join(slotDir, '2'), 'utf8')));
    [a, b, c, d].forEach(lease => lease.release());
    assert.equal(fs.readFileSync(path.join(slotDir, '1'), 'utf8'), live);
});

test('getE2eSlot() reads E2E_SLOT, and is 0 in GitHub Actions', () => {
    const env = process.env;
    try {
        process.env = { ...env, E2E_SLOT: '5', GITHUB_ACTIONS: '' };
        assert.equal(getE2eSlot(), 5);
        process.env = { ...env, E2E_SLOT: '0', GITHUB_ACTIONS: 'true' };
        assert.equal(getE2eSlot(), 0);
        process.env = { ...env, E2E_SLOT: '', GITHUB_ACTIONS: 'true' };
        assert.equal(getE2eSlot(), 0);
        process.env = { ...env, E2E_SLOT: '14' };
        assert.throws(() => getE2eSlot(), /from 0 to 13/);
        process.env = { ...env, E2E_SLOT: 'x' };
        assert.throws(() => getE2eSlot(), /from 0 to 13/);
        process.env = { ...env, E2E_SLOT: '', GITHUB_ACTIONS: '', CI: 'true' };
        assert.throws(() => getE2eSlot(), /No e2e slot is leased/);
    } finally {
        process.env = env;
    }
});

/** Runs leaseE2eSlot() in a child, and returns the slot and E2E_SLOT that a grandchild sees. */
function leaseE2eSlotInChild(env) {
    const script = `
        const { execFileSync } = require('node:child_process');
        require(${JSON.stringify(SLOT_MODULE)}).leaseE2eSlot().then(slot => {
            const inChild = execFileSync(process.execPath, ['-p', 'process.env.E2E_SLOT']).toString().trim();
            process.stdout.write(JSON.stringify({ slot, inChild }));
        });
    `;
    return new Promise((resolve, reject) => {
        execFile(
            process.execPath,
            ['-e', script],
            { env: { ...process.env, ...env } },
            (e, stdout, stderr) => (e ? reject(new Error(stderr || e.message)) : resolve(JSON.parse(stdout))),
        );
    });
}

test('leaseE2eSlot() passes the slot to child processes, and E2E_SLOT overrides it', async () => {
    const local = { E2E_SLOT: '', E2E_SLOT_LEASED: '', GITHUB_ACTIONS: '' };
    const leased = await leaseE2eSlotInChild(local);
    assert.ok(leased.slot >= FIRST_LOCAL_SLOT && leased.slot < SLOT_COUNT);
    assert.equal(leased.inChild, String(leased.slot));
    assert.deepEqual(await leaseE2eSlotInChild({ ...local, E2E_SLOT: '9' }), { slot: 9, inChild: '9' });
    assert.deepEqual(await leaseE2eSlotInChild({ ...local, GITHUB_ACTIONS: 'true' }), {
        slot: 0,
        inChild: '',
    });
});

test('the children of a run with E2E_SLOT set by hand use its slot without a warning', async () => {
    const script = `
        const { spawnSync } = require('node:child_process');
        const slotModule = ${JSON.stringify(SLOT_MODULE)};
        require(slotModule).leaseE2eSlot().then(() => {
            const child = \`require(\${JSON.stringify(slotModule)}).leaseE2eSlot().then(s => process.stdout.write(String(s)))\`;
            const result = spawnSync(process.execPath, ['-e', child]);
            process.stdout.write(JSON.stringify({ slot: result.stdout.toString(), stderr: result.stderr.toString() }));
        });
    `;
    const result = await new Promise((resolve, reject) => {
        execFile(
            process.execPath,
            ['-e', script],
            { env: { ...process.env, E2E_SLOT: '12', E2E_SLOT_LEASED: '', GITHUB_ACTIONS: '' } },
            (e, stdout, stderr) => (e ? reject(new Error(stderr || e.message)) : resolve(JSON.parse(stdout))),
        );
    });
    // The parent may warn, when a real e2e run holds slot 12. Its child must not.
    assert.deepEqual(result, { slot: '12', stderr: '' });
});

test('clearRedisKeys() deletes the keys of the slot only', async t => {
    const port = Number(process.env.E2E_REDIS_PORT || 6379);
    const probe = await new Promise(resolve => {
        const socket = net.connect({ host: '127.0.0.1', port }, () => resolve(socket));
        socket.on('error', () => resolve(undefined));
    });
    if (!probe) {
        t.skip('no Redis server on port ' + port);
        return;
    }
    const send = (...args) =>
        new Promise(resolve => {
            probe.once('data', data => resolve(data.toString()));
            probe.write(
                `*${args.length}\r\n${args.map(a => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join('')}`,
            );
        });
    try {
        // Outside the slot range, so that no e2e run uses these keys.
        const slot = 99;
        const other = 'e2e-slot-test-' + Math.random().toString(36).slice(2);
        await send('SET', withE2eSlot(`${other}:a`, slot), '1');
        await send('SET', withE2eSlot(`${other}:b`, slot), '1');
        await send('SET', withE2eSlot(`${other}:a`, 1), '1');
        assert.equal(await clearRedisKeys(slot, { port }), 2);
        assert.equal(await send('EXISTS', withE2eSlot(`${other}:a`, slot)), ':0\r\n');
        assert.equal(await send('EXISTS', withE2eSlot(`${other}:a`, 1)), ':1\r\n');
        await send('DEL', withE2eSlot(`${other}:a`, 1));
    } finally {
        probe.destroy();
    }
});

test('withE2eSlot() keeps names in slot 0 and puts the slot in front otherwise', () => {
    assert.equal(withE2eSlot('joblist-e2e', 0), 'joblist-e2e');
    assert.equal(withE2eSlot('joblist-e2e', 7), 's7-joblist-e2e');
});

test('getDashboardE2ePorts() gives each slot its own ports, below the lock ports', () => {
    const ports = [];
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
        const { vendurePort, vitePort } = getDashboardE2ePorts(slot);
        ports.push(vendurePort, vitePort);
    }
    assert.equal(new Set(ports).size, ports.length);
    assert.ok(Math.max(...ports) < LOCK_BASE_PORT);
    assert.throws(() => getDashboardE2ePorts(SLOT_COUNT), /from 0 to 13/);
});

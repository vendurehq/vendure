const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { claimSlot, FIRST_LOCAL_SLOT, resolveSlot, SLOT_COUNT, withE2eSlot } = require('./e2e-slot');

function tempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A folder which stands for a checkout. */
function createCheckout() {
    return tempDir('vendure-e2e-slot-checkout-');
}

/**
 * Claims a slot in a child process. All children wait for `startAt` before they claim, so that
 * their claims overlap.
 */
function claimInChild(slotDir, checkoutRoot, startAt) {
    const script = `
        const { claimSlot } = require(${JSON.stringify(path.join(__dirname, 'e2e-slot.js'))});
        while (Date.now() < ${startAt}) {}
        process.stdout.write(String(claimSlot(${JSON.stringify(slotDir)}, ${JSON.stringify(checkoutRoot)})));
    `;
    return new Promise((resolve, reject) => {
        execFile(process.execPath, ['-e', script], (error, stdout, stderr) => {
            if (error) {
                reject(new Error(stderr || error.message));
            } else {
                resolve(Number(stdout));
            }
        });
    });
}

test('concurrent claims of different checkouts never get the same slot', async () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const checkouts = Array.from({ length: SLOT_COUNT - FIRST_LOCAL_SLOT }, createCheckout);
    const startAt = Date.now() + 1500;
    const slots = await Promise.all(checkouts.map(checkout => claimInChild(slotDir, checkout, startAt)));
    assert.equal(new Set(slots).size, checkouts.length);
    for (const slot of slots) {
        assert.ok(slot >= FIRST_LOCAL_SLOT && slot < SLOT_COUNT, `slot ${slot}`);
    }
    for (const [i, checkout] of checkouts.entries()) {
        assert.equal(fs.readFileSync(path.join(slotDir, String(slots[i])), 'utf8'), checkout);
    }
});

test('concurrent claims of one checkout all get the same slot', async () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const checkout = createCheckout();
    const startAt = Date.now() + 1500;
    const slots = await Promise.all(
        Array.from({ length: 8 }, () => claimInChild(slotDir, checkout, startAt)),
    );
    assert.deepEqual(new Set(slots), new Set([FIRST_LOCAL_SLOT]));
    assert.deepEqual(
        fs.readdirSync(slotDir).filter(name => !name.startsWith('.')),
        [String(FIRST_LOCAL_SLOT)],
    );
});

test('a checkout keeps its slot on later runs', () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const a = createCheckout();
    const b = createCheckout();
    assert.equal(claimSlot(slotDir, a), 1);
    assert.equal(claimSlot(slotDir, b), 2);
    assert.equal(claimSlot(slotDir, b), 2);
    assert.equal(claimSlot(slotDir, a), 1);
});

test('the slot of a deleted checkout is claimed again', () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const a = createCheckout();
    const b = createCheckout();
    const c = createCheckout();
    assert.equal(claimSlot(slotDir, a), 1);
    assert.equal(claimSlot(slotDir, b), 2);
    fs.rmSync(a, { recursive: true });
    assert.equal(claimSlot(slotDir, c), 1);
    assert.equal(fs.readFileSync(path.join(slotDir, '1'), 'utf8'), c);
    assert.equal(claimSlot(slotDir, b), 2);
});

test('fails with the list of slots when all slots are in use', () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    for (let i = FIRST_LOCAL_SLOT; i < SLOT_COUNT; i++) {
        claimSlot(slotDir, createCheckout());
    }
    assert.throws(() => claimSlot(slotDir, createCheckout()), /All e2e slots \(1 to 13\) are in use/);
});

test('removes a lock whose holder has exited', async () => {
    const slotDir = tempDir('vendure-e2e-slots-');
    const exited = await new Promise(resolve => {
        const child = execFile(process.execPath, ['-e', '']);
        child.on('exit', () => resolve(child.pid));
    });
    fs.writeFileSync(path.join(slotDir, '.lock'), String(exited));
    assert.equal(claimSlot(slotDir, createCheckout()), 1);
    assert.equal(fs.existsSync(path.join(slotDir, '.lock')), false);
});

test('E2E_SLOT and GitHub Actions set the slot without a claim', () => {
    const slotDir = path.join(tempDir('vendure-e2e-slots-'), 'not-created');
    const checkout = createCheckout();
    assert.equal(resolveSlot({ E2E_SLOT: '5' }, slotDir, checkout), 5);
    assert.equal(resolveSlot({ E2E_SLOT: '0', GITHUB_ACTIONS: 'true' }, slotDir, checkout), 0);
    assert.equal(resolveSlot({ GITHUB_ACTIONS: 'true' }, slotDir, checkout), 0);
    assert.equal(fs.existsSync(slotDir), false);
    assert.throws(() => resolveSlot({ E2E_SLOT: '14' }, slotDir, checkout), /from 0 to 13/);
    assert.throws(() => resolveSlot({ E2E_SLOT: 'x' }, slotDir, checkout), /from 0 to 13/);
    // A local CI=true, as in the dashboard e2e command, still claims a slot.
    assert.equal(resolveSlot({ CI: 'true' }, slotDir, checkout), 1);
});

test('withE2eSlot() keeps names in slot 0 and puts the slot in front otherwise', () => {
    assert.equal(withE2eSlot('joblist-e2e', 0), 'joblist-e2e');
    assert.equal(withE2eSlot('joblist-e2e', 7), 's7-joblist-e2e');
});

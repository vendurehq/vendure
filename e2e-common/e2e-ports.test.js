const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { getDashboardE2ePorts, getPortRange, PACKAGES_DIR } = require('./e2e-ports');
const { LOCK_BASE_PORT, SLOT_COUNT } = require('./e2e-slot');

const packages = fs
    .readdirSync(PACKAGES_DIR, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name);

/** Every port range of every package in every slot. */
function allRanges() {
    const ranges = [];
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
        for (const packageName of packages) {
            const { basePort, size } = getPortRange(PACKAGES_DIR, packageName, slot);
            ranges.push({ slot, packageName, start: basePort, end: basePort + size - 1 });
        }
        const { vendurePort, vitePort } = getDashboardE2ePorts(PACKAGES_DIR, slot);
        assert.equal(vitePort, vendurePort + 1);
        ranges.push({ slot, packageName: 'dashboard Playwright', start: vendurePort, end: vitePort });
    }
    return ranges.sort((a, b) => a.start - b.start);
}

/** The host ports of the services in docker-compose.yml. */
function dockerComposePorts() {
    const compose = fs.readFileSync(path.join(__dirname, '../docker-compose.yml'), 'utf8');
    return [...compose.matchAll(/^\s+- '?(\d+):\d+'?/gm)].map(match => Number(match[1]));
}

/** The ports that `fetch` refuses (https://fetch.spec.whatwg.org/#port-blocking). */
const FETCH_BLOCKED_PORTS = [
    1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104,
    109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515,
    526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049,
    3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
];

test('the port ranges of all packages in all slots never overlap', () => {
    const ranges = allRanges();
    for (let i = 1; i < ranges.length; i++) {
        const [previous, current] = [ranges[i - 1], ranges[i]];
        assert.ok(
            previous.end < current.start,
            `${previous.packageName} in slot ${previous.slot} overlaps ${current.packageName} in slot ${current.slot}`,
        );
    }
});

test('the port ranges are below the ephemeral range, and clear of docker-compose and fetch', () => {
    const reserved = [...dockerComposePorts(), ...FETCH_BLOCKED_PORTS];
    assert.ok(dockerComposePorts().includes(16686), 'reads the docker-compose.yml ports');
    for (const range of allRanges()) {
        assert.ok(range.start >= 1024 && range.end < 32768, `${range.packageName} in slot ${range.slot}`);
        for (const port of reserved) {
            assert.ok(
                port < range.start || port > range.end,
                `${range.packageName} in slot ${range.slot} includes port ${port}`,
            );
        }
    }
});

test('the lock ports of the slot leases are above all port ranges and below the ephemeral range', () => {
    const highest = allRanges().at(-1).end;
    assert.ok(LOCK_BASE_PORT + 1 > highest, `lock port ${LOCK_BASE_PORT + 1} is in a port range`);
    assert.ok(LOCK_BASE_PORT + SLOT_COUNT - 1 < 32768);
});

test('the dashboard Playwright ports are the top of the dashboard range', () => {
    const { basePort, size } = getPortRange(PACKAGES_DIR, 'dashboard', 1);
    const { vendurePort, vitePort } = getDashboardE2ePorts(PACKAGES_DIR, 1);
    assert.equal(size, 48);
    assert.deepEqual([vendurePort, vitePort], [basePort + 48, basePort + 49]);
});

test('slot 0 keeps the ports of the e2e tests before slots', () => {
    assert.deepEqual(getPortRange(PACKAGES_DIR, 'core', 0), { basePort: 11000, size: 400 });
    const others = packages.filter(name => name !== 'core').sort((a, b) => a.localeCompare(b));
    assert.deepEqual(getPortRange(PACKAGES_DIR, others[1], 0), { basePort: 20050, size: 50 });
});

test('rejects a slot out of range and an unknown package', () => {
    assert.throws(() => getPortRange(PACKAGES_DIR, 'core', SLOT_COUNT), /from 0 to 13/);
    assert.throws(() => getPortRange(PACKAGES_DIR, 'core', -1), /from 0 to 13/);
    assert.throws(() => getPortRange(PACKAGES_DIR, 'no-such-package', 1), /is not a folder/);
});

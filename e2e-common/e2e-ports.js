const fs = require('node:fs');
const path = require('node:path');

const { SLOT_COUNT } = require('./e2e-slot');

/**
 * Core has the most e2e specs. Slot 0 gets 11000 to 11399, slot 1 gets 11400 to 11799, and so on.
 * The ranges of all slots end at 16599, below the Jaeger UI port (16686) of `docker-compose.yml`.
 * They are clear of the ports that `fetch` blocks (the highest is 10080).
 */
const CORE_BASE_PORT = 11000;
const CORE_PORTS = 400;
/**
 * Each other package gets PORTS_PER_PACKAGE ports, in the order of the folder names in `packages`.
 * Each slot has room for MAX_PACKAGES packages. The ranges of all slots end at 31199, below the ephemeral
 * port range of Linux (32768) and macOS (49152).
 */
const PACKAGE_BASE_PORT = 20000;
const PORTS_PER_PACKAGE = 50;
const MAX_PACKAGES = 16;
const PACKAGE_SLOT_STRIDE = PORTS_PER_PACKAGE * MAX_PACKAGES;
const DASHBOARD_PLAYWRIGHT_PORTS = 2;

/**
 * Returns the ports of a package in a slot. The ranges of the packages never overlap, so that Nx
 * can run the e2e tests of several packages at once, and the ranges of the slots never overlap, so
 * that several checkouts can run them at once.
 * A new package moves the ranges of the packages after it. That is safe, because a slot belongs to
 * one run at a time.
 *
 * @param {string} packagesDir The `packages` folder.
 * @param {string} packageName The folder name of the package, for example `core`.
 * @param {number} slot
 * @return {{ basePort: number, size: number }}
 */
function getPortRange(packagesDir, packageName, slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= SLOT_COUNT) {
        throw new Error(`The e2e slot must be an integer from 0 to ${SLOT_COUNT - 1}, not ${slot}.`);
    }
    if (packageName === 'core') {
        return { basePort: CORE_BASE_PORT + slot * CORE_PORTS, size: CORE_PORTS };
    }
    const packages = fs
        .readdirSync(packagesDir, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && entry.name !== 'core')
        .map(entry => entry.name)
        .sort((a, b) => a.localeCompare(b));
    const index = packages.indexOf(packageName);
    if (index === -1) {
        throw new Error(`${packageName} is not a folder in ${packagesDir}.`);
    }
    if (index >= MAX_PACKAGES) {
        throw new Error(
            `${packagesDir} has more than ${MAX_PACKAGES} packages. Make MAX_PACKAGES in e2e-common/e2e-ports.js larger.`,
        );
    }
    const basePort = PACKAGE_BASE_PORT + slot * PACKAGE_SLOT_STRIDE + index * PORTS_PER_PACKAGE;
    if (packageName === 'dashboard') {
        // The top ports of the range are for the Playwright e2e tests (see getDashboardE2ePorts()).
        return { basePort, size: PORTS_PER_PACKAGE - DASHBOARD_PLAYWRIGHT_PORTS };
    }
    return { basePort, size: PORTS_PER_PACKAGE };
}

/**
 * Returns the ports of the dashboard Playwright e2e tests in a slot: the top two ports of the
 * port range of the dashboard package. The Vitest e2e specs of the dashboard get the ports below.
 *
 * @param {string} packagesDir The `packages` folder.
 * @param {number} slot
 * @return {{ vendurePort: number, vitePort: number }}
 */
function getDashboardE2ePorts(packagesDir, slot) {
    const { basePort, size } = getPortRange(packagesDir, 'dashboard', slot);
    return { vendurePort: basePort + size, vitePort: basePort + size + 1 };
}

/** The `packages` folder of this checkout. */
const PACKAGES_DIR = path.join(__dirname, '../packages');

module.exports = {
    CORE_BASE_PORT,
    CORE_PORTS,
    PACKAGE_BASE_PORT,
    PORTS_PER_PACKAGE,
    MAX_PACKAGES,
    PACKAGES_DIR,
    getPortRange,
    getDashboardE2ePorts,
};

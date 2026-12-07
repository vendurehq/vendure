import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { leaseE2eSlot } =
    require('../../../e2e-common/e2e-slot.js') as typeof import('../../../e2e-common/e2e-slot.js');
const { getDashboardE2ePorts, PACKAGES_DIR } =
    require('../../../e2e-common/e2e-ports.js') as typeof import('../../../e2e-common/e2e-ports.js');

/**
 * The ports come from the port range of the dashboard package in the e2e slot of this run (see
 * e2e-common/e2e-slot.js), so that the dashboard e2e tests of several runs can run at the same
 * time. They are clear of the ports of the dashboard's Vitest e2e specs.
 *
 * The Playwright config imports this file first in the top-level process, which leases the slot
 * there. The workers and the webServer inherit E2E_SLOT, so they get the same slot.
 */
const { vendurePort, vitePort } = getDashboardE2ePorts(PACKAGES_DIR, await leaseE2eSlot());

/** The port of the Vendure server that `global-setup.ts` starts. */
export const VENDURE_PORT = vendurePort;
/** The port of the Vite preview server that serves the dashboard. */
export const VITE_PORT = Number(process.env.VITE_TEST_PORT) || vitePort;

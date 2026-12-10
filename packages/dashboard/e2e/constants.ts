import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { getDashboardE2ePorts, leaseE2eSlot } =
    require('../../../e2e-common/e2e-slot.js') as typeof import('../../../e2e-common/e2e-slot.js');

/**
 * The ports come from the e2e slot of this run (see e2e-common/e2e-slot.js), so that the dashboard
 * e2e tests of several runs can run at the same time.
 *
 * The Playwright config imports this file first in the top-level process, which leases the slot
 * there. The workers and the webServer inherit E2E_SLOT, so they get the same slot.
 */
const { vendurePort, vitePort } = getDashboardE2ePorts(await leaseE2eSlot());

/** The port of the Vendure server that `global-setup.ts` starts. `E2E_VENDURE_PORT` overrides it. */
export const VENDURE_PORT = Number(process.env.E2E_VENDURE_PORT) || vendurePort;
/** The port of the Vite preview server that serves the dashboard. `VITE_TEST_PORT` overrides it. */
export const VITE_PORT = Number(process.env.VITE_TEST_PORT) || vitePort;

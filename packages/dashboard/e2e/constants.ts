import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { getE2eSlot } =
    require('../../../e2e-common/e2e-slot.js') as typeof import('../../../e2e-common/e2e-slot.js');
const { getPortRange, PACKAGES_DIR } =
    require('../../../e2e-common/e2e-ports.js') as typeof import('../../../e2e-common/e2e-ports.js');

/**
 * The ports come from the port range of the dashboard package in the e2e slot of this checkout
 * (see e2e-common/e2e-slot.js), so that the dashboard e2e tests of several checkouts can run at
 * the same time.
 */
const { basePort } = getPortRange(PACKAGES_DIR, 'dashboard', getE2eSlot());

/** The port of the Vendure server that `global-setup.ts` starts. */
export const VENDURE_PORT = basePort;
/** The port of the Vite preview server that serves the dashboard. */
export const VITE_PORT = Number(process.env.VITE_TEST_PORT) || basePort + 1;

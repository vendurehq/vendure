import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { getDashboardE2ePorts, leaseE2eSlot } =
    require('@tools/e2e/e2e-slot') as typeof import('@tools/e2e/e2e-slot');

/**
 * The ports come from the e2e slot of this run (see tools/e2e/e2e-slot.js), so that the dashboard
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

/**
 * The SalesChannel token of the default Store, from the e2e config. A request which names no Store
 * is global once the tests have added Stores, so a request about Orders or other Store data sends it.
 */
export const DEFAULT_STORE_SALES_CHANNEL_TOKEN = 'e2e-default-channel';

/** The id of the default Store. A page opens in it with the `store` search param. */
export const DEFAULT_STORE_ID = 'T_1';
/** The Seller that every server has. */
export const DEFAULT_SELLER_ID = 'T_1';

import type { VendureConfig } from '@vendure/core';
import { SimpleGraphQLClient } from '@vendure/testing';

import { removeAllLinesDocument } from '../graphql/shop-definitions';

/**
 * Logs the client in as the SuperAdmin and sends each following request in the SalesChannel with the
 * given token, or in the default SalesChannel for `null`.
 */
export async function asSuperAdminIn(adminClient: SimpleGraphQLClient, token: string | null) {
    await adminClient.asSuperAdmin();
    adminClient.setSalesChannelToken(token);
}

/**
 * Creates a Shop API client with its own session, for tests with more than one buyer. Pass the config
 * given to `createTestEnvironment()`.
 */
export function createShopClient(config: Required<VendureConfig>) {
    const { shopApiPath } = config.apiOptions;
    // The port is known only after the server listens, so it is read for each request
    return new SimpleGraphQLClient(
        config,
        () => `http://localhost:${config.apiOptions.port}/${String(shopApiPath)}`,
    );
}

/**
 * Creates a Shop API client with its own session, logged in as a Customer of the test data. The
 * Customer's cart is emptied, because the lines of earlier tests are still in it.
 */
export async function createCustomerClient(config: Required<VendureConfig>, emailAddress: string) {
    const client = createShopClient(config);
    await client.asUserWithCredentials(emailAddress, 'test');
    await client.query(removeAllLinesDocument);
    return client;
}

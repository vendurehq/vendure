import type { SimpleGraphQLClient } from '@vendure/testing';

/**
 * Logs the client in as the SuperAdmin and sends each following request in the SalesChannel with the
 * given token, or in the default SalesChannel for `null`.
 */
export async function asSuperAdminIn(adminClient: SimpleGraphQLClient, token: string | null) {
    await adminClient.asSuperAdmin();
    adminClient.setSalesChannelToken(token);
}

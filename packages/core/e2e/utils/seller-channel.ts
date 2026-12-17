import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { TransactionalConnection } from '@vendure/core';
import { createStore, SimpleGraphQLClient } from '@vendure/testing';

import { getFixtureDefaultMarketDocument } from '../fixtures/v3-channels/fixture-definitions';
import { writeV3ChannelOfStore } from '../fixtures/v3-channels/v3-channel-tables';

/**
 * Creates a Channel of the Seller, with the settings of the default Market of the client's active
 * Store, as the multivendor example plugin did for each Seller before Roles could be granted on a
 * Seller: a Store, and the row of its Channel in the v3 `channel` table, with the Seller. The token
 * is `<code>-token`.
 */
export async function createSellerChannel(
    adminClient: SimpleGraphQLClient,
    connection: TransactionalConnection,
    code: string,
    sellerId: string,
): Promise<{ id: string; code: string; token: string }> {
    const { activeScope } = await adminClient.query(getFixtureDefaultMarketDocument);
    const { market } = activeScope;
    if (!market?.defaultShippingZone || !market.defaultTaxZone) {
        throw new Error('The active Store has no default Market with default zones to copy');
    }
    const token = `${code}-token`;
    // Creating a Store needs a global context, which names no Store
    const previousToken = adminClient.getSalesChannelToken();
    adminClient.setSalesChannelToken(null);
    let storeId: string;
    try {
        ({ storeId } = await createStore(adminClient, {
            code,
            token,
            defaultLanguageCode: market.defaultLanguageCode as LanguageCode,
            currencyCode: market.currencyCode as CurrencyCode,
            pricesIncludeTax: market.pricesIncludeTax,
            defaultShippingZoneId: market.defaultShippingZone.id,
            defaultTaxZoneId: market.defaultTaxZone.id,
        }));
    } finally {
        adminClient.setSalesChannelToken(previousToken);
    }
    await writeV3ChannelOfStore(connection.rawConnection.manager, storeId, { sellerId });
    return { id: storeId, code, token };
}

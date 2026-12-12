import { SimpleGraphQLClient } from '@vendure/testing';

import { graphql } from '../graphql/graphql-admin';
import { createChannelDocument } from '../graphql/shared-definitions';

const defaultChannelSettingsDocument = graphql(`
    query SellerChannelDefaults {
        activeChannel {
            defaultLanguageCode
            defaultCurrencyCode
            pricesIncludeTax
            defaultShippingZone {
                id
            }
            defaultTaxZone {
                id
            }
        }
    }
`);

/**
 * Creates a Channel of the Seller, with the settings of the client's active Channel, as the
 * multivendor example plugin did for each Seller before Roles could be granted on a Seller. The
 * token is `<code>-token`.
 */
export async function createSellerChannel(
    adminClient: SimpleGraphQLClient,
    code: string,
    sellerId: string,
): Promise<{ id: string; code: string; token: string }> {
    const { activeChannel } = await adminClient.query(defaultChannelSettingsDocument);
    const { defaultShippingZone, defaultTaxZone } = activeChannel;
    if (!defaultShippingZone || !defaultTaxZone) {
        throw new Error('The active Channel has no default zones to copy');
    }
    const token = `${code}-token`;
    const { createChannel } = await adminClient.query(createChannelDocument, {
        input: {
            code,
            token,
            sellerId,
            defaultLanguageCode: activeChannel.defaultLanguageCode,
            defaultCurrencyCode: activeChannel.defaultCurrencyCode,
            pricesIncludeTax: activeChannel.pricesIncludeTax,
            defaultShippingZoneId: defaultShippingZone.id,
            defaultTaxZoneId: defaultTaxZone.id,
        },
    });
    if (!('token' in createChannel)) {
        throw new Error(`Could not create channel ${code}: ${JSON.stringify(createChannel)}`);
    }
    return { id: createChannel.id, code, token };
}

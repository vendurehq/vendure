import { CONNECTED_PAYMENT_METHOD_CODE } from 'dev-server/example-plugins/multivendor-plugin/constants';
import { MultivendorPlugin } from 'dev-server/example-plugins/multivendor-plugin/multivendor.plugin';

import { getChannelsDocument } from '../../graphql/shared-definitions';
import { registerSellerDocument } from '../../graphql/shop-definitions';

import { assignPaymentMethodsDocument, getPaymentMethodsDocument } from './fixture-definitions';
import { catalogAndOrderReader, orderAdmin } from './permissions';
import { DEFAULT, FixtureDefinition } from './types';

/**
 * Uses the multivendor example plugin of the dev-server. "bobs-parts" is a pure seller, and
 * "alices-wares" also has a storefront order of its own. The order of the default Channel buys
 * from both sellers, and each order is split into the seller orders of its lines.
 */
export const multivendor: FixtureDefinition = {
    name: 'multivendor',
    description: 'A marketplace with two seller Channels and Aggregate and Seller orders',
    config: { plugins: [MultivendorPlugin.init({ platformFeePercent: 10, platformFeeSKU: 'FEE' })] },
    async setup({ adminClient, shopClient }) {
        const shops: Array<[string, string, string]> = [
            ["Bob's Parts", 'bob', 'bobs-parts'],
            ["Alice's Wares", 'alice', 'alices-wares'],
        ];
        for (const [shopName, firstName] of shops) {
            await shopClient.query(registerSellerDocument, {
                input: {
                    shopName,
                    seller: {
                        firstName,
                        lastName: 'Seller',
                        emailAddress: `${firstName}@example.com`,
                        password: 'test',
                    },
                },
            } as never);
        }
        // v3 sold through the Channel of each Seller, which the plugin still creates for the
        // Seller's admin
        await adminClient.asSuperAdmin();
        const { channels } = await adminClient.query(getChannelsDocument);
        const sellers = shops.map(([, , code]) => {
            const channel = channels.items.find(c => c.code === code);
            if (!channel) {
                throw new Error(`The plugin created no Channel ${code}`);
            }
            return channel;
        });
        // A seller needs the connected payment method to take orders on its own storefront
        const { paymentMethods } = await adminClient.query(getPaymentMethodsDocument);
        await adminClient.query(assignPaymentMethodsDocument, {
            input: {
                channelId: sellers[1].id,
                paymentMethodIds: paymentMethods.items
                    .filter(m => m.code === CONNECTED_PAYMENT_METHOD_CODE)
                    .map(m => m.id),
            },
        });
        return sellers;
    },
    productAssignments: [
        { channel: 'bobs-parts', products: ['mug', 'tshirt'] },
        { channel: 'alices-wares', products: ['poster'], priceFactor: 1.2 },
    ],
    // alice (created by the plugin) and "alice-support" hold roles on "alices-wares"
    admins: [
        { name: 'operator', permissions: orderAdmin, channels: [DEFAULT] },
        { name: 'alice-support', permissions: orderAdmin, channels: ['alices-wares'] },
    ],
    apiKeys: [{ name: 'integration', permissions: catalogAndOrderReader, channels: ['alices-wares'] }],
    customers: [{ emailAddress: 'ann@example.com', channel: DEFAULT }],
    collections: [{ name: 'featured', channels: [DEFAULT] }],
    promotions: [{ name: 'welcome', channels: [DEFAULT] }],
    orders: [
        {
            channel: DEFAULT,
            emailAddress: 'ann@example.com',
            products: ['mug', 'poster'],
            sellers: { mug: 'bobs-parts', poster: 'alices-wares' },
            // The methods which the plugin created for the sellers of the lines
            shippingMethods: ['bobs-parts-shipping', 'alices-wares-shipping'],
            paymentMethod: CONNECTED_PAYMENT_METHOD_CODE,
        },
        {
            channel: 'alices-wares',
            emailAddress: 'ann@example.com',
            products: ['poster'],
            // As v3 recorded it: the plugin gave the line the seller Channel of the variant
            sellers: { poster: 'alices-wares' },
            shippingMethods: ['alices-wares-shipping'],
            paymentMethod: CONNECTED_PAYMENT_METHOD_CODE,
        },
    ],
};

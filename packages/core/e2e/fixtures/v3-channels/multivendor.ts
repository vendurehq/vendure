import { PaymentMethod } from '@vendure/core';
import { CONNECTED_PAYMENT_METHOD_CODE } from 'dev-server/example-plugins/multivendor-plugin/constants';
import { MultivendorPlugin } from 'dev-server/example-plugins/multivendor-plugin/multivendor.plugin';

import { graphql } from '../../graphql/graphql-admin';
import { registerSellerDocument } from '../../graphql/shop-definitions';
import { createSellerChannel } from '../../utils/seller-channel';

import { getPaymentMethodsDocument } from './fixture-definitions';
import { catalogAndOrderReader, orderAdmin } from './permissions';
import { DEFAULT, FixtureDefinition } from './types';
import { addV3ChannelRow } from './v3-channel-tables';

/**
 * Uses the multivendor example plugin of the dev-server. "bobs-parts" is a pure seller, and
 * "alices-wares" also has a storefront order of its own. The order of the default Channel buys
 * from both sellers, and each order is split into the seller orders of its lines.
 */
export const multivendor: FixtureDefinition = {
    name: 'multivendor',
    description: 'A marketplace with two seller Channels and Aggregate and Seller orders',
    config: { plugins: [MultivendorPlugin.init({ platformFeePercent: 10, platformFeeSKU: 'FEE' })] },
    async setup({ adminClient, shopClient, connection }) {
        const shops: Array<[string, string, string]> = [
            ["Bob's Parts", 'bob', 'bobs-parts'],
            ["Alice's Wares", 'alice', 'alices-wares'],
        ];
        await adminClient.asSuperAdmin();
        const sellers: Array<{ id: string; code: string; token: string }> = [];
        for (const [shopName, firstName, code] of shops) {
            const emailAddress = `${firstName}@example.com`;
            const { registerNewSeller: registered } = await shopClient.query(registerSellerDocument, {
                input: {
                    shopName,
                    seller: { firstName, lastName: 'Seller', emailAddress, password: 'test' },
                },
            } as never);
            const registerNewSeller = registered as { id: string };
            // The v3 plugin sold through a Channel of each Seller, and granted the Seller's admin
            // its Role there. The v4 plugin grants the Role on the Seller instead.
            const sellerChannel = await createSellerChannel(
                adminClient,
                connection,
                code,
                registerNewSeller.id,
            );
            const { administrators, roles } = await adminClient.query(sellerAdminDocument, {
                emailAddress,
                roleCode: `${code}-admin`,
            });
            const userId = administrators.items[0].user.id;
            const roleId = roles.items[0].id;
            await adminClient.query(moveRoleDocument, {
                remove: {
                    userId,
                    assignments: [{ roleId, scope: { kind: 'SELLER', sellerId: registerNewSeller.id } }],
                },
                assign: {
                    userId,
                    assignments: [{ roleId, scope: { kind: 'STORE', storeId: sellerChannel.id } }],
                },
            });
            sellers.push(sellerChannel);
        }
        // A seller needs the connected payment method to take orders on its own storefront
        const { paymentMethods } = await adminClient.query(getPaymentMethodsDocument);
        for (const method of paymentMethods.items.filter(m => m.code === CONNECTED_PAYMENT_METHOD_CODE)) {
            await addV3ChannelRow(connection, PaymentMethod, method.id, sellers[1].id);
        }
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

const sellerAdminDocument = graphql(`
    query MultivendorFixtureSellerAdmin($emailAddress: String!, $roleCode: String!) {
        administrators(options: { filter: { emailAddress: { eq: $emailAddress } } }) {
            items {
                user {
                    id
                }
            }
        }
        roles(options: { filter: { code: { eq: $roleCode } } }) {
            items {
                id
            }
        }
    }
`);

const moveRoleDocument = graphql(`
    mutation MultivendorFixtureMoveRole(
        $remove: RemoveRolesFromUserInput!
        $assign: AssignRolesToUserInput!
    ) {
        removeRolesFromUser(input: $remove) {
            id
        }
        assignRolesToUser(input: $assign) {
            id
        }
    }
`);

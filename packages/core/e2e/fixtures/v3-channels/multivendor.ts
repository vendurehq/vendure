import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { createStore } from '@vendure/testing';
import { CONNECTED_PAYMENT_METHOD_CODE } from 'dev-server/example-plugins/multivendor-plugin/constants';
import { MultivendorPlugin } from 'dev-server/example-plugins/multivendor-plugin/multivendor.plugin';

import {
    assignRolesToUserDocument,
    getAdministratorsDocument,
    removeRolesFromUserDocument,
} from '../../graphql/shared-definitions';
import { registerSellerDocument } from '../../graphql/shop-definitions';
import { sellerScope, storeScope } from '../../utils/role-scope';

import { getFixtureZonesDocument } from './fixture-definitions';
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
        const registered: Array<{ sellerId: string; emailAddress: string; code: string }> = [];
        for (const [shopName, firstName, code] of shops) {
            const { registerNewSeller } = await shopClient.query(registerSellerDocument, {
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
            registered.push({
                sellerId: (registerNewSeller as { id: string }).id,
                emailAddress: `${firstName}@example.com`,
                code,
            });
        }
        // In v3, each Seller had a seller Channel and its administrator held their role on that Channel.
        adminClient.setChannelToken(null);
        await adminClient.asSuperAdmin();
        adminClient.setChannelToken(null);
        const { zones } = await adminClient.query(getFixtureZonesDocument);
        const europeZoneId = zones.items.find(z => z.name === 'Europe')!.id;
        const { administrators } = await adminClient.query(getAdministratorsDocument);
        const sellers: Array<{ id: string; code: string; token: string; sellerId: string }> = [];
        for (const { sellerId, emailAddress, code } of registered) {
            const store = await createStore(adminClient, {
                code,
                token: `${code}-token`,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: europeZoneId,
                defaultTaxZoneId: europeZoneId,
            });
            // Move the Seller admin's role assignment from Seller scope to the v3 seller Channel's Store
            // so the v3 role table rewind matches what a v3 multivendor install had.
            const admin = administrators.items.find(a => a.emailAddress === emailAddress);
            const roleId = admin?.user.roles.find(r => r.code === `${code}-admin`)?.id;
            if (admin && roleId) {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: admin.user.id,
                        assignments: [{ roleId, scope: storeScope(store.storeId) }],
                    },
                });
                await adminClient.query(removeRolesFromUserDocument, {
                    input: {
                        userId: admin.user.id,
                        assignments: [{ roleId, scope: sellerScope(sellerId) }],
                    },
                });
            }
            sellers.push({ id: store.storeId, code, token: store.token, sellerId });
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

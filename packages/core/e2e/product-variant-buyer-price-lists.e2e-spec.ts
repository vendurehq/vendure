import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode } from '@vendure/common/lib/generated-types';
import {
    Buyer,
    BuyerTargetStrategy,
    defaultBuyerTargetStrategies,
    mergeConfig,
    RequestContext,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** The Customers who are in the "gold" tier. */
const goldCustomerIds = new Set<string>();

class LoyaltyTierBuyerTargetStrategy implements BuyerTargetStrategy {
    readonly type = 'loyaltyTier';

    async getTargetIds(_ctx: RequestContext, buyer: Buyer) {
        const customerId = await buyer.getCustomerId();
        return customerId != null && goldCustomerIds.has(String(customerId)) ? ['gold'] : [];
    }

    hasTarget(_ctx: RequestContext, targetId: string | number) {
        return targetId === 'gold';
    }
}

const CREATE_LIST = gql`
    mutation ($input: CreatePriceListInput!) {
        createPriceList(input: $input) {
            id
        }
    }
`;
const UPSERT_ENTRIES = gql`
    mutation ($priceListId: ID!, $entries: [CreatePriceListEntryInput!]!) {
        upsertPriceListEntries(priceListId: $priceListId, entries: $entries) {
            id
        }
    }
`;
const BUYER_PRICE = gql`
    query ($id: ID!) {
        buyerPrice(productVariantId: $id) {
            price
        }
        product(id: "T_1") {
            variants {
                id
                price
            }
        }
    }
`;

describe('Buyer prices from targeted price lists', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            catalogOptions: {
                buyerTargetStrategies: [
                    ...defaultBuyerTargetStrategies,
                    new LoyaltyTierBuyerTargetStrategy(),
                ],
            },
        }),
    );
    let member: { id: string; emailAddress: string };
    let other: { id: string; emailAddress: string };

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 2,
        });
        await adminClient.asSuperAdmin();
        const { customers, activeScope } = await adminClient.query(gql`
            query {
                customers(options: { sort: { id: ASC } }) {
                    items {
                        id
                        emailAddress
                    }
                }
                activeScope {
                    store {
                        id
                    }
                    salesChannel {
                        id
                    }
                }
            }
        `);
        [member, other] = customers.items;
        const storeId = activeScope.store.id;
        goldCustomerIds.add(member.id.replace('T_', ''));
        const { createCustomerGroup } = await adminClient.query(
            gql`
                mutation ($input: CreateCustomerGroupInput!) {
                    createCustomerGroup(input: $input) {
                        id
                    }
                }
            `,
            { input: { name: 'Wholesale', customerIds: [member.id] } },
        );

        async function createList(
            code: string,
            variantId: string,
            price: number,
            priority: number,
            target?: { type: string; targetId: string },
        ) {
            const { createPriceList } = await adminClient.query(CREATE_LIST, {
                input: {
                    owner: { kind: 'STORE', storeId },
                    name: code,
                    code,
                    currencyCode: CurrencyCode.USD,
                    priority,
                    targets: target ? [target] : undefined,
                },
            });
            await adminClient.query(UPSERT_ENTRIES, {
                priceListId: createPriceList.id,
                entries: [{ productVariantId: variantId, type: 'FIXED_PRICE', price }],
            });
        }

        // Each list prices one variant, so that the cases stay independent
        await createList('group', 'T_1', 100_000, 1, {
            type: 'customerGroup',
            targetId: createCustomerGroup.id,
        });
        await createList('public-sale', 'T_2', 120_000, 1);
        await createList('contract', 'T_2', 125_000, 10, { type: 'customer', targetId: member.id });
        await createList('web-shop', 'T_3', 200_000, 1, {
            type: 'salesChannel',
            targetId: activeScope.salesChannel.id,
        });
        await createList('gold-tier', 'T_4', 210_000, 1, { type: 'loyaltyTier', targetId: 'gold' });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function pricesOf(variantId: string) {
        const { buyerPrice, product } = await shopClient.query(BUYER_PRICE, { id: variantId });
        return {
            buyer: buyerPrice.price,
            catalog: product.variants.find((v: any) => v.id === variantId).price,
        };
    }

    async function as(customer: { emailAddress: string } | undefined) {
        if (customer) {
            await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        } else {
            await shopClient.asAnonymousUser();
        }
    }

    // variant, [catalog, member, other customer, anonymous]
    it.each([
        ['a customer group list', 'T_1', 129_900, 100_000, 129_900, 129_900],
        ['a customer list at priority 10 during a public sale', 'T_2', 120_000, 125_000, 120_000, 120_000],
        ['a SalesChannel list', 'T_3', 219_900, 200_000, 200_000, 200_000],
        ["a plugin's target", 'T_4', 229_900, 210_000, 229_900, 229_900],
    ])('applies %s to the buyers it targets', async (_, variantId, catalog, asMember, asOther, asGuest) => {
        await as(member);
        expect(await pricesOf(variantId)).toEqual({ catalog, buyer: asMember });
        await as(other);
        expect(await pricesOf(variantId)).toEqual({ catalog, buyer: asOther });
        await as(undefined);
        expect(await pricesOf(variantId)).toEqual({ catalog, buyer: asGuest });
    });

    it('prices an order line from the list which targets the customer', async () => {
        await as(member);
        const { addItemToOrder } = await shopClient.query(gql`
            mutation {
                addItemToOrder(productVariantId: "T_2", quantity: 1) {
                    ... on Order {
                        lines {
                            unitPrice
                        }
                    }
                }
            }
        `);
        expect(addItemToOrder.lines).toEqual([{ unitPrice: 125_000 }]);
    });
});

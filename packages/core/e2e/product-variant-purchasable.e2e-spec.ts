import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, GlobalFlag } from '@vendure/common/lib/generated-types';
import { createMarket, createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql as adminGraphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import { updateProductVariantsDocument } from './graphql/shared-definitions';
import { addItemToOrderDocument, getActiveOrderDocument } from './graphql/shop-definitions';
import { currencyMarketCode, inCurrencyMarket } from './utils/currency-market';

const deleteMarketDocument = adminGraphql(`
    mutation DeleteMarketForPurchasable($id: ID!) {
        deleteMarket(id: $id) {
            result
        }
    }
`);

const adminPurchasableDocument = adminGraphql(`
    query GetAdminPurchasable($id: ID!) {
        productVariant(id: $id) {
            id
            price
            priceWithTax
            purchasable {
                isPurchasable
                reason
            }
        }
    }
`);

const shopPurchasableDocument = shopGraphql(`
    query GetShopPurchasable($id: ID!) {
        product(id: $id) {
            variants {
                id
                purchasable {
                    isPurchasable
                    reason
                }
            }
        }
    }
`);

const createDraftOrderDocument = adminGraphql(`
    mutation CreateDraftOrderForPurchasable {
        createDraftOrder {
            id
        }
    }
`);

const addItemToDraftOrderDocument = adminGraphql(`
    mutation AddItemToDraftOrderForPurchasable($orderId: ID!, $input: AddItemToDraftOrderInput!) {
        addItemToDraftOrder(orderId: $orderId, input: $input) {
            ... on Order {
                id
            }
            ... on ErrorResult {
                errorCode
                message
            }
            ... on VariantNotPurchasableError {
                productVariantId
                reason
            }
        }
    }
`);

describe('ProductVariant.purchasable', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function adminPurchasable(id: string, currencyCode?: CurrencyCode) {
        const { productVariant } = await adminClient.query(
            adminPurchasableDocument,
            { id },
            currencyCode ? inCurrencyMarket(currencyCode) : undefined,
        );
        return productVariant;
    }

    async function shopPurchasable(variantId: string) {
        const { product } = await shopClient.query(shopPurchasableDocument, { id: 'T_1' });
        return product?.variants.find(v => v.id === variantId)?.purchasable;
    }

    it('is purchasable with a price and stock', async () => {
        expect(await adminPurchasable('T_1')).toEqual({
            id: 'T_1',
            price: 129900,
            priceWithTax: 155880,
            purchasable: { isPurchasable: true, reason: null },
        });
        expect(await shopPurchasable('T_1')).toEqual({ isPurchasable: true, reason: null });
    });

    it('gives PRICE_MISSING in the Admin API for a variant with no price in the currency', async () => {
        const gbpMarket = await createMarket(adminClient, {
            storeId: 'T_1',
            code: currencyMarketCode(CurrencyCode.GBP),
            currencyCode: CurrencyCode.GBP,
            defaultTaxZoneId: 'T_1',
            defaultShippingZoneId: 'T_1',
        });
        try {
            expect(await adminPurchasable('T_1', CurrencyCode.GBP)).toEqual({
                id: 'T_1',
                price: null,
                priceWithTax: null,
                purchasable: { isPurchasable: false, reason: 'PRICE_MISSING' },
            });
        } finally {
            await adminClient.query(deleteMarketDocument, { id: gbpMarket.id });
        }
    });

    it('gives OUT_OF_STOCK for a tracked variant with no saleable stock, in both APIs', async () => {
        await adminClient.query(updateProductVariantsDocument, {
            input: [{ id: 'T_2', trackInventory: GlobalFlag.TRUE, stockOnHand: 0 }],
        });

        expect((await adminPurchasable('T_2'))?.purchasable).toEqual({
            isPurchasable: false,
            reason: 'OUT_OF_STOCK',
        });
        expect(await shopPurchasable('T_2')).toEqual({ isPurchasable: false, reason: 'OUT_OF_STOCK' });
    });

    it('gives NOT_LISTED in the Admin API for a disabled variant', async () => {
        await adminClient.query(updateProductVariantsDocument, { input: [{ id: 'T_3', enabled: false }] });

        expect((await adminPurchasable('T_3'))?.purchasable).toEqual({
            isPurchasable: false,
            reason: 'NOT_LISTED',
        });
    });

    it('addItemToOrder returns UNAVAILABLE for a disabled variant, with no line added', async () => {
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_3',
            quantity: 1,
        });

        expect(addItemToOrder).toEqual({
            errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
            message: 'The ProductVariant cannot be bought: it is not available',
            productVariantId: 'T_3',
            reason: 'UNAVAILABLE',
        });
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);
        expect(activeOrder?.lines ?? []).toEqual([]);
    });

    it('addItemToDraftOrder returns NOT_LISTED in the Admin API', async () => {
        const { createDraftOrder } = await adminClient.query(createDraftOrderDocument);
        const { addItemToDraftOrder } = await adminClient.query(addItemToDraftOrderDocument, {
            orderId: createDraftOrder.id,
            input: { productVariantId: 'T_3', quantity: 1 },
        });

        expect(addItemToDraftOrder).toEqual({
            errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
            message: 'The ProductVariant cannot be bought: it is not enabled in this Store',
            productVariantId: 'T_3',
            reason: 'NOT_LISTED',
        });
    });
});

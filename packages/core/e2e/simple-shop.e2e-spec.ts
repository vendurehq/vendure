import { LanguageCode } from '@vendure/common/lib/generated-types';
import { createTestEnvironment } from '@vendure/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import { createProductDocument, createProductVariantsDocument } from './graphql/shared-definitions';
import { addItemToOrderDocument, setCustomerDocument } from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

const shopProductDocument = shopGraphql(`
    query SimpleShopProduct($slug: String!) {
        product(slug: $slug) {
            id
            variants {
                id
                price
                priceWithTax
                currencyCode
            }
        }
    }
`);

/**
 * A single-Store shop works as in v3: a product created with a plain price is sold at that price,
 * without any call that mentions Listings, catalog pools or price lists.
 */
describe('A simple shop', () => {
    const { server, adminClient, shopClient } = createTestEnvironment({
        ...testConfig(),
        paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
    });

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    let variantId: string;

    it('creates a product and a variant with a plain price', async () => {
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [
                    { languageCode: LanguageCode.en, name: 'Teapot', slug: 'teapot', description: '' },
                ],
            },
        });
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'TEAPOT',
                    price: 1500,
                    stockOnHand: 10,
                    translations: [{ languageCode: LanguageCode.en, name: 'Teapot' }],
                },
            ],
        });
        const [variant] = createProductVariants;
        expect(variant).toMatchObject({ price: 1500 });
        variantId = (variant as { id: string }).id;
    });

    it('shows the price in the Shop API', async () => {
        const { product } = await shopClient.query(shopProductDocument, { slug: 'teapot' });
        expect(product?.variants).toEqual([
            expect.objectContaining({ id: variantId, price: 1500, currencyCode: 'USD' }),
        ]);
    });

    it('sells it at that price', async () => {
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: variantId,
            quantity: 2,
        });
        expect(addItemToOrder).toMatchObject({ total: 3000, currencyCode: 'USD' });

        await shopClient.query(setCustomerDocument, {
            input: { emailAddress: 'guest@test.com', firstName: 'Guest', lastName: 'Buyer' },
        });
        await proceedToArrangingPayment(shopClient, 0);
        const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);

        expect(order.state).toBe('PaymentSettled');
        expect(order.lines.map(l => ({ unitPrice: l.unitPrice, quantity: l.quantity }))).toEqual([
            { unitPrice: 1500, quantity: 2 },
        ]);
    });
});

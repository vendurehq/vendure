/* eslint-disable @typescript-eslint/no-non-null-assertion */
/**
 * #2908: granular `trackInventory` controls with the DefaultStockLocationStrategy, the strategy
 * core configures by default. The MultiStoreStockLocationStrategy is covered by
 * stock-control-granular-tracking.e2e-spec.ts.
 */
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { DefaultStockLocationStrategy, mergeConfig } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import {
    updateVariantDocument,
    getStockDocument,
    createStockLocationDocument,
    cancelOrderStateDocument,
} from './graphql/shared-definitions';
import {
    setCustomerResultDocument,
    addItemDocument,
    setAddressDocument,
    eligibleShippingDocument,
    setShippingDocument,
    transitionDocument,
    addPaymentIdStateDocument,
} from './graphql/shop-definitions';
describe('Stock control: granular trackInventory (DefaultStockLocationStrategy)', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            catalogOptions: { stockLocationStrategy: new DefaultStockLocationStrategy() },
        }),
    );
    const defaultLocationId = 'T_1';
    let untrackedLocationId: string;
    let orderCounter = 0;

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
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-stock-control-multi.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        const { createStockLocation } = await adminClient.query(createStockLocationDocument, {
            input: { name: 'Drop-ship supplier' },
        });
        untrackedLocationId = createStockLocation.id;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function getStock(variantId: string) {
        const { productVariant } = await adminClient.query(getStockDocument, { id: variantId });
        return productVariant!;
    }

    function levelAt(variant: Awaited<ReturnType<typeof getStock>>, locationId: string) {
        return variant.stockLevels.find(l => l.stockLocationId === locationId);
    }

    async function setVariant(variantId: string, input: Record<string, unknown>) {
        await adminClient.query(updateVariantDocument, { input: [{ id: variantId, ...input } as any] });
    }

    async function placeOrder(variantId: string, quantity: number) {
        await shopClient.asAnonymousUser();
        const { addItemToOrder } = await shopClient.query(addItemDocument, {
            productVariantId: variantId,
            quantity,
        });
        if (!('lines' in addItemToOrder)) {
            throw new Error(`addItemToOrder failed: ${JSON.stringify(addItemToOrder)}`);
        }
        orderCounter++;
        await shopClient.query(setCustomerResultDocument, {
            input: {
                emailAddress: `granular-default-${orderCounter}@test.com`,
                firstName: 'Granular',
                lastName: `Default${orderCounter}`,
            },
        });
        await shopClient.query(setAddressDocument, {
            input: { streetLine1: '1 Test St', countryCode: 'GB' },
        });
        const { eligibleShippingMethods } = await shopClient.query(eligibleShippingDocument);
        await shopClient.query(setShippingDocument, {
            shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
        });
        await shopClient.query(transitionDocument, { state: 'ArrangingPayment' });
        const { addPaymentToOrder } = await shopClient.query(addPaymentIdStateDocument, {
            input: { method: testSuccessfulPaymentMethod.code, metadata: {} },
        });
        if (!('state' in addPaymentToOrder) || addPaymentToOrder.state !== 'PaymentSettled') {
            throw new Error(`addPaymentToOrder failed: ${JSON.stringify(addPaymentToOrder)}`);
        }
        return addPaymentToOrder.id;
    }

    // #2908 — tracked stock is used first; an untracked StockLevel only takes the overflow, so
    // the warehouse stock is still counted down
    it('allocates tracked stock first and sends the overflow to the untracked location', async () => {
        await setVariant('T_1', {
            trackInventory: 'TRUE',
            stockLevels: [
                { stockLocationId: defaultLocationId, stockOnHand: 2 },
                { stockLocationId: untrackedLocationId, stockOnHand: 0, trackInventory: 'FALSE' },
            ],
        });

        const orderId = await placeOrder('T_1', 5);

        const variant = await getStock('T_1');
        expect(levelAt(variant, defaultLocationId)).toMatchObject({ stockOnHand: 2, stockAllocated: 2 });
        expect(levelAt(variant, untrackedLocationId)).toMatchObject({ stockOnHand: 0, stockAllocated: 0 });

        const { cancelOrder } = await adminClient.query(cancelOrderStateDocument, { input: { orderId } });
        expect((cancelOrder as any).state).toBe('Cancelled');
        expect(levelAt(await getStock('T_1'), defaultLocationId)!.stockAllocated).toBe(0);
    });

    // #2908 — the release follows the tracked state recorded at allocation, not the current flag
    it('tracked at allocation, untracked at release: stockAllocated returns to its start value', async () => {
        await setVariant('T_2', {
            trackInventory: 'TRUE',
            stockLevels: [{ stockLocationId: defaultLocationId, stockOnHand: 10 }],
        });
        const orderId = await placeOrder('T_2', 3);
        expect(levelAt(await getStock('T_2'), defaultLocationId)!.stockAllocated).toBe(3);

        await setVariant('T_2', { trackInventory: 'FALSE' });
        const { cancelOrder } = await adminClient.query(cancelOrderStateDocument, { input: { orderId } });
        expect((cancelOrder as any).state).toBe('Cancelled');

        expect(levelAt(await getStock('T_2'), defaultLocationId)!.stockAllocated).toBe(0);
    });

    // #2908 — a variant that is untracked everywhere can be sold beyond its stock and allocates
    // nothing against it
    it('an untracked variant is allocated without touching stockAllocated', async () => {
        await setVariant('T_3', {
            trackInventory: 'FALSE',
            stockLevels: [{ stockLocationId: defaultLocationId, stockOnHand: 1 }],
        });
        await placeOrder('T_3', 4);
        expect(levelAt(await getStock('T_3'), defaultLocationId)).toMatchObject({
            stockOnHand: 1,
            stockAllocated: 0,
        });
    });
});

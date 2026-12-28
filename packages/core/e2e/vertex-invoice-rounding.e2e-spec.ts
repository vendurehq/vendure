import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { mergeConfig } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FakeVertexTaxLineStrategy, texasAustin } from './fixtures/vertex/fake-vertex-tax';
import { graphql } from './graphql/graphql-shop';
const ADD_ITEM = graphql(`
    mutation VertexAddItem($productVariantId: ID!, $quantity: Int!) {
        addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
            ... on Order {
                subTotal
                subTotalWithTax
                totalWithTax
                surcharges {
                    sku
                }
                taxSummary {
                    description
                    taxRate
                    taxBase
                    taxTotal
                }
                lines {
                    productVariant {
                        sku
                    }
                    proratedLinePrice
                    proratedLinePriceWithTax
                    taxLines {
                        description
                        taxRate
                        amount
                    }
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

/**
 * VTX-1 (OSS-1825): Vertex rounds each jurisdiction's tax once on the invoice total. The tax engine
 * spreads it over the lines by largest remainder, so there is no rounding part and the lines add up
 * to what Vertex charges.
 */
describe('Vertex-style invoice rounding (VTX-1)', () => {
    const vertex = new FakeVertexTaxLineStrategy(texasAustin);
    const { server, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), { taxOptions: { taxLineCalculationStrategy: vertex } }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-sap.csv'),
            customerCount: 1,
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('rounds per jurisdiction on the invoice and spreads the tax over the lines', async () => {
        await shopClient.asAnonymousUser();
        await shopClient.query(ADD_ITEM, { productVariantId: 'T_3', quantity: 2 }); // NUT 2.02
        await shopClient.query(ADD_ITEM, { productVariantId: 'T_2', quantity: 2 }); // SCREW 2.48
        const { addItemToOrder } = await shopClient.query(ADD_ITEM, {
            productVariantId: 'T_4', // BOTTLE 10.00
            quantity: 1,
        });
        // the item is purchasable, so the union resolves to Order
        const order = addItemToOrder as Extract<typeof addItemToOrder, { lines: unknown }>;
        const skus = ['NUT', 'SCREW', 'BOTTLE'];
        const lines = skus.map(sku => order.lines.find((l: any) => l.productVariant.sku === sku));
        const nets = lines.map((l: any) => l.proratedLinePrice);
        expect(nets).toEqual([202, 248, 1000]);
        const byJurisdiction = (name: string) =>
            lines.map((l: any) => l.taxLines.find((t: any) => t.description === name).amount);

        // Rounded per line, the tax would be 92 + 14 + 12 = 1.18. On the invoice it's 91 + 15 + 11.
        expect(vertex.invoices.at(-1)).toEqual([
            { jurisdiction: 'Texas', base: 1450, tax: 91 },
            { jurisdiction: 'Travis County', base: 1450, tax: 15 },
            { jurisdiction: 'Austin MTA', base: 1450, tax: 11 },
        ]);
        for (const { name, rate } of texasAustin) {
            const amounts = byJurisdiction(name);
            const invoiceTax = vertex.invoices.at(-1)?.find(i => i.jurisdiction === name)?.tax;
            expect(amounts.reduce((a: number, b: number) => a + b, 0)).toBe(invoiceTax);
            // Each line is within a cent of its exact share.
            amounts.forEach((amount: number, i: number) =>
                expect(Math.abs(amount - (nets[i] * rate) / 100)).toBeLessThan(1),
            );
        }
        // No ties in these two, so the spread is exact.
        expect(byJurisdiction('Travis County')).toEqual([2, 3, 10]);
        expect(byJurisdiction('Austin MTA')).toEqual([2, 2, 7]);

        // The gross chain adds up, there is no rounding part, and the summary is Vertex's invoice.
        for (const l of order.lines) {
            const tax = l.taxLines.reduce((a: number, t: any) => a + t.amount, 0);
            expect(l.proratedLinePriceWithTax).toBe(l.proratedLinePrice + tax);
        }
        expect(order.surcharges).toEqual([]);
        expect(order.subTotalWithTax).toBe(1450 + 117);
        expect(order.taxSummary).toEqual([
            { description: 'Texas', taxRate: 6.25, taxBase: 1450, taxTotal: 91 },
            { description: 'Travis County', taxRate: 1, taxBase: 1450, taxTotal: 15 },
            { description: 'Austin MTA', taxRate: 0.75, taxBase: 1450, taxTotal: 11 },
        ]);
    });
});

import { composeStrategy, DefaultOrderPricingStrategy, mergeConfig } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { defaultFakeSapConfig, FakeSapConfig, FakeSapErp } from './fixtures/sap/fake-sap-erp';
import { sap, SapDocumentLayer, SapLinePriceStrategy, SapTaxLineStrategy } from './fixtures/sap/sap-pricing';

/**
 * Spike B (OSS-1606): an SAP-style ERP strategy against a deterministic fake SAP, using the v4
 * pricing hooks (RFC OSS-1571, 6.2). Case IDs refer to RFC section 7.
 */

const JAN = 'T_1';
const SCREW = 'T_2';
const NUT = 'T_3';

const materials: FakeSapConfig['materials'] = {
    JAN: { rate: 3989750, taxCode: 'A5' },
    SCREW: { rate: 1235, taxCode: 'A19', group: 'G1' },
    NUT: { rate: 1010, taxCode: 'A19', group: 'G1' },
    BOTTLE: { rate: 1000, taxCode: 'A19', deposit: 25, depositTaxCode: 'A0', cost: 40 },
    GIFT: { rate: 5000, taxCode: 'A19' },
    REJECTED: { rate: 500, taxCode: 'A19' },
};
const baseConfig = () => defaultFakeSapConfig({ materials });

export const ORDER_FIELDS = `
    id
    code
    state
    subTotal
    subTotalWithTax
    surchargeTotal
    surchargeTotalWithTax
    total
    totalWithTax
    pricingStatus
    surcharges { sku type description price priceWithTax taxLines { amount } }
    taxSummary { description taxRate taxBase taxTotal }
    lines {
        id
        quantity
        productVariant { sku }
        unitPrice
        linePrice
        linePriceWithTax
        discountedLinePrice
        proratedLinePrice
        proratedLinePriceWithTax
        discounts { adjustmentSource type amount amountWithTax }
        charges { adjustmentSource description amount amountWithTax taxLines { taxRate amount } }
        taxLines { description taxRate amount }
    }
`;

const ACTIVE_ORDER = gql`
    query SapActiveOrder { activeOrder { ${ORDER_FIELDS} } }
`;
const ADD_ITEM = gql`
    mutation SapAddItem($productVariantId: ID!, $quantity: Int!) {
        addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
            ... on Order { ${ORDER_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const ADJUST_LINE = gql`
    mutation SapAdjustLine($orderLineId: ID!, $quantity: Int!) {
        adjustOrderLine(orderLineId: $orderLineId, quantity: $quantity) {
            ... on Order { ${ORDER_FIELDS} }
            ... on ErrorResult { errorCode message }
        }
    }
`;

describe('SAP-style ERP pricing (spike B)', () => {
    sap.erp = new FakeSapErp(baseConfig());
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            orderOptions: {
                orderItemPriceCalculationStrategy: new SapLinePriceStrategy() as any,
                orderPricingStrategy: composeStrategy(SapDocumentLayer, new DefaultOrderPricingStrategy()),
            },
            taxOptions: { taxLineCalculationStrategy: new SapTaxLineStrategy() },
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                taxRates: [
                    { name: 'Standard Tax', percentage: 19 },
                    { name: 'Reduced Tax', percentage: 5 },
                    { name: 'Zero Tax', percentage: 0 },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-sap.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(async () => {
        sap.erp.config = baseConfig();
        sap.erp.calls = [];
        await shopClient.asAnonymousUser();
    });

    async function add(productVariantId: string, quantity: number) {
        const { addItemToOrder } = await shopClient.query(ADD_ITEM, { productVariantId, quantity });
        if (addItemToOrder.errorCode) {
            throw new Error(addItemToOrder.message);
        }
        return addItemToOrder;
    }
    async function adjust(orderLineId: string, quantity: number) {
        const { adjustOrderLine } = await shopClient.query(ADJUST_LINE, { orderLineId, quantity });
        if (adjustOrderLine.errorCode) {
            throw new Error(adjustOrderLine.message);
        }
        return adjustOrderLine;
    }
    const line = (order: any, sku: string) => order.lines.find((l: any) => l.productVariant.sku === sku);

    it('SAP-1: stores the line total 24.70 for 20 × 1.235; the unit price is for display', async () => {
        const order = await add(SCREW, 20);
        const screw = line(order, 'SCREW');
        expect(screw.linePrice).toBe(2470);
        expect(screw.unitPrice).toBe(124);
        // MWST 19% of 24.70 = 4.693
        expect(screw.taxLines).toEqual([{ description: 'MWST A19', taxRate: 19, amount: 469 }]);
        // 29.39 is rounded to 29.40 by DIFF (rounding unit 0.05)
        expect(order.totalWithTax).toBe(2940);
    });

    it('SAP-1 with a pricing unit: 12.35 per 10 gives the same line total', async () => {
        sap.erp.configure({ pricingUnit: 'per-10' });
        const order = await add(SCREW, 20);
        expect(line(order, 'SCREW').linePrice).toBe(2470);
    });

    it('SAP-2: 20 × 1.01 less 5% stores 19.19, with the discount as its own part', async () => {
        sap.erp.configure({ groupScales: { G1: [{ minQuantity: 20, percent: 5 }] } });
        const order = await add(NUT, 20);
        const nut = line(order, 'NUT');
        expect(nut.linePrice).toBe(2020);
        expect(nut.discounts).toEqual([
            { adjustmentSource: 'erp:ZGRP', type: 'PROMOTION', amount: -101, amountWithTax: -120 },
        ]);
        expect(nut.proratedLinePrice).toBe(1919);
        // 19% of 19.19 = 3.6461; the gross chain adds up: 24.04 - 1.20 = 22.84 = 19.19 + 3.65
        expect(nut.linePriceWithTax + nut.discounts[0].amountWithTax).toBe(nut.proratedLinePriceWithTax);
        expect(nut.proratedLinePriceWithTax).toBe(1919 + 365);
    });

    it('SAP-15: a change to one line reprices another, because SAP gets every line', async () => {
        sap.erp.configure({ groupScales: { G1: [{ minQuantity: 20, percent: 5 }] } });
        await add(NUT, 10);
        let order = await add(SCREW, 10);
        // 10 + 10 units of group G1 reach the scale: both lines get 5% off.
        expect(line(order, 'NUT').discounts.map((d: any) => d.amount)).toEqual([-51]);
        expect(line(order, 'SCREW').discounts.map((d: any) => d.amount)).toEqual([-62]);
        expect(sap.erp.calls.at(-1)?.items).toBe(2);

        order = await adjust(line(order, 'SCREW').id, 5);
        // The nut line didn't change, but its group scale is gone.
        expect(line(order, 'NUT').discounts).toEqual([]);
        expect(line(order, 'NUT').proratedLinePrice).toBe(1010);
    });

    it('SAP-13: a header discount is stored as SAP split it, and not spread again', async () => {
        sap.erp.configure({ headerDiscount: 1000 });
        await add(NUT, 10);
        const order = await add(SCREW, 20);
        const shares = [line(order, 'NUT'), line(order, 'SCREW')].map((l: any) => l.discounts[0]);
        expect(shares.map((s: any) => s.adjustmentSource)).toEqual(['erp:HB00', 'erp:HB00']);
        expect(shares.map((s: any) => s.type)).toEqual([
            'DISTRIBUTED_ORDER_PROMOTION',
            'DISTRIBUTED_ORDER_PROMOTION',
        ]);
        // Split by value, 10.10 and 24.70, with the rest on the largest item.
        expect(shares.map((s: any) => s.amount)).toEqual([-290, -710]);
        expect(order.subTotal).toBe(1010 + 2470 - 1000);
    });

    it('asks SAP once per pricing run when no Vendure promotion applies', async () => {
        await add(SCREW, 20);
        expect(sap.erp.calls).toEqual([{ kind: 'simulate', items: 1 }]);
    });

    describe("Jan's 199.50 (SAP-3)", () => {
        it('as MWST 199.49 plus DIFF 0.01: DIFF is one rounding surcharge without tax lines', async () => {
            const order = await add(JAN, 1);
            const jan = line(order, 'JAN');
            expect(jan.taxLines).toEqual([{ description: 'MWST A5', taxRate: 5, amount: 19949 }]);
            expect(order.surcharges).toEqual([
                {
                    sku: 'SAP-DIFF',
                    type: 'rounding',
                    description: 'Rounding difference (DIFF)',
                    price: 1,
                    priceWithTax: 1,
                    taxLines: [],
                },
            ]);
            expect(order.subTotal).toBe(398975);
            expect(order.totalWithTax).toBe(418925);
        });

        it('as the MWST amount 199.50: no rounding part', async () => {
            sap.erp.configure({ taxMode: 'mwst-rounded' });
            const order = await add(JAN, 1);
            expect(line(order, 'JAN').taxLines[0].amount).toBe(19950);
            expect(order.surcharges).toEqual([]);
            expect(order.totalWithTax).toBe(418925);
        });
    });
});

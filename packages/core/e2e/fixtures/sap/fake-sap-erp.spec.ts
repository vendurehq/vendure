import { describe, expect, it } from 'vitest';

import { defaultFakeSapConfig, FakeSapErp, splitHeaderCondition } from './fake-sap-erp';

const materials = {
    JAN: { rate: 3989750, taxCode: 'A5' }, // 3,989.75, Jan's example
    SCREW: { rate: 1235, taxCode: 'A19', group: 'G1' }, // 1.235 per piece (SAP-1)
    NUT: { rate: 1010, taxCode: 'A19', group: 'G1' }, // 1.01 (SAP-2)
    BOTTLE: { rate: 1000, taxCode: 'A19', deposit: 25, depositTaxCode: 'A19', cost: 40 },
    GIFT: { rate: 5000, taxCode: 'A19' },
};

describe('FakeSapErp', () => {
    it('SAP-3: MWST 199.49 plus DIFF 0.01 with a rounding unit of 0.05', () => {
        const erp = new FakeSapErp(defaultFakeSapConfig({ materials }));
        const result = erp.simulate([{ itemId: '1', material: 'JAN', quantity: 1 }]);
        expect(result.items[0].netValue).toBe(398975);
        expect(result.items[0].taxValue).toBe(19949);
        expect(result.header.diff).toBe(1);
        expect(result.header.finalAmount).toBe(418925);
    });

    it('SAP-3: 199.50 as the MWST amount itself', () => {
        const erp = new FakeSapErp(defaultFakeSapConfig({ materials, taxMode: 'mwst-rounded' }));
        const result = erp.simulate([{ itemId: '1', material: 'JAN', quantity: 1 }]);
        expect(result.items[0].taxValue).toBe(19950);
        expect(result.header.diff).toBe(0);
        expect(result.header.finalAmount).toBe(418925);
    });

    it('SAP-1: 20 × 1.235 = 24.70, per piece or per 10', () => {
        for (const pricingUnit of ['per-piece', 'per-10'] as const) {
            const erp = new FakeSapErp(defaultFakeSapConfig({ materials, pricingUnit }));
            const item = erp.simulate([{ itemId: '1', material: 'SCREW', quantity: 20 }]).items[0];
            expect(item.netValue).toBe(2470);
            expect(item.conditions[0]).toMatchObject({
                type: 'PR00',
                per: pricingUnit === 'per-10' ? 10 : 1,
            });
        }
    });

    it('SAP-2 and SAP-15: a group scale over the material group moves another item', () => {
        const erp = new FakeSapErp(
            defaultFakeSapConfig({ materials, groupScales: { G1: [{ minQuantity: 20, percent: 5 }] } }),
        );
        const alone = erp.simulate([{ itemId: '1', material: 'NUT', quantity: 10 }]);
        expect(alone.items[0].netValue).toBe(1010);
        const together = erp.simulate([
            { itemId: '1', material: 'NUT', quantity: 10 },
            { itemId: '2', material: 'SCREW', quantity: 10 },
        ]);
        // 10 × 1.01 = 10.10, less 5% = 9.595, so 9.59 after rounding the discount to 0.51
        expect(together.items[0].conditions.find(c => c.type === 'ZGRP')?.value).toBe(-51);
        expect(together.items[0].netValue).toBe(959);
        const twenty = erp.simulate([{ itemId: '1', material: 'NUT', quantity: 20 }]);
        expect(twenty.items[0].netValue).toBe(1919);
    });

    it('SAP-13: a header discount is split by value, the rest to the largest item', () => {
        expect(splitHeaderCondition(-1000, [100, 100, 100])).toEqual([-334, -333, -333]);
        const erp = new FakeSapErp(defaultFakeSapConfig({ materials, headerDiscount: 1000 }));
        const result = erp.simulate([
            { itemId: '1', material: 'NUT', quantity: 10 },
            { itemId: '2', material: 'GIFT', quantity: 1 },
        ]);
        const hb00 = result.items.map(i => i.conditions.find(c => c.type === 'HB00')?.value);
        expect((hb00[0] ?? 0) + (hb00[1] ?? 0)).toBe(-1000);
    });

    it('keeps statistical conditions out of the value and prices a deposit with its own tax', () => {
        const erp = new FakeSapErp(defaultFakeSapConfig({ materials }));
        const item = erp.simulate([{ itemId: '1', material: 'BOTTLE', quantity: 6 }]).items[0];
        expect(item.conditions.find(c => c.type === 'VPRS')).toMatchObject({ statistical: true });
        expect(item.netValue).toBe(600);
        expect(item.depositValue).toBe(150);
        expect(item.depositTax).toBe(29);
    });

    it('free goods: inclusive as NRAB, exclusive as a TANN item', () => {
        const rule = { material: 'NUT', per: 10, free: 1, freeMaterial: 'GIFT' };
        const inclusive = new FakeSapErp(
            defaultFakeSapConfig({
                materials,
                freeGoods: 'inclusive',
                freeGoodsRule: { ...rule, freeMaterial: undefined },
            }),
        ).simulate([{ itemId: '1', material: 'NUT', quantity: 10 }]);
        expect(inclusive.items[0].conditions.find(c => c.type === 'NRAB')?.value).toBe(-101);
        expect(inclusive.freeGoods).toEqual([]);

        const erp = new FakeSapErp(
            defaultFakeSapConfig({ materials, freeGoods: 'exclusive', freeGoodsRule: rule }),
        );
        const first = erp.simulate([{ itemId: '1', material: 'NUT', quantity: 20 }]);
        expect(first.freeGoods).toEqual([{ mainItemId: '1', material: 'GIFT', quantity: 2 }]);
        const second = erp.simulate([
            { itemId: '1', material: 'NUT', quantity: 20 },
            { itemId: '2', material: 'GIFT', quantity: 2, freeGoodsFor: '1' },
        ]);
        expect(second.items[1]).toMatchObject({ itemCategory: 'TANN', netValue: 0, taxValue: 0 });
    });

    it('SAP-12: a type D credit memo applies the copied rate, 9 × 1.235 = 11.12', () => {
        const erp = new FakeSapErp(defaultFakeSapConfig({ materials }));
        const item = erp.simulate([{ itemId: '1', material: 'SCREW', quantity: 20 }]).items[0];
        expect(erp.creditMemo(item, 9).netValue).toBe(1112);
        expect(erp.creditMemo(item, 11).netValue).toBe(1359);
    });

    it('rejects items and can be down', () => {
        const erp = new FakeSapErp(defaultFakeSapConfig({ materials, rejectedMaterials: ['GIFT'] }));
        const result = erp.simulate([{ itemId: '1', material: 'GIFT', quantity: 1 }]);
        expect(result.items[0].rejected).toBe(true);
        erp.configure({ down: true });
        expect(() => erp.simulate([])).toThrow('SAP is not available');
    });

    it('answers the same for the same request', () => {
        const erp = new FakeSapErp(
            defaultFakeSapConfig({
                materials,
                headerDiscount: 333,
                groupScales: { G1: [{ minQuantity: 5, percent: 3 }] },
            }),
        );
        const request = [
            { itemId: '1', material: 'NUT', quantity: 7 },
            { itemId: '2', material: 'SCREW', quantity: 13 },
        ];
        const first = JSON.stringify(erp.simulate(request));
        for (let i = 0; i < 5; i++) {
            expect(JSON.stringify(erp.simulate(request))).toBe(first);
        }
    });
});

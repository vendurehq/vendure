/**
 * A deterministic fake of SAP SD pricing. It answers like the pricing simulation of a sales order:
 * one pricing procedure per item, with conditions, then a header. It has no Vendure imports, so it
 * can be unit tested on its own.
 *
 * Amounts are minor units (cents). Condition rates for prices are in thousandths of the currency
 * unit, so 1.235 is 1235.
 *
 * Three points of SAP's behaviour are still to confirm with an SAP team, so each is a switch in
 * {@link FakeSapConfig}, and the tests run with both answers (OSS-1825):
 * - `taxMode`: is 199.50 the MWST amount itself, or MWST 199.49 plus DIFF 0.01?
 * - `pricingUnit`: is 1.235 kept per piece, or as 12.35 per 10 pieces?
 * - `freeGoods`: none, inclusive (NRAB on the same item) or exclusive (a TANN item)?
 */

export type SapTaxMode = 'mwst-plus-diff' | 'mwst-rounded';
export type SapPricingUnit = 'per-piece' | 'per-10';
export type SapFreeGoodsMode = 'none' | 'inclusive' | 'exclusive';

export interface SapMaterial {
    /** PR00 rate per piece, in thousandths of the currency unit. */
    rate: number;
    taxCode: string;
    /** Material pricing group, for group scales (ZGRP). */
    group?: string;
    /** Deposit per piece (DEPO), in minor units, taxed with its own code. */
    deposit?: number;
    depositTaxCode?: string;
    /** Cost per piece (VPRS), a statistical condition that never counts. */
    cost?: number;
}

export interface FakeSapConfig {
    taxMode: SapTaxMode;
    pricingUnit: SapPricingUnit;
    freeGoods: SapFreeGoodsMode;
    /** T001R rounding unit for the final amount, in minor units. SAP-3 assumes 0.05. */
    roundingUnit: number;
    materials: Record<string, SapMaterial>;
    taxRates: Record<string, number>;
    /**
     * The tax code of the freight and of the order's surcharges. Without it they are taxed at the
     * rate Vendure gives them.
     */
    freightTaxCode?: string;
    /** Group scale: a discount by the total quantity of the items in a material pricing group. */
    groupScales?: Record<string, Array<{ minQuantity: number; percent: number }>>;
    /** HB00: an absolute header discount, spread over the items by value. */
    headerDiscount?: number;
    /** HM00: an absolute header surcharge, spread over the items by value. A line charge in Vendure. */
    headerSurcharge?: number;
    /** Free goods (NA00): for each `per` units of `material`, `free` units of `freeMaterial`. */
    freeGoodsRule?: { material: string; per: number; free: number; freeMaterial?: string };
    /** Materials SAP rejects (a reason for rejection on the item). */
    rejectedMaterials?: string[];
    /** The ERP is down: every call throws. */
    down?: boolean;
    /**
     * SAP-5: the FI document's header differs from the sum of the SD items, and the difference is
     * booked with its own tax (G1). Net and tax in minor units.
     */
    fiHeaderDifference?: { net: number; tax: number; taxCode: string };
}

export interface SapRequestItem {
    itemId: string;
    material: string;
    quantity: number;
    /** A discount the shop gives (a Vendure promotion), sent as condition ZVEN. Zero or negative. */
    externalDiscount?: number;
    /** Set on a TANN item: the item ID of the main item it is free with. */
    freeGoodsFor?: string;
}

export interface SapCondition {
    type: string;
    /** For a price, the rate in thousandths per `per` pieces. For a percentage, the percent. */
    rate?: number;
    per?: number;
    value: number;
    statistical?: boolean;
    taxCode?: string;
}

export interface SapItem {
    itemId: string;
    material: string;
    quantity: number;
    itemCategory: 'TAN' | 'TANN';
    rejected?: boolean;
    conditions: SapCondition[];
    /** The value of PR00, before discounts and surcharges. */
    grossValue: number;
    /** After every non-statistical condition except tax and deposit. */
    netValue: number;
    taxValue: number;
    depositValue: number;
    depositTax: number;
}

export interface SapPricingResult {
    items: SapItem[];
    header: {
        netValue: number;
        taxValue: number;
        /** DIFF: the final amount rounded to the rounding unit, minus the unrounded amount. */
        diff: number;
        finalAmount: number;
        /** SAP-5: the FI header's difference from the items, with its own tax. */
        fiDifference?: { net: number; tax: number; taxRate: number };
    };
    /** Exclusive free goods SAP determined: the TANN items the document should have. */
    freeGoods: Array<{ mainItemId: string; material: string; quantity: number }>;
}

export class SapUnavailableError extends Error {
    constructor() {
        super('SAP is not available');
    }
}

/** Commercial rounding, half away from zero, as SAP rounds condition values. */
export function sapRound(value: number): number {
    return Math.sign(value) * Math.round(Math.abs(value) + 1e-9);
}

/**
 * Splits an absolute header condition over the items by value. The rest after rounding goes to
 * the largest item, as SAP splits absolute header conditions.
 */
export function splitHeaderCondition(amount: number, weights: number[]): number[] {
    const total = weights.reduce((a, b) => a + b, 0);
    if (!total) {
        return weights.map(() => 0);
    }
    const shares = weights.map(w => sapRound((amount * w) / total));
    const rest = amount - shares.reduce((a, b) => a + b, 0);
    const largest = weights.indexOf(Math.max(...weights));
    shares[largest] += rest;
    return shares;
}

export class FakeSapErp {
    /** Every pricing call, in order, for tests that count ERP calls. */
    calls: Array<{ kind: 'simulate' | 'credit-memo'; items: number }> = [];

    constructor(public config: FakeSapConfig) {}

    configure(patch: Partial<FakeSapConfig>) {
        this.config = { ...this.config, ...patch };
    }

    /** The pricing simulation of a sales order (as BAPI_SALESORDER_SIMULATE). */
    simulate(items: SapRequestItem[]): SapPricingResult {
        const c = this.config;
        if (c.down) {
            throw new SapUnavailableError();
        }
        this.calls.push({ kind: 'simulate', items: items.length });
        const groupQuantity = new Map<string, number>();
        for (const item of items) {
            const group = this.material(item.material).group;
            if (group && !item.freeGoodsFor) {
                groupQuantity.set(group, (groupQuantity.get(group) ?? 0) + item.quantity);
            }
        }
        const priced = items.map(item => this.priceItem(item, groupQuantity));
        const active = priced.filter(i => !i.rejected);
        // Header conditions are split over the items by their value so far.
        const weights = active.map(i => i.netValue);
        if (c.headerDiscount) {
            splitHeaderCondition(-c.headerDiscount, weights).forEach((value, n) =>
                addCondition(active[n], { type: 'HB00', value }),
            );
        }
        if (c.headerSurcharge) {
            splitHeaderCondition(c.headerSurcharge, weights).forEach((value, n) =>
                addCondition(active[n], { type: 'HM00', value }),
            );
        }
        // ZVEN, the shop's own discount, comes after the header conditions in the pricing
        // procedure, so it doesn't move their split.
        for (const item of active) {
            const discount = items.find(i => i.itemId === item.itemId)?.externalDiscount;
            if (discount) {
                addCondition(item, { type: 'ZVEN', value: discount });
            }
            this.applyTax(item);
        }
        const netValue = sum(active.map(i => i.netValue + i.depositValue));
        const taxValue = sum(active.map(i => i.taxValue + i.depositTax));
        const unrounded = netValue + taxValue;
        const finalAmount =
            c.taxMode === 'mwst-plus-diff'
                ? sapRound(unrounded / c.roundingUnit) * c.roundingUnit
                : unrounded;
        return {
            items: priced,
            header: {
                netValue,
                taxValue,
                diff: finalAmount - unrounded,
                finalAmount,
                ...(c.fiHeaderDifference
                    ? {
                          fiDifference: {
                              net: c.fiHeaderDifference.net,
                              tax: c.fiHeaderDifference.tax,
                              taxRate: c.taxRates[c.fiHeaderDifference.taxCode],
                          },
                      }
                    : {}),
            },
            freeGoods: this.determineFreeGoods(items),
        };
    }

    /**
     * A credit memo with pricing type D: the condition rates are copied from the order and applied
     * to the returned quantity, so 9 × 1.235 is 11.115, rounded to 11.12 (SAP-12).
     */
    creditMemo(item: SapItem, quantity: number): SapItem {
        if (this.config.down) {
            throw new SapUnavailableError();
        }
        this.calls.push({ kind: 'credit-memo', items: 1 });
        const result: SapItem = {
            ...item,
            quantity,
            conditions: [],
            grossValue: 0,
            netValue: 0,
            taxValue: 0,
            depositValue: 0,
            depositTax: 0,
        };
        for (const condition of item.conditions) {
            if (condition.type === 'PR00') {
                const value = sapRound((quantity * (condition.rate ?? 0)) / ((condition.per ?? 1) * 10));
                result.grossValue = value;
                addCondition(result, { ...condition, value });
            } else if (condition.type === 'ZGRP' || condition.type === 'R100') {
                addCondition(result, {
                    ...condition,
                    value: sapRound((result.grossValue * (condition.rate ?? 0)) / 100),
                });
            } else if (condition.type === 'DEPO') {
                const value = sapRound((condition.value * quantity) / item.quantity);
                result.depositValue = value;
                result.conditions.push({ ...condition, value });
            } else if (!condition.statistical && condition.type !== 'MWST' && condition.type !== 'MWDP') {
                // Absolute conditions (HB00, HM00, ZVEN, NRAB) are copied pro rata.
                addCondition(result, {
                    ...condition,
                    value: sapRound((condition.value * quantity) / item.quantity),
                });
            }
        }
        this.applyTax(result);
        return result;
    }

    private material(code: string): SapMaterial {
        const material = this.config.materials[code];
        if (!material) {
            throw new Error(`Unknown material ${code}`);
        }
        return material;
    }

    private priceItem(item: SapRequestItem, groupQuantity: Map<string, number>): SapItem {
        const c = this.config;
        const material = this.material(item.material);
        const per = c.pricingUnit === 'per-10' ? 10 : 1;
        const rate = material.rate * per;
        const result: SapItem = {
            itemId: item.itemId,
            material: item.material,
            quantity: item.quantity,
            itemCategory: item.freeGoodsFor ? 'TANN' : 'TAN',
            conditions: [],
            grossValue: 0,
            netValue: 0,
            taxValue: 0,
            depositValue: 0,
            depositTax: 0,
        };
        if (c.rejectedMaterials?.includes(item.material)) {
            result.rejected = true;
            return result;
        }
        // PR00: quantity × rate / pricing unit. Rates are thousandths, values are cents.
        const pr00 = sapRound((item.quantity * rate) / (per * 10));
        result.grossValue = pr00;
        addCondition(result, { type: 'PR00', rate, per, value: pr00 });
        if (material.cost) {
            result.conditions.push({ type: 'VPRS', value: material.cost * item.quantity, statistical: true });
        }
        if (item.freeGoodsFor) {
            // A TANN item is free: R100 takes 100% off.
            addCondition(result, { type: 'R100', rate: -100, value: -pr00 });
        } else {
            const scale = (material.group && c.groupScales?.[material.group]) || [];
            const quantity = (material.group && groupQuantity.get(material.group)) || 0;
            const step = [...scale].reverse().find(s => quantity >= s.minQuantity);
            if (step) {
                addCondition(result, {
                    type: 'ZGRP',
                    rate: -step.percent,
                    value: sapRound((-pr00 * step.percent) / 100),
                });
            }
            const rule = c.freeGoodsRule;
            if (c.freeGoods === 'inclusive' && rule && rule.material === item.material) {
                const freeUnits = Math.floor(item.quantity / rule.per) * rule.free;
                if (freeUnits) {
                    // Inclusive free goods: the free units are part of the quantity, at no charge.
                    addCondition(result, {
                        type: 'NRAB',
                        value: -sapRound((pr00 * freeUnits) / item.quantity),
                    });
                }
            }
        }
        if (material.deposit) {
            result.depositValue = material.deposit * item.quantity;
            result.conditions.push({
                type: 'DEPO',
                value: result.depositValue,
                taxCode: material.depositTaxCode ?? material.taxCode,
            });
        }
        return result;
    }

    private applyTax(item: SapItem) {
        const c = this.config;
        const material = this.material(item.material);
        const rate = this.taxRate(material.taxCode);
        const exact = (item.netValue * rate) / 100;
        // In `mwst-rounded`, the tax condition itself is rounded to the rounding unit (199.4875 to
        // 199.50). In `mwst-plus-diff`, it's rounded to the cent and DIFF rounds the final amount.
        item.taxValue =
            c.taxMode === 'mwst-rounded'
                ? sapRound(exact / c.roundingUnit) * c.roundingUnit
                : sapRound(exact);
        item.conditions = item.conditions.filter(x => x.type !== 'MWST' && x.type !== 'MWDP');
        item.conditions.push({ type: 'MWST', rate, value: item.taxValue, taxCode: material.taxCode });
        if (item.depositValue) {
            const code = material.depositTaxCode ?? material.taxCode;
            item.depositTax = sapRound((item.depositValue * this.taxRate(code)) / 100);
            item.conditions.push({
                type: 'MWDP',
                rate: this.taxRate(code),
                value: item.depositTax,
                taxCode: code,
            });
        }
    }

    /** The tax rate of the freight and of the order's surcharges, when SAP sets one. */
    freightTaxRate(): number | undefined {
        const code = this.config.freightTaxCode;
        return code == null ? undefined : this.taxRate(code);
    }

    private taxRate(code: string): number {
        const rate = this.config.taxRates[code];
        if (rate == null) {
            throw new Error(`Unknown tax code ${code}`);
        }
        return rate;
    }

    private determineFreeGoods(items: SapRequestItem[]) {
        const rule = this.config.freeGoodsRule;
        if (this.config.freeGoods !== 'exclusive' || !rule) {
            return [];
        }
        return items
            .filter(i => i.material === rule.material && !i.freeGoodsFor)
            .map(i => ({
                mainItemId: i.itemId,
                material: rule.freeMaterial ?? rule.material,
                quantity: Math.floor(i.quantity / rule.per) * rule.free,
            }))
            .filter(g => g.quantity > 0);
    }
}

function addCondition(item: SapItem, condition: SapCondition) {
    item.conditions.push(condition);
    if (!condition.statistical) {
        item.netValue += condition.value;
    }
}

function sum(values: number[]): number {
    return values.reduce((a, b) => a + b, 0);
}

/** The rates the tests use, with no materials. */
export function defaultFakeSapConfig(patch: Partial<FakeSapConfig> = {}): FakeSapConfig {
    return {
        taxMode: 'mwst-plus-diff',
        pricingUnit: 'per-piece',
        freeGoods: 'none',
        roundingUnit: 5,
        taxRates: { A5: 5, A19: 19, A0: 0 },
        materials: {},
        ...patch,
    };
}

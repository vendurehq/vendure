import { describe, expect, it } from 'vitest';

import { getAvailableKitUnits, getKitLineQuantities, getOrderTableRows } from './order-line-groups.js';

const kit = { id: 'G1', name: 'Camera kit', sku: 'KIT', quantity: 2 };
const plain = { id: 'L1', quantity: 1 };
const body = { id: 'L2', quantity: 2, group: { id: 'G1' }, groupQuantity: 1 };
const battery = { id: 'L3', quantity: 4, group: { id: 'G1' }, groupQuantity: 2 };

describe('getOrderTableRows', () => {
    it('puts a kit header row before the lines of the kit', () => {
        const rows = getOrderTableRows([plain, body, battery], [kit]);
        expect(rows).toEqual([
            { type: 'line', line: plain },
            { type: 'kit', group: kit, lines: [body, battery] },
            { type: 'kit-line', line: body, group: kit },
            { type: 'kit-line', line: battery, group: kit },
        ]);
    });

    it('collects the lines of a kit which are not next to each other', () => {
        const rows = getOrderTableRows([body, plain, battery], [kit]);
        expect(rows.map(r => (r.type === 'kit' ? 'kit' : r.line.id))).toEqual(['kit', 'L2', 'L3', 'L1']);
    });

    it('shows a line as a plain line when its kit is not known', () => {
        expect(getOrderTableRows([body], undefined)).toEqual([{ type: 'line', line: body }]);
    });
});

describe('getAvailableKitUnits', () => {
    it('returns the whole kits which all lines have room for', () => {
        const available: Record<string, number> = { L2: 2, L3: 3 };
        expect(getAvailableKitUnits([body, battery], l => available[l.id])).toBe(1);
    });

    it('returns 0 for no lines', () => {
        expect(getAvailableKitUnits([], () => 5)).toBe(0);
    });
});

describe('getKitLineQuantities', () => {
    it('multiplies the kits by the units of each line in one kit', () => {
        expect(getKitLineQuantities([body, battery], 3)).toEqual({ L2: 3, L3: 6 });
    });
});

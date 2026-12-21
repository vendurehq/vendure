import { describe, expect, it } from 'vitest';

import { buildOwnerCondition } from './owner-filter';

describe('buildOwnerCondition()', () => {
    it('matches globally owned entities', () => {
        expect(buildOwnerCondition('e', [{ kind: 'global' }])).toEqual({
            condition: '(e.ownerStoreId IS NULL AND e.ownerSellerId IS NULL)',
            parameters: {},
        });
    });

    it('combines owners of each kind with OR', () => {
        const result = buildOwnerCondition('e', [
            { kind: 'global' },
            { kind: 'store', storeId: 1 },
            { kind: 'seller', sellerId: 'a' },
            { kind: 'store', storeId: 2 },
        ]);
        expect(result.condition).toBe(
            '(e.ownerStoreId IS NULL AND e.ownerSellerId IS NULL) OR ' +
                'e.ownerStoreId IN (:...e__ownerStoreIds) OR ' +
                'e.ownerSellerId IN (:...e__ownerSellerIds)',
        );
        expect(result.parameters).toEqual({ e__ownerStoreIds: [1, 2], e__ownerSellerIds: ['a'] });
    });

    it('lists each id once', () => {
        const result = buildOwnerCondition('e', [
            { kind: 'store', storeId: 1 },
            { kind: 'store', storeId: 1 },
        ]);
        expect(result.parameters).toEqual({ e__ownerStoreIds: [1] });
    });

    it('matches nothing without owners', () => {
        expect(buildOwnerCondition('e', [])).toEqual({ condition: '1 = 0', parameters: {} });
    });

    it('names the parameters after the alias, so two filters in one query do not clash', () => {
        const a = buildOwnerCondition('a', [{ kind: 'store', storeId: 1 }]);
        const b = buildOwnerCondition('b', [{ kind: 'store', storeId: 2 }]);
        expect(Object.keys(a.parameters)).toEqual(['a__ownerStoreIds']);
        expect(Object.keys(b.parameters)).toEqual(['b__ownerStoreIds']);
    });
});

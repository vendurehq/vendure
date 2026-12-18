import { describe, expect, it } from 'vitest';

import { ContractChecks } from './checks';

describe('ContractChecks', () => {
    it('compares objects whatever the key order', () => {
        const checks = new ContractChecks();
        checks.equal('range', { min: 1, max: 2 }, { max: 2, min: 1 });
        expect(checks.failures).toEqual([]);
    });

    it('records every failure with its label', () => {
        const checks = new ContractChecks();
        checks.equal('total', 3, 4);
        checks.isTrue('found', false, ['T_1']);
        expect(checks.failures).toEqual(['total: expected 4, got 3', 'found: ["T_1"]']);
    });

    it('compares lists as multisets', () => {
        const checks = new ContractChecks();
        checks.sameMembers('ids', ['b', 'a'], ['a', 'b']);
        expect(checks.failures).toEqual([]);
        checks.sameMembers('duplicates', ['a', 'a'], ['a']);
        expect(checks.failures).toEqual(['duplicates: expected ["a"], got ["a","a"]']);
    });
});

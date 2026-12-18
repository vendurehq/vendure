import { describe, expect, it } from 'vitest';

import { getTestDatabaseName } from './test-database-name';

describe('getTestDatabaseName()', () => {
    it('names the database after the test file', () => {
        expect(getTestDatabaseName('/repo/packages/core/e2e/order.e2e-spec.ts')).toBe(
            'e2e_order_e2e_spec_ts',
        );
    });

    it('puts the prefix in front', () => {
        expect(getTestDatabaseName('/e2e/order.e2e-spec.ts', 'e2e_s3_')).toBe('e2e_s3_order_e2e_spec_ts');
    });

    it('shortens a long name to 63 characters and keeps two long names apart', () => {
        const base = 'product-variant-buyer-price-custom-field-default';
        const a = getTestDatabaseName(`/e2e/${base}.e2e-spec.ts`, 'e2e_s12_');
        const b = getTestDatabaseName(`/e2e/${base}s.e2e-spec.ts`, 'e2e_s12_');
        expect(a).toHaveLength(63);
        expect(b).toHaveLength(63);
        expect(a).not.toBe(b);
        expect(a).toMatch(/^e2e_s12_product_variant_buyer_price_custom_field_d.*_[0-9a-f]{8}$/);
        expect(getTestDatabaseName(`/other/${base}.e2e-spec.ts`, 'e2e_s12_')).toBe(a);
    });

    it('rejects a prefix that would need quoting', () => {
        expect(() => getTestDatabaseName('/e2e/a.e2e-spec.ts', 'e2e-s3-')).toThrow();
    });
});

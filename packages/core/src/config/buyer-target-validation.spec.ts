import { describe, expect, it } from 'vitest';

import { CORE_STARTUP_ERROR_CODES } from '../common/error/core-startup-error-codes';

import { ConfigModule } from './config.module';

function validate(...types: string[]) {
    const configService = {
        catalogOptions: { buyerTargetStrategies: types.map(type => ({ type })) },
    };
    const module = new ConfigModule(configService as any, {} as any);
    return () => (module as any).validateBuyerTargetStrategies();
}

describe('validateBuyerTargetStrategies()', () => {
    it('accepts unique types of letters, digits, "-" and "_", up to 64 characters', () => {
        expect(validate('customerGroup', 'loyalty-tier_2', 'a'.repeat(64))).not.toThrow();
    });

    it.each([
        ['a duplicate type', ['tier', 'tier']],
        ['the reserved public type', ['public']],
        ['a type with ":"', ['erp:tier']],
        ['an empty type', ['']],
        ['a type longer than 64 characters', ['a'.repeat(65)]],
    ])('rejects %s', (_, types) => {
        expect(validate(...types)).toThrowError(
            expect.objectContaining({ vendureCode: CORE_STARTUP_ERROR_CODES.invalidBuyerTargetType }),
        );
    });
});

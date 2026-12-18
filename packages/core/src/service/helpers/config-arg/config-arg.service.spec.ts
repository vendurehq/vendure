import { LanguageCode } from '@vendure/common/lib/generated-types';
import { REDACTED_SECRET_PLACEHOLDER } from '@vendure/common/lib/shared-constants';
import { describe, expect, it } from 'vitest';

import { ConfigurableOperationDef } from '../../../common/configurable-operation';
import { ConfigService } from '../../../config/config.service';
import { DefaultEncryptionStrategy } from '../../../config/system/default-encryption-strategy';

import { ConfigArgService } from './config-arg.service';

function createDef(args: ConfigurableOperationDef['args']) {
    return new ConfigurableOperationDef({
        code: 'plugin-rule',
        description: [{ languageCode: LanguageCode.en, value: 'A plugin rule' }],
        args,
    });
}

function createEncryptionStrategy() {
    const strategy = new DefaultEncryptionStrategy({ secret: 'a-long-test-secret-for-the-unit-test-suite' });
    strategy.init();
    return strategy;
}

function createService(encryptionStrategy = createEncryptionStrategy()) {
    const configService = {
        catalogOptions: { collectionFilters: [] },
        entityOptions: { entityDuplicators: [] },
        shippingOptions: {
            fulfillmentHandlers: [],
            shippingCalculators: [],
            shippingEligibilityCheckers: [],
        },
        paymentOptions: { paymentMethodHandlers: [] },
        promotionOptions: { promotionActions: [], promotionConditions: [] },
        systemOptions: { encryptionStrategy },
    } as unknown as ConfigService;
    return new ConfigArgService(configService);
}

describe('ConfigArgService with a list of definitions', () => {
    const service = createService();
    const def = createDef({
        amount: { type: 'int' },
        mode: {
            type: 'string',
            required: false,
            ui: { component: 'select-form-input', options: [{ value: 'a' }, { value: 'b' }] },
        },
        tags: { type: 'string', list: true, required: false },
        enabled: { type: 'boolean', defaultValue: true },
        ratio: { type: 'float', required: false },
    });

    it('orders the args like the definition and fills in the default values', () => {
        const result = service.parseInput([def], {
            code: 'plugin-rule',
            arguments: [
                { name: 'mode', value: 'b' },
                { name: 'amount', value: '5' },
            ],
        });

        expect(result).toEqual({
            code: 'plugin-rule',
            args: [
                { name: 'amount', value: '5' },
                { name: 'mode', value: 'b' },
                { name: 'enabled', value: 'true' },
            ],
        });
    });

    it('refuses an unknown code', () => {
        expect(() => service.parseInput([def], { code: 'nope', arguments: [] })).toThrow(
            'error.no-configurable-operation-def-with-code-found',
        );
    });

    it('refuses an unknown argument', () => {
        expect(() =>
            service.parseInput([def], {
                code: 'plugin-rule',
                arguments: [
                    { name: 'amount', value: '1' },
                    { name: 'extra', value: 'x' },
                ],
            }),
        ).toThrow('Unknown argument "extra"');
    });

    it('refuses a missing or empty required argument', () => {
        expect(() => service.parseInput([def], { code: 'plugin-rule', arguments: [] })).toThrow();
        expect(() =>
            service.parseInput([def], { code: 'plugin-rule', arguments: [{ name: 'amount', value: '' }] }),
        ).toThrow();
    });

    it('drops an empty optional argument', () => {
        const result = service.parseInput([def], {
            code: 'plugin-rule',
            arguments: [
                { name: 'amount', value: '1' },
                { name: 'tags', value: '[]' },
                { name: 'mode', value: '' },
            ],
        });

        expect(result.args.map(a => a.name)).toEqual(['amount', 'enabled']);
    });

    it('checks values against the type and the ui options', () => {
        const parse = (name: string, value: string) =>
            service.parseInput([def], {
                code: 'plugin-rule',
                arguments: [...(name === 'amount' ? [] : [{ name: 'amount', value: '1' }]), { name, value }],
            });

        expect(() => parse('amount', '1.5')).toThrow('cannot be "1.5"');
        expect(() => parse('ratio', 'abc')).toThrow('cannot be "abc"');
        expect(() => parse('enabled', 'yes')).toThrow('cannot be "yes"');
        expect(() => parse('mode', 'c')).toThrow('cannot be "c"');
        expect(() => parse('tags', 'not json')).toThrow('cannot be "not json"');
        expect(parse('ratio', '1.5').args).toContainEqual({ name: 'ratio', value: '1.5' });
    });

    describe('secret args', () => {
        const secretDef = createDef({
            apiKey: { type: 'string', secret: true },
            label: { type: 'string', required: false },
        });

        it('encrypts a secret value', () => {
            const encryption = createEncryptionStrategy();
            const result = createService(encryption).parseInput([secretDef], {
                code: 'plugin-rule',
                arguments: [{ name: 'apiKey', value: 'sk_live_1' }],
            });

            expect(result.args[0].value).not.toBe('sk_live_1');
            expect(encryption.decrypt(result.args[0].value)).toBe('sk_live_1');
        });

        it('keeps the stored value when the placeholder comes back', () => {
            const stored = service.parseInput([secretDef], {
                code: 'plugin-rule',
                arguments: [{ name: 'apiKey', value: 'sk_live_1' }],
            });
            const result = service.parseInputList(
                [secretDef],
                [
                    {
                        code: 'plugin-rule',
                        arguments: [
                            { name: 'apiKey', value: REDACTED_SECRET_PLACEHOLDER },
                            { name: 'label', value: 'new' },
                        ],
                    },
                ],
                [stored],
            );

            expect(result[0].args).toEqual([
                { name: 'apiKey', value: stored.args[0].value },
                { name: 'label', value: 'new' },
            ]);
        });

        it('refuses the placeholder when nothing is stored', () => {
            expect(() =>
                service.parseInput([secretDef], {
                    code: 'plugin-rule',
                    arguments: [{ name: 'apiKey', value: REDACTED_SECRET_PLACEHOLDER }],
                }),
            ).toThrow();
        });
    });

    it('parseInputForExecution validates without encrypting', () => {
        const secretDef = createDef({ apiKey: { type: 'string', secret: true } });
        const result = service.parseInputForExecution([secretDef], {
            code: 'plugin-rule',
            arguments: [{ name: 'apiKey', value: 'plain' }],
        });

        expect(result.args).toEqual([{ name: 'apiKey', value: 'plain' }]);
    });
});

describe('ConfigArgService with a core operation type', () => {
    it('refuses an unknown code', () => {
        expect(() =>
            createService().parseInput('PromotionCondition', { code: 'nope', arguments: [] }),
        ).toThrow('error.no-configurable-operation-def-with-code-found');
    });
});

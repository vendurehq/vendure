import { LanguageCode } from '@vendure/common/lib/generated-types';
import { REDACTED_SECRET_PLACEHOLDER, SECRET_PLACEHOLDER_PREFIX } from '@vendure/common/lib/shared-constants';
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

function createService(
    encryptionStrategy = createEncryptionStrategy(),
    promotionConditions: ConfigurableOperationDef[] = [],
) {
    const configService = {
        catalogOptions: { collectionFilters: [] },
        entityOptions: { entityDuplicators: [] },
        shippingOptions: {
            fulfillmentHandlers: [],
            shippingCalculators: [],
            shippingEligibilityCheckers: [],
        },
        paymentOptions: { paymentMethodHandlers: [] },
        promotionOptions: { promotionActions: [], promotionConditions },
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
        ).toThrow('error.unknown-configurable-argument');
    });

    it('refuses a missing or empty required argument', () => {
        expect(() => service.parseInput([def], { code: 'plugin-rule', arguments: [] })).toThrow(
            'error.configurable-argument-is-required',
        );
        expect(() =>
            service.parseInput([def], { code: 'plugin-rule', arguments: [{ name: 'amount', value: '' }] }),
        ).toThrow('error.configurable-argument-is-required');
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

        expect(() => parse('amount', '1.5')).toThrow('error.invalid-configurable-argument-value');
        expect(() => parse('ratio', 'abc')).toThrow('error.invalid-configurable-argument-value');
        expect(() => parse('enabled', 'yes')).toThrow('error.invalid-configurable-argument-value');
        expect(() => parse('mode', 'c')).toThrow('error.invalid-configurable-argument-value');
        expect(() => parse('tags', 'not json')).toThrow('error.invalid-configurable-argument-value');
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
            ).toThrow('error.secret-value-required');
        });

        it('refuses a placeholder from another version', () => {
            expect(() =>
                service.parseInput([secretDef], {
                    code: 'plugin-rule',
                    arguments: [{ name: 'apiKey', value: `${SECRET_PLACEHOLDER_PREFIX}other-version` }],
                }),
            ).toThrow('error.secret-value-required');
        });

        it('refuses an empty required secret', () => {
            expect(() =>
                service.parseInput([secretDef], {
                    code: 'plugin-rule',
                    arguments: [{ name: 'apiKey', value: '' }],
                }),
            ).toThrow('error.configurable-argument-is-required');
        });

        it('reports the secret args of the definitions it is given', () => {
            const fresh = createService();
            expect(fresh.hasSecretArg('plugin-rule', 'apiKey')).toBe(false);
            fresh.registerDefinitions([secretDef]);
            expect(fresh.hasSecretArg('plugin-rule', 'apiKey')).toBe(true);
            expect(fresh.hasSecretArg('plugin-rule', 'label')).toBe(false);
        });

        it('registers the definitions when it parses an input', () => {
            const fresh = createService();
            fresh.parseInput([secretDef], {
                code: 'plugin-rule',
                arguments: [{ name: 'apiKey', value: 'sk_live_1' }],
            });
            expect(fresh.hasSecretArg('plugin-rule', 'apiKey')).toBe(true);
        });

        it('lets the definition decrypt its secret args when it runs', () => {
            class ExposedDef extends ConfigurableOperationDef {
                hash(args: Array<{ name: string; value: string }>) {
                    return this.argsArrayToHash(args);
                }
            }
            const exposed = new ExposedDef({
                code: 'plugin-rule',
                description: [{ languageCode: LanguageCode.en, value: 'A plugin rule' }],
                args: { apiKey: { type: 'string', secret: true } },
            });
            const encryption = createEncryptionStrategy();
            const stored = createService(encryption).parseInput([exposed], {
                code: 'plugin-rule',
                arguments: [{ name: 'apiKey', value: 'sk_live_1' }],
            });

            expect(exposed.hash(stored.args)).toEqual({ apiKey: 'sk_live_1' });
        });
    });

    it('serializes the default values of every type', () => {
        const defaults = createDef({
            when: { type: 'datetime', defaultValue: new Date('2026-01-02T03:04:05.000Z') },
            count: { type: 'int', defaultValue: 3 },
            names: { type: 'string', list: true, defaultValue: ['a', 'b'] as any },
            text: { type: 'string', defaultValue: 'plain' },
        });
        const result = service.parseInput([defaults], { code: 'plugin-rule', arguments: [] });

        expect(result.args).toEqual([
            { name: 'when', value: '2026-01-02T03:04:05.000Z' },
            { name: 'count', value: '3' },
            { name: 'names', value: '["a","b"]' },
            { name: 'text', value: 'plain' },
        ]);
    });

    it('checks every item of a list against the ui options', () => {
        const listDef = createDef({
            modes: {
                type: 'string',
                list: true,
                ui: { component: 'select-form-input', options: [{ value: 'a' }, { value: 'b' }] },
            },
        });
        const parse = (value: string) =>
            service.parseInput([listDef], { code: 'plugin-rule', arguments: [{ name: 'modes', value }] });

        expect(parse('["a","b"]').args).toEqual([{ name: 'modes', value: '["a","b"]' }]);
        expect(() => parse('["a","c"]')).toThrow('error.invalid-configurable-argument-value');
    });

    it('ignores ui options that are not a list', () => {
        const oddDef = createDef({
            mode: { type: 'string', ui: { component: 'custom-form-input', options: 'not-a-list' } },
        });
        const result = service.parseInput([oddDef], {
            code: 'plugin-rule',
            arguments: [{ name: 'mode', value: 'x' }],
        });

        expect(result.args).toEqual([{ name: 'mode', value: 'x' }]);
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
    const condition = createDef({
        amount: { type: 'int', required: true },
        note: { type: 'string', required: false },
    });

    it('refuses an unknown code', () => {
        expect(() =>
            createService().parseInput('PromotionCondition', { code: 'nope', arguments: [] }),
        ).toThrow('error.no-configurable-operation-def-with-code-found');
    });

    it('keeps its lenient checks', () => {
        const service = createService(undefined, [condition]);
        const result = service.parseInput('PromotionCondition', {
            code: 'plugin-rule',
            arguments: [
                { name: 'note', value: 'x' },
                { name: 'amount', value: '1.5' },
                { name: 'unknown', value: 'y' },
            ],
        });

        // An unknown arg is dropped, a value is not type-checked and no default value is added.
        expect(result.args).toEqual([
            { name: 'amount', value: '1.5' },
            { name: 'note', value: 'x' },
        ]);
    });

    it('still checks the required args', () => {
        const service = createService(undefined, [condition]);

        expect(() =>
            service.parseInput('PromotionCondition', { code: 'plugin-rule', arguments: [] }),
        ).toThrow('error.configurable-argument-is-required');
    });
});

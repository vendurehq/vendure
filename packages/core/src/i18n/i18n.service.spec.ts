import * as fs from 'fs';
import i18next from 'i18next';
import { IntlMessageFormat } from 'intl-messageformat';
import { basename, join } from 'path';
import { beforeAll, describe, expect, it } from 'vitest';

import { I18nService } from './i18n.service';

// https://github.com/vendurehq/vendure/issues/4823
describe('I18nService', () => {
    let i18nService: I18nService;

    beforeAll(async () => {
        i18nService = new I18nService({} as any);
        await i18nService.onModuleInit();
    });

    it('sets supportedLngs to the bundled languages', () => {
        const supportedLngs = i18next.options.supportedLngs as string[];
        for (const code of ['en', 'de', 'es', 'fr', 'pt_BR', 'pt_PT', 'ru', 'uk']) {
            expect(supportedLngs).toContain(code);
        }
    });

    it('does not grow options.preload for unsupported language codes', async () => {
        const before = [...(i18next.options.preload as string[])];

        for (let i = 0; i < 50; i++) {
            await i18next.loadLanguages(`xx-${i}`);
        }
        await i18next.loadLanguages('zh-Hant-TW');

        expect(i18next.options.preload).toEqual(before);
    });

    it('resolves the exact underscore region code to its own bundle (pt_BR)', () => {
        // Vendure's LanguageCode enum uses underscores (e.g. `pt_BR`). Setting supportedLngs
        // must not collapse or reject these region-specific bundles.
        const match = i18next.services.languageUtils.getBestMatchFromCodes(['pt_BR']);
        expect(match).toBe('pt_BR');
    });

    it('falls back to en for a hyphenated region code with no matching bundle (pt-BR)', () => {
        // Browsers send `pt-BR` (hyphen) via Accept-Language, but we only ship `pt_BR`
        // (underscore). This resolves to the fallback — the same English result as before
        // the fix (which attempted a non-existent `pt-BR.json` load and then fell back),
        // so there is no regression.
        const match = i18next.services.languageUtils.getBestMatchFromCodes(['pt-BR']);
        expect(match).toBe('en');
    });

    it('addTranslation updates both the public and the cached supportedLngs', () => {
        // `zz` has no bundled message file, so it is only supported once registered.
        expect(i18next.options.supportedLngs).not.toContain('zz');

        i18nService.addTranslation('zz', { errorResult: {} });

        expect(i18next.options.supportedLngs).toContain('zz');
        // The cached copy read by isSupportedCode() must also be updated, otherwise the
        // language would be silently rejected by loadLanguages.
        expect((i18next as any).services.languageUtils.supportedLngs).toContain('zz');
    });

    it('loads a language into preload only after it has been registered', async () => {
        // Before registration: rejected by the supportedLngs filter, preload unchanged.
        const beforeRegistration = [...(i18next.options.preload as string[])];
        await i18next.loadLanguages('yy');
        expect(i18next.options.preload).toEqual(beforeRegistration);

        // After registration: accepted and appended to preload.
        i18nService.addTranslation('yy', { errorResult: {} });
        await i18next.loadLanguages('yy');
        expect(i18next.options.preload).toContain('yy');
    });

    // https://github.com/vendurehq/vendure/issues/6680
    describe('language codes with an underscore', () => {
        it('formats a bundled message', () => {
            const t = i18next.getFixedT('pt_BR');

            expect(t('message.country-used-in-addresses', { count: 2 })).toBe(
                'O país selecionado não pode ser excluído, pois é usado em 2 Addresses',
            );
        });

        it('formats a message added with addTranslation', () => {
            i18nService.addTranslation('zh_Hant', {
                errorResult: { PLUGIN_ERROR: '{count, plural, other {# 件商品}}' },
            });
            const error = { message: 'PLUGIN_ERROR', count: 1234 } as any;

            i18nService.translateErrorResult({ t: i18next.getFixedT('zh_Hant') } as any, error);

            expect(error.message).toBe('1,234 件商品');
        });
    });

    // https://github.com/vendurehq/vendure/issues/6680
    describe('bundled messages', () => {
        const messagesDir = join(__dirname, 'messages');
        const languageCodes = fs.readdirSync(messagesDir).map(file => basename(file, '.json'));
        const english = readMessages('en');

        function readMessages(languageCode: string): Map<string, string> {
            const messages = new Map<string, string>();
            const collect = (node: any, keyPath: string) => {
                for (const [key, value] of Object.entries(node)) {
                    if (typeof value === 'string') {
                        messages.set(keyPath + key, value);
                    } else {
                        collect(value, `${keyPath}${key} > `);
                    }
                }
            };
            collect(JSON.parse(fs.readFileSync(join(messagesDir, `${languageCode}.json`), 'utf-8')), '');
            return messages;
        }

        function getVariables(message: string): Set<string> {
            const variables = new Set<string>();
            const collect = (elements: any[]) => {
                for (const element of elements) {
                    // A single apostrophe before a brace quotes the argument, so it is never replaced
                    if (element.type === 0 && /[{}]/.test(element.value)) {
                        throw new Error(`quoted argument in "${element.value as string}"`);
                    }
                    // A literal (0) and the `#` of a plural (7) are the only elements without a variable
                    if (element.type !== 0 && element.type !== 7) {
                        variables.add(element.value);
                    }
                    Object.values<any>(element.options ?? {}).forEach(option => collect(option.value));
                }
            };
            // `ignoreTag` is what i18next-icu uses
            collect(new IntlMessageFormat(message, 'en', undefined, { ignoreTag: true }).getAst());
            return variables;
        }

        it.each(languageCodes)('%s has valid ICU syntax and only the variables of English', languageCode => {
            const errors: string[] = [];
            for (const [key, message] of readMessages(languageCode)) {
                try {
                    const variables = getVariables(message);
                    const englishMessage = english.get(key);
                    // The English text of a configurable operation is in its definition, not in en.json
                    if (englishMessage !== undefined) {
                        const englishVariables = getVariables(englishMessage);
                        for (const variable of variables) {
                            if (!englishVariables.has(variable)) {
                                errors.push(`${key}: unknown variable "${variable}"`);
                            }
                        }
                    }
                } catch (e: any) {
                    errors.push(`${key}: ${e.message as string}`);
                }
            }
            expect(errors).toEqual([]);
        });

        // The code reads a key from one section only, so a key in the other section has no effect
        it.each(languageCodes)('%s has each key in the same section as English', languageCode => {
            const misplaced: string[] = [];
            for (const key of readMessages(languageCode).keys()) {
                const otherSection = key.startsWith('error > ')
                    ? key.replace('error > ', 'message > ')
                    : key.replace('message > ', 'error > ');
                if (!english.has(key) && otherSection !== key && english.has(otherSection)) {
                    misplaced.push(key);
                }
            }
            expect(misplaced).toEqual([]);
        });
    });

    describe('getConfigurableOperationTranslation', () => {
        beforeAll(() => {
            i18nService.addTranslation('aa', {
                configurableOperation: {
                    ShippingCalculator: {
                        'acme.flat-rate': {
                            description: 'Flat rate of { rate }',
                            args: {
                                rate: {
                                    label: 'Rate',
                                    options: { auto: { label: 'Automatic' } },
                                },
                            },
                        },
                    },
                },
            });
        });

        it('reads a value from the catalog for the given language', () => {
            expect(
                i18nService.getConfigurableOperationTranslation('aa', [
                    'ShippingCalculator',
                    'acme.flat-rate',
                    'args',
                    'rate',
                    'label',
                ]),
            ).toBe('Rate');
        });

        it('returns the value verbatim, treating dots in a code as a key segment', () => {
            // The exact match covers both hazards at once: i18next must not split the dotted code
            // into path segments, and ICU must not consume the `{ rate }` placeholder, which the
            // Admin UI substitutes with the live argument value.
            expect(
                i18nService.getConfigurableOperationTranslation('aa', [
                    'ShippingCalculator',
                    'acme.flat-rate',
                    'description',
                ]),
            ).toBe('Flat rate of { rate }');
        });

        it('resolves a nested select option label', () => {
            expect(
                i18nService.getConfigurableOperationTranslation('aa', [
                    'ShippingCalculator',
                    'acme.flat-rate',
                    'args',
                    'rate',
                    'options',
                    'auto',
                    'label',
                ]),
            ).toBe('Automatic');
        });

        it('does not fall back to another language', () => {
            expect(
                i18nService.getConfigurableOperationTranslation('en', [
                    'ShippingCalculator',
                    'acme.flat-rate',
                    'description',
                ]),
            ).toBeUndefined();
        });

        it('returns undefined for an unknown key, an unknown language, and a non-leaf path', () => {
            const path = ['ShippingCalculator', 'acme.flat-rate'];
            expect(i18nService.getConfigurableOperationTranslation('aa', [...path, 'nope'])).toBeUndefined();
            expect(i18nService.getConfigurableOperationTranslation('qq', [...path, 'description'])).toBe(
                undefined,
            );
            // `args` is an object, not a string, so it is not a usable translation.
            expect(i18nService.getConfigurableOperationTranslation('aa', [...path, 'args'])).toBeUndefined();
        });
    });
});

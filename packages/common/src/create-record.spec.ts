import { describe, expect, it } from 'vitest';

import { CREATE_RECORD_PATH, CREATE_RECORD_VERSION, parseCreateRecord } from './create-record';

const valid = {
    version: 2,
    createdWith: '4.0.0',
    packageManager: 'pnpm',
    seed: {
        regions: [
            { preset: 'eu', options: { country: 'DE' }, marketCode: 'eu', countries: ['DE', 'FR'] },
            { preset: 'uk', options: {} },
        ],
        structure: {
            name: 'warehouses',
            source: { type: 'cli', version: '4.0.0' },
            answers: { locations: ['Berlin'], express: true, buffer: 3, note: 'x' },
        },
        sampleData: {
            name: 'demo',
            source: { type: 'package', package: 'some-pack', version: '1.0.0' },
            answers: {},
        },
    },
    storefront: 'nextjs',
    agents: ['claude', 'cursor'],
};

const validV1 = {
    version: 1,
    createdWith: '4.0.0',
    packageManager: 'pnpm',
    preset: { name: 'single-country', options: { country: 'AT', currency: 'EUR' } },
    scenario: { name: 'default', package: 'some-scenario', version: '4.0.0' },
    features: ['b2b'],
    storefront: 'nextjs',
    agents: ['claude', 'cursor'],
};

describe('parseCreateRecord()', () => {
    it('has the path and version of the contract', () => {
        expect(CREATE_RECORD_PATH).toBe('.vendure/create.json');
        expect(CREATE_RECORD_VERSION).toBe(2);
    });

    it('returns a valid record', () => {
        expect(parseCreateRecord(valid)).toEqual({ result: 'ok', record: valid });
    });

    it('accepts a record with nothing to seed and no storefront', () => {
        const record = {
            ...valid,
            seed: { regions: [], structure: null, sampleData: null },
            storefront: null,
        };
        expect(parseCreateRecord(record)).toEqual({ result: 'ok', record });
    });

    it('ignores unknown fields', () => {
        const result = parseCreateRecord({ ...valid, futureField: true });
        expect(result).toEqual({ result: 'ok', record: valid });
    });

    it('reports a newer version without reading the rest', () => {
        expect(parseCreateRecord({ version: 3, seed: 'anything' })).toEqual({
            result: 'unsupported-version',
            version: 3,
        });
    });

    it('rejects a value that is not an object', () => {
        expect(parseCreateRecord('x')).toEqual(
            expect.objectContaining({ result: 'invalid', field: undefined }),
        );
        expect(parseCreateRecord([valid])).toEqual(
            expect.objectContaining({ result: 'invalid', field: undefined }),
        );
    });

    const { regions, structure } = valid.seed;
    it.each([
        ['version', { version: '1' }],
        ['version', { version: 0 }],
        ['version', { version: 1.5 }],
        ['createdWith', { createdWith: 4 }],
        ['createdWith', { createdWith: '' }],
        ['packageManager', { packageManager: 'deno' }],
        ['seed', { seed: undefined }],
        ['seed.regions', { seed: { ...valid.seed, regions: undefined } }],
        ['seed.regions', { seed: { ...valid.seed, regions: [{ preset: 'uk' }] } }],
        ['seed.regions', { seed: { ...valid.seed, regions: [{ ...regions[1], options: { a: 3 } }] } }],
        ['seed.regions', { seed: { ...valid.seed, regions: [{ ...regions[0], countries: [] }] } }],
        ['seed.regions', { seed: { ...valid.seed, regions: [{ ...regions[0], marketCode: '' }] } }],
        ['seed.structure', { seed: { ...valid.seed, structure: undefined } }],
        ['seed.structure', { seed: { ...valid.seed, structure: { ...structure, name: '' } } }],
        ['seed.structure', { seed: { ...valid.seed, structure: { ...structure, answers: { a: null } } } }],
        ['seed.structure', { seed: { ...valid.seed, structure: { ...structure, answers: { a: [1] } } } }],
        ['seed.sampleData', { seed: { ...valid.seed, sampleData: { ...structure, source: 'cli' } } }],
        [
            'seed.sampleData',
            {
                seed: {
                    ...valid.seed,
                    sampleData: { ...structure, source: { type: 'package', version: '1.0.0' } },
                },
            },
        ],
        ['storefront', { storefront: undefined }],
        ['storefront', { storefront: '' }],
        ['agents', { agents: [1] }],
    ])('names the invalid field %s', (field, patch) => {
        expect(parseCreateRecord({ ...valid, ...patch })).toEqual(
            expect.objectContaining({ result: 'invalid', field }),
        );
    });

    describe('version 1', () => {
        it('returns the preset as the region and the scenario as the sample data', () => {
            expect(parseCreateRecord(validV1)).toEqual({
                result: 'ok',
                record: {
                    version: 2,
                    createdWith: '4.0.0',
                    packageManager: 'pnpm',
                    seed: {
                        regions: [{ preset: 'single-country', options: { country: 'AT', currency: 'EUR' } }],
                        structure: null,
                        sampleData: {
                            name: 'default',
                            source: { type: 'package', package: 'some-scenario', version: '4.0.0' },
                            answers: {},
                        },
                    },
                    storefront: 'nextjs',
                    agents: ['claude', 'cursor'],
                },
            });
        });

        it('accepts a null preset and scenario', () => {
            expect(parseCreateRecord({ ...validV1, preset: null, scenario: null })).toMatchObject({
                result: 'ok',
                record: { seed: { regions: [], structure: null, sampleData: null } },
            });
        });

        it.each([
            ['preset', { preset: { name: 'uk' } }],
            ['preset', { preset: undefined }],
            ['preset', { preset: { name: 'uk', options: { count: 3 } } }],
            ['scenario', { scenario: { name: 'default', package: 'x' } }],
            ['scenario', { scenario: undefined }],
        ])('names the invalid field %s', (field, patch) => {
            expect(parseCreateRecord({ ...validV1, ...patch })).toEqual(
                expect.objectContaining({ result: 'invalid', field }),
            );
        });
    });
});

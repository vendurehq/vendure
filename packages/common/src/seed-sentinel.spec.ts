import { describe, expect, it } from 'vitest';

import { findSeedBlocker, parseSeedSentinel, restoredSeedSentinels, SEED_PARTS } from './seed-sentinel';

const seeded = { state: 'committed', source: { type: 'cli', version: '4.0.0' }, committedAt: 'x' };

describe('restoredSeedSentinels()', () => {
    it('has an entry for every part, which reads back as restored', () => {
        const entries = restoredSeedSentinels('nightly copy');
        expect(entries.map(e => e.key)).toEqual([
            'vendure.seed.structure',
            'vendure.seed.regions',
            'vendure.seed.sampleData',
        ]);
        SEED_PARTS.forEach((part, i) => {
            expect(parseSeedSentinel(part, entries[i].value)).toEqual({
                state: 'restored',
                name: 'nightly copy',
            });
        });
    });
});

describe('findSeedBlocker()', () => {
    const empty = { hasSetupData: false, hasShopData: false, hasSeveralStores: false };

    it.each([
        ['nothing', {}, undefined, undefined],
        ['setup data', { hasSetupData: true }, 'in-use', undefined],
        ['shop data', { hasShopData: true }, 'in-use', 'shop-data'],
        ['several Stores', { hasSeveralStores: true }, 'in-use', undefined],
    ])('a database with %s', (_, data, firstPart, laterPart) => {
        expect(findSeedBlocker({ ...empty, ...data }, false)).toBe(firstPart);
        expect(findSeedBlocker({ ...empty, ...data }, true)).toBe(laterPart);
    });
});

describe('parseSeedSentinel()', () => {
    it('returns undefined for a part without a sentinel', () => {
        expect(parseSeedSentinel('regions', undefined)).toBeUndefined();
        expect(parseSeedSentinel('regions', null)).toBeUndefined();
    });

    it('returns the sentinel of a seeded part', () => {
        const regions = { ...seeded, state: 'complete', regions: [{ preset: 'uk', options: {} }] };
        expect(parseSeedSentinel('regions', regions)).toEqual(regions);
        const pack = { ...seeded, name: 'demo', answers: {} };
        expect(parseSeedSentinel('structure', pack)).toEqual(pack);
    });

    it('treats a value it cannot read as restored, so the part is never seeded again', () => {
        expect(parseSeedSentinel('regions', { name: 'uk', options: {}, appliedAt: 'x' })).toEqual({
            state: 'restored',
            name: 'uk',
        });
        // The regions have no work after the commit, so they are never only committed.
        expect(parseSeedSentinel('regions', { ...seeded, regions: [] })).toMatchObject({ state: 'restored' });
        expect(parseSeedSentinel('sampleData', { ...seeded, name: 'demo' })).toEqual({
            state: 'restored',
            name: 'demo',
        });
        expect(parseSeedSentinel('structure', 'text')).toEqual({ state: 'restored', name: 'unknown' });
    });
});

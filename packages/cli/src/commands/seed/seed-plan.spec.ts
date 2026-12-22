import type { CreateRecordSeed, SeedPackReference } from '@vendure/common/lib/create-record';
import type { SeededPackSentinel, SeededRegionsSentinel } from '@vendure/common/lib/seed-sentinel';
import { describe, expect, it } from 'vitest';

import { EarlierSteps, planPart } from './seed-plan.js';
import type { SeedState } from './seed-state.js';

const pack: SeedPackReference = {
    name: 'demo',
    source: { type: 'package', package: 'demo-pack', version: '1.0.0' },
    answers: { size: 'small' },
};
const recorded: CreateRecordSeed = {
    regions: [{ preset: 'uk', options: {} }],
    structure: { ...pack, name: 'shop' },
    sampleData: pack,
};
const regionsSentinel: SeededRegionsSentinel = {
    state: 'complete',
    source: { type: 'core', version: '4.0.0' },
    committedAt: '2026-01-01T00:00:00.000Z',
    regions: [{ preset: 'uk', options: {} }],
};
const packSentinel: SeededPackSentinel = {
    ...pack,
    state: 'complete',
    committedAt: '2026-01-01T00:00:00.000Z',
};
const appliedBefore: EarlierSteps = {
    regions: { status: 'already-applied' },
    structure: { status: 'applied' },
};

function state(changes: Partial<SeedState> = {}): SeedState {
    return {
        sentinels: {},
        hasSetupData: false,
        hasShopData: false,
        hasSeveralStores: false,
        ...changes,
    };
}

/** Plans the sample data, with its own sentinel and the regions already seeded. */
function planSampleData(sentinel?: SeedState['sentinels']['sampleData']) {
    const sentinels = { regions: regionsSentinel, sampleData: sentinel };
    return planPart('sampleData', recorded, state({ sentinels, hasSetupData: true }), appliedBefore);
}

function skipped(reason: string) {
    return {
        action: 'done',
        step: expect.objectContaining({ status: 'skipped', reason: expect.stringContaining(reason) }),
    };
}

describe('planPart()', () => {
    it.each(['regions', 'structure', 'sampleData'] as const)(
        'create.json records no %s: skips it, also when the database has it',
        part => {
            const nothing: CreateRecordSeed = { regions: [], structure: null, sampleData: null };
            expect(planPart(part, nothing, state(), {})).toEqual(skipped('create.json records no'));
            const restored = { state: 'restored', name: 'copy' } as const;
            expect(planPart(part, nothing, state({ sentinels: { [part]: restored } }), {})).toEqual(
                skipped('create.json records no'),
            );
        },
    );

    it('restored from a copy: skips it, also for a pack with the same name', () => {
        expect(planSampleData({ state: 'restored', name: 'demo' })).toEqual(skipped('restored from "demo"'));
    });

    it('complete with the same seed: reports it as already applied, whatever the version', () => {
        const alreadyApplied = { action: 'done', step: { status: 'already-applied', name: 'demo' } };
        expect(planSampleData(packSentinel)).toEqual(alreadyApplied);
        expect(
            planSampleData({
                ...packSentinel,
                source: { type: 'package', package: 'demo-pack', version: '2.0.0' },
            }),
        ).toEqual(alreadyApplied);
        expect(planPart('regions', recorded, state({ sentinels: { regions: regionsSentinel } }), {})).toEqual(
            { action: 'done', step: { status: 'already-applied', name: 'uk' } },
        );
    });

    it('committed with the same pack: finishes it, and says when the answers differ', () => {
        expect(planSampleData({ ...packSentinel, state: 'committed' })).toEqual({
            action: 'finish',
            name: 'demo',
            otherAnswers: false,
        });
        expect(planSampleData({ ...packSentinel, state: 'committed', answers: {} })).toEqual({
            action: 'finish',
            name: 'demo',
            otherAnswers: true,
        });
    });

    it.each(['complete', 'committed'] as const)('%s with another pack or source: skips it', seedState => {
        expect(planSampleData({ ...packSentinel, state: seedState, name: 'other' })).toEqual(
            skipped('seeded with "other"'),
        );
        expect(
            planSampleData({
                ...packSentinel,
                state: seedState,
                source: { type: 'package', package: 'other-pack', version: '1.0.0' },
            }),
        ).toEqual(skipped('seeded with "demo"'));
    });

    it('complete with other answers: skips it', () => {
        expect(planSampleData({ ...packSentinel, answers: { size: 'large' } })).toEqual(
            skipped('other answers'),
        );
        const regions = { ...regionsSentinel, regions: [{ preset: 'uk', options: { country: 'GB' } }] };
        expect(planPart('regions', recorded, state({ sentinels: { regions } }), {})).toEqual(
            skipped('other answers'),
        );
    });

    it('an earlier recorded part is not complete: waits for it', () => {
        const waiting = state({ sentinels: { regions: regionsSentinel } });
        for (const status of ['failed', 'skipped'] as const) {
            expect(
                planPart('sampleData', recorded, waiting, { ...appliedBefore, structure: { status } }),
            ).toEqual(skipped('only after the recorded structure'));
        }
        expect(planPart('structure', recorded, waiting, { regions: { status: 'failed' } })).toEqual(
            skipped('only after the recorded preset'),
        );
    });

    it('does not wait for a part that create.json does not record', () => {
        const only: CreateRecordSeed = { regions: [], structure: null, sampleData: pack };
        const notRecorded: EarlierSteps = {
            regions: { status: 'skipped' },
            structure: { status: 'skipped' },
        };
        expect(planPart('sampleData', only, state(), notRecorded)).toEqual({ action: 'seed', name: 'demo' });
    });

    it.each(['hasSetupData', 'hasShopData', 'hasSeveralStores'] as const)(
        'the first part, with %s: skips it',
        field => {
            expect(planPart('regions', recorded, state({ [field]: true }), {})).toEqual(
                skipped('set up another way'),
            );
        },
    );

    it('a later part: needs a shop without products, orders and customers', () => {
        const later = (changes: Partial<SeedState>) =>
            state({ sentinels: { regions: regionsSentinel }, hasSetupData: true, ...changes });
        const plan = (part: 'structure' | 'sampleData', changes: Partial<SeedState>) =>
            planPart(part, recorded, later(changes), appliedBefore);

        expect(plan('structure', {})).toEqual({ action: 'seed', name: 'shop' });
        expect(plan('sampleData', {})).toEqual({ action: 'seed', name: 'demo' });
        expect(plan('structure', { hasShopData: true })).toEqual(skipped('already has products'));
        expect(plan('sampleData', { hasShopData: true })).toEqual(skipped('already has products'));
        // The structure can create Stores, so only the structure needs a single one.
        expect(plan('structure', { hasSeveralStores: true })).toEqual(skipped('several Stores'));
        expect(plan('sampleData', { hasSeveralStores: true })).toEqual({ action: 'seed', name: 'demo' });
    });

    it('an empty database: seeds the regions, then the later parts in the same run', () => {
        expect(planPart('regions', recorded, state(), {})).toEqual({ action: 'seed', name: 'uk' });
        expect(planPart('structure', recorded, state(), { regions: { status: 'applied' } })).toEqual({
            action: 'seed',
            name: 'shop',
        });
    });
});

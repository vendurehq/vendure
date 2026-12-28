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
    it.each(['structure', 'regions', 'sampleData'] as const)(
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
        for (const status of ['failed', 'skipped'] as const) {
            expect(planPart('regions', recorded, state(), { structure: { status } })).toEqual(
                skipped('also records structure'),
            );
            expect(
                planPart('sampleData', recorded, state(), {
                    structure: { status: 'applied' },
                    regions: { status },
                }),
            ).toEqual(skipped('also records regions'));
        }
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
            const inUse = state({ [field]: true });
            const withoutStructure = { ...recorded, structure: null };
            expect(planPart('structure', recorded, inUse, {})).toEqual(skipped('set up another way'));
            expect(planPart('regions', withoutStructure, inUse, {})).toEqual(skipped('set up another way'));
        },
    );

    it('the structure, after the regions were seeded: skips it', () => {
        const seeded = state({ sentinels: { regions: regionsSentinel }, hasSetupData: true });
        expect(planPart('structure', recorded, seeded, {})).toEqual(skipped('has its regions already'));
    });

    it('a later part: needs a shop without products, orders and customers', () => {
        const plan = (part: 'regions' | 'sampleData', changes: Partial<SeedState>) =>
            planPart(
                part,
                recorded,
                state({ sentinels: { structure: packSentinel }, hasSetupData: true, ...changes }),
                appliedBefore,
            );

        for (const part of ['regions', 'sampleData'] as const) {
            expect(plan(part, {})).toMatchObject({ action: 'seed' });
            // The structure can create Stores.
            expect(plan(part, { hasSeveralStores: true })).toMatchObject({ action: 'seed' });
            expect(plan(part, { hasShopData: true })).toEqual(skipped('already has products'));
        }
    });

    it('an empty database: seeds the structure, then the later parts in the same run', () => {
        expect(planPart('structure', recorded, state(), {})).toEqual({ action: 'seed', name: 'shop' });
        expect(planPart('regions', recorded, state(), { structure: { status: 'applied' } })).toEqual({
            action: 'seed',
            name: 'uk',
        });
    });
});

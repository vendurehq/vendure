import {
    CreateRecordRegion,
    CreateRecordSeed,
    isSameSeedPack,
    SeedPackReference,
} from '@vendure/common/lib/create-record';
import {
    SEED_PART_LABELS,
    SEED_PARTS,
    SeededPackSentinel,
    SeededRegionsSentinel,
    SeedPart,
    SeedSentinels,
} from '@vendure/common/lib/seed-sentinel';
import { isDeepStrictEqual } from 'node:util';

import type { SeedState } from './seed-state.js';
import type { SeedStep } from './seed.schema.js';

/**
 * What to do with a part:
 *
 * - `seed`: seed what `.vendure/create.json` records;
 * - `finish`: the data is committed, so only repeat the work after the commit;
 * - `done`: nothing to do, with the step to report.
 */
export type PartPlan =
    | { action: 'seed'; name: string }
    | { action: 'finish'; name: string; otherAnswers: boolean }
    | { action: 'done'; step: SeedStep };

/** The steps of the parts that were handled before the part that is planned. */
export type EarlierSteps = Partial<Record<SeedPart, SeedStep>>;

const NEVER_SEEDED = 'It is never seeded.';

/**
 * Decides what `vendure seed --first-run` does with one part, from what `.vendure/create.json`
 * records and what the database records. The first row that matches applies:
 *
 * | create.json | Database | Action |
 * | --- | --- | --- |
 * | nothing | anything | skip |
 * | a seed | restored from a copy | skip |
 * | a seed | complete, the same seed | already applied |
 * | a seed | committed, the same pack and source | repeat the work after the commit |
 * | a seed | committed or complete, another seed | skip |
 * | a seed | no sentinel, an earlier recorded part is not complete | skip, it waits |
 * | a seed | no sentinel, in use, see {@link findUse} | skip |
 * | a seed | no sentinel, empty | seed |
 *
 * The same seed has the same name, source and answers. The version does not matter.
 */
export function planPart(
    part: SeedPart,
    recorded: CreateRecordSeed,
    state: SeedState,
    earlier: EarlierSteps,
): PartPlan {
    const seed = part === 'regions' ? recorded.regions : recorded[part];
    if (!seed || (Array.isArray(seed) && !seed.length)) {
        return skip(undefined, `create.json records no ${SEED_PART_LABELS[part]}`);
    }
    const name = seedName(seed);
    const sentinel = state.sentinels[part];
    if (sentinel) {
        return planSeededPart(part, name, seed, sentinel);
    }
    const waitsFor = earlierParts(part).find(
        p => isRecorded(recorded, p) && !['applied', 'already-applied'].includes(earlier[p]?.status ?? ''),
    );
    if (waitsFor) {
        return skip(
            name,
            `create.json also records ${SEED_PART_LABELS[waitsFor]}, which must be seeded into this database first`,
        );
    }
    const inUse = findUse(part, state, earlier);
    return inUse ? skip(name, inUse) : { action: 'seed', name };
}

function planSeededPart(
    part: SeedPart,
    name: string,
    seed: CreateRecordRegion[] | SeedPackReference,
    sentinel: NonNullable<SeedSentinels[SeedPart]>,
): PartPlan {
    if (sentinel.state === 'restored') {
        return skip(name, `The database was restored from "${sentinel.name}". ${NEVER_SEEDED}`);
    }
    const { sameSource, sameAnswers } = compare(seed, sentinel);
    if (sameSource && sentinel.state === 'committed') {
        return { action: 'finish', name, otherAnswers: !sameAnswers };
    }
    if (sameSource && sameAnswers) {
        return { action: 'done', step: { status: 'already-applied', name } };
    }
    const seededName = 'regions' in sentinel ? regionNames(sentinel.regions) : sentinel.name;
    return skip(
        name,
        sameSource
            ? `This database was seeded with other answers for its ${SEED_PART_LABELS[part]}. A part is seeded once`
            : `This database was seeded with "${seededName}" for its ${SEED_PART_LABELS[part]}. A part is seeded once`,
    );
}

function compare(
    seed: CreateRecordRegion[] | SeedPackReference,
    sentinel: SeededRegionsSentinel | SeededPackSentinel,
): { sameSource: boolean; sameAnswers: boolean } {
    if (Array.isArray(seed) || 'regions' in sentinel) {
        const seeded = 'regions' in sentinel ? sentinel.regions : [];
        const wanted = Array.isArray(seed) ? seed : [];
        return {
            sameSource: regionNames(seeded) === regionNames(wanted),
            sameAnswers: isDeepStrictEqual(seeded, wanted),
        };
    }
    return {
        sameSource: isSameSeedPack(seed, sentinel),
        sameAnswers: isDeepStrictEqual(seed.answers, sentinel.answers),
    };
}

/** Why the database is not empty enough for a part without a sentinel, as `@vendure/core` checks it. */
function findUse(part: SeedPart, state: SeedState, earlier: EarlierSteps): string | undefined {
    const hasEarlierPart = earlierParts(part).some(
        p => state.sentinels[p] !== undefined || earlier[p]?.status === 'applied',
    );
    if (!hasEarlierPart) {
        if (part === 'structure' && state.sentinels.regions) {
            return `The database has its regions already, and the structure is seeded before them. ${NEVER_SEEDED}`;
        }
        return state.hasSetupData || state.hasShopData || state.hasSeveralStores
            ? `The database has setup data and no sentinel of an earlier seed, so it was set up another way. ${NEVER_SEEDED}`
            : undefined;
    }
    return state.hasShopData ? 'The shop already has products, orders or customers' : undefined;
}

function isRecorded(recorded: CreateRecordSeed, part: SeedPart): boolean {
    return part === 'regions' ? recorded.regions.length > 0 : recorded[part] !== null;
}

function earlierParts(part: SeedPart): SeedPart[] {
    return SEED_PARTS.slice(0, SEED_PARTS.indexOf(part));
}

function seedName(seed: CreateRecordRegion[] | SeedPackReference): string {
    return Array.isArray(seed) ? regionNames(seed) : seed.name;
}

function regionNames(regions: CreateRecordRegion[]): string {
    return regions.map(region => region.preset).join(', ');
}

function skip(name: string | undefined, reason: string): PartPlan {
    return { action: 'done', step: { status: 'skipped', ...(name ? { name } : {}), reason } };
}

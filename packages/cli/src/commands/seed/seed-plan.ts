import type {
    CreateRecordRegion,
    CreateRecordSeed,
    SeedPackReference,
} from '@vendure/common/lib/create-record';
import {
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
 * | a seed | no sentinel, in use | skip |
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
        return skip(undefined, `create.json records no ${PART_NAMES[part]}`);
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
            `It is seeded only after the recorded ${PART_NAMES[waitsFor]} was applied to this database`,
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
            ? `The ${PART_NAMES[part]} of this database was seeded with other answers. A part is seeded once`
            : `The ${PART_NAMES[part]} of this database was seeded with "${seededName}". A part is seeded once`,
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
    const packageOf = ({ source }: Pick<SeededPackSentinel, 'source'>) =>
        source.type === 'package' ? source.package : undefined;
    return {
        sameSource:
            seed.name === sentinel.name &&
            seed.source.type === sentinel.source.type &&
            packageOf(seed) === packageOf(sentinel),
        sameAnswers: isDeepStrictEqual(seed.answers, sentinel.answers),
    };
}

/** Why the database is not empty enough for a part without a sentinel, as `@vendure/core` checks it. */
function findUse(part: SeedPart, state: SeedState, earlier: EarlierSteps): string | undefined {
    const hasEarlierPart = earlierParts(part).some(
        p => state.sentinels[p] !== undefined || earlier[p]?.status === 'applied',
    );
    if (!hasEarlierPart) {
        return state.hasSetupData || state.hasShopData || state.hasSeveralStores
            ? `The database has setup data and no vendure.seed.regions sentinel, so it was set up another way. ${NEVER_SEEDED}`
            : undefined;
    }
    if (state.hasShopData) {
        return 'The shop already has products, orders or customers';
    }
    return part === 'structure' && state.hasSeveralStores ? 'The shop already has several Stores' : undefined;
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

export const PART_NAMES: Record<SeedPart, string> = {
    regions: 'preset',
    structure: 'structure',
    sampleData: 'sample data',
};

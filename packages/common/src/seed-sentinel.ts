/*
 * What `vendure seed` stores in the database about the parts it seeded. `@vendure/core` writes
 * these records, the CLI reads them without starting Vendure, and a tool that restores a database
 * writes them with {@link restoredSeedSentinels}. This module imports no `node:` module, so any
 * package can use it.
 */

import type { CreateRecordRegion, SeedAnswers, SeedSource } from './create-record';
import { isRecord } from './shared-utils';

/**
 * @description
 * The parts a database is seeded in, in this order:
 *
 * - `structure`: a {@link SeedPack} that sets up the shop, for example its Stores and Markets;
 * - `regions`: the presets, which set the currency, tax, zones and shipping of the Markets;
 * - `sampleData`: a {@link SeedPack} that adds sample products, customers or orders.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
export const SEED_PARTS = ['structure', 'regions', 'sampleData'] as const;

/**
 * @description
 * One of the {@link SEED_PARTS}.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
export type SeedPart = (typeof SEED_PARTS)[number];

/**
 * @description
 * A part that a {@link SeedPack} fills.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
export type SeedPackPart = Exclude<SeedPart, 'regions'>;

/**
 * @description
 * The settings-store namespace of the seed sentinels.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
export const SEED_SETTINGS_NAMESPACE = 'vendure.seed';

/**
 * @description
 * The settings-store key of each part's sentinel, for example `vendure.seed.regions`.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
export const SEED_SENTINEL_KEYS: Readonly<Record<SeedPart, string>> = {
    regions: `${SEED_SETTINGS_NAMESPACE}.regions`,
    structure: `${SEED_SETTINGS_NAMESPACE}.structure`,
    sampleData: `${SEED_SETTINGS_NAMESPACE}.sampleData`,
};

/** The name of each part in messages. */
export const SEED_PART_LABELS: Readonly<Record<SeedPart, string>> = {
    regions: 'regions',
    structure: 'structure',
    sampleData: 'sample data',
};

/**
 * The tables whose rows show that a database is in use, without the configured prefix. `setup` is
 * what the presets create, and `shop` is what must be absent before a later part is seeded.
 * `@vendure/core` counts the same entities before it seeds. Payment methods and stock locations are
 * not among them, as Vendure or a payment plugin can create them on the first start.
 */
export const SEED_IN_USE_TABLES = {
    setup: {
        countries: 'region',
        zones: 'zone',
        taxCategories: 'tax_category',
        taxRates: 'tax_rate',
        shippingMethods: 'shipping_method',
    },
    shop: { products: 'product', orders: 'order', customers: 'customer' },
} as const;

/**
 * What in a database keeps a part without a sentinel from being seeded, or `undefined`. The first
 * part needs an empty database (`in-use`). A later part needs a shop without products, orders and
 * customers (`shop-data`), and can follow a structure that created Stores.
 */
export function findSeedBlocker(
    data: { hasSetupData: boolean; hasShopData: boolean; hasSeveralStores: boolean },
    hasEarlierPart: boolean,
): 'in-use' | 'shop-data' | undefined {
    if (hasEarlierPart) {
        return data.hasShopData ? 'shop-data' : undefined;
    }
    return data.hasSetupData || data.hasShopData || data.hasSeveralStores ? 'in-use' : undefined;
}

/**
 * @description
 * What every sentinel of a seeded part holds.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
export interface SeededPartSentinel {
    /**
     * `committed`: the data is in the database, and the work after the commit has not finished.
     * The next run repeats that work. `complete`: nothing is left to do.
     */
    state: 'committed' | 'complete';
    /** Where the seed code came from, with its version. */
    source: SeedSource | { type: 'core'; version: string };
    /** An ISO 8601 date-time string. */
    committedAt: string;
    /** An ISO 8601 date-time string. Set with the state `complete`. */
    completedAt?: string;
}

/**
 * @description
 * The sentinel of the `regions` part.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
export interface SeededRegionsSentinel extends SeededPartSentinel {
    /** Presets have no work after the commit, so the regions are complete at once. */
    state: 'complete';
    regions: CreateRecordRegion[];
}

/**
 * @description
 * The sentinel of a part that a {@link SeedPack} filled.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
export interface SeededPackSentinel extends SeededPartSentinel {
    /** The name of the seed pack. */
    name: string;
    /** The answers as they were given, without the defaults of the pack. */
    answers: SeedAnswers;
}

/**
 * @description
 * The sentinel of a part in a database that was restored from a copy. Such a part is never seeded.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
export interface RestoredSentinel {
    state: 'restored';
    /** The name of the copy, for messages. */
    name: string;
}

/**
 * @description
 * The sentinel of each part. An absent part has not been seeded.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
export interface SeedSentinels {
    regions?: SeededRegionsSentinel | RestoredSentinel;
    structure?: SeededPackSentinel | RestoredSentinel;
    sampleData?: SeededPackSentinel | RestoredSentinel;
}

/**
 * @description
 * The settings-store entries that mark a database as already seeded, one for each part. A tool that
 * restores a database from a copy writes those the database does not have, in the global scope (an
 * empty `scope`), so that `vendure seed --first-run` adds nothing to the restored data.
 *
 * `name` names the copy, and is shown in messages.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
export function restoredSeedSentinels(name: string): Array<{ key: string; value: RestoredSentinel }> {
    return SEED_PARTS.map(part => ({ key: SEED_SENTINEL_KEYS[part], value: { state: 'restored', name } }));
}

/**
 * Reads the stored value of a part's sentinel. A value this version cannot read counts as restored,
 * because the part has been dealt with in some way and must not be seeded again.
 */
export function parseSeedSentinel<P extends SeedPart>(part: P, value: unknown): SeedSentinels[P] {
    if (value === undefined || value === null) {
        return undefined;
    }
    const isSeeded =
        isRecord(value) &&
        isRecord(value.source) &&
        (part === 'regions'
            ? value.state === 'complete' && Array.isArray(value.regions)
            : (value.state === 'complete' || value.state === 'committed') &&
              typeof value.name === 'string' &&
              isRecord(value.answers));
    if (isSeeded) {
        return value as unknown as SeedSentinels[P];
    }
    const name = isRecord(value) && typeof value.name === 'string' ? value.name : 'unknown';
    return { state: 'restored', name };
}

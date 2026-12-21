import type { CustomFields } from '@vendure/core';
import type { DataSourceOptions } from 'typeorm';

/** The database types of the fixtures. `sqlite` serves both the `sqljs` and `sqlite` e2e drivers. */
export type V3FixtureDatabase = 'sqlite' | 'postgres' | 'mysql' | 'mariadb';

/** The Vendure 3 release of each minor, from `versions.json`, such as `{ '3.8': '3.8.3' }`. */
export const V3_FIXTURE_RELEASES: Record<string, string>;
export const V3_FIXTURE_DATABASES: V3FixtureDatabase[];

/**
 * A variant of the fixture shop: the same shop, written by a v3 server with another setup.
 * `uuid`: UUID primary keys (`UuidIdStrategy`). `schema`: the tables in the Postgres schema
 * `v3shop`. `prefix`: the `entityPrefix` `v3fx_`.
 */
export type V3FixtureVariant = 'uuid' | 'schema' | 'prefix';

export interface V3FixtureVariantSetup {
    /** The database types that the variant applies to. */
    dbs: V3FixtureDatabase[];
    /** Merged into the connection options of the v3 server and of a loaded fixture. */
    connection?: { schema?: string; entityPrefix?: string };
    /** The id strategy of the v3 server. A v4 config that upgrades the fixture uses the same. */
    entityIdStrategy?: 'uuid';
}

export const V3_FIXTURE_VARIANTS: Record<V3FixtureVariant, V3FixtureVariantSetup>;

/** The variants that apply to a database type. */
export function v3FixtureVariantsOf(db: V3FixtureDatabase): V3FixtureVariant[];
/** The timeout of a spec's setup which may build a fixture first (10 minutes). */
export const V3_FIXTURE_BUILD_TIMEOUT_MS: number;
/**
 * The custom fields of the fixture shop, as a v4 config declares them: the price custom fields are
 * on PriceListEntry. A v4 config that upgrades a fixture declares them, or its schema migration
 * drops their columns.
 */
export const V3_FIXTURE_CUSTOM_FIELDS: CustomFields;

/** The usage pattern of a v3 Channel, which the v4 migration detects. */
export type V3FixtureChannelPattern =
    | 'default'
    | 'region'
    | 'touchpoint'
    | 'b2b'
    | 'tenant'
    | 'seller'
    | 'seller-and-store'
    | 'shared-seller';

/** The kind of a Channel that the v4 migration detects (`SellerChannelKind` of `@vendure/common/lib/upgrade-steps`). */
export type V3FixtureSellerKind = 'store' | 'seller' | 'seller-and-store';

export interface V3FixtureOrder {
    id: string;
    code: string;
    /** The Channel the order was placed in. `null` for a seller Order, which the split created. */
    channel: string | null;
    /** The codes of every Channel the order is assigned to. */
    channels: string[];
    state: string;
    type: 'Regular' | 'Aggregate' | 'Seller';
    active: boolean;
    currencyCode: string;
    aggregateOrderId: string | null;
    /** The prices as the v3 Admin API gave them. The upgrade must keep them. */
    totals: {
        subTotal: number;
        subTotalWithTax: number;
        shipping: number;
        shippingWithTax: number;
        total: number;
        totalWithTax: number;
    };
    lines: Array<{
        id: string;
        sku: string;
        quantity: number;
        unitPriceWithTax: number;
        linePriceWithTax: number;
        proratedLinePriceWithTax: number;
        discountedLinePriceWithTax: number;
    }>;
    surcharges: Array<{ sku: string; priceWithTax: number }>;
}

/**
 * What a fixture database holds, written by the seed when it built the fixture. The ids are those
 * of the database.
 */
export interface V3FixtureManifest {
    key: string;
    harness: string;
    minor: string;
    /** The variant of the fixture shop, `null` for the base fixture. */
    variant: V3FixtureVariant | null;
    /** The connection options of the variant, which the loaded fixture's options include. */
    connection: { schema?: string; entityPrefix?: string };
    /** The @vendure/core release that wrote the database. */
    release: string;
    vendureVersion: string;
    db: V3FixtureDatabase;
    serverVersion: string;
    /** The session timezone of the v3 server on Postgres, which wrote its `timestamp` columns. */
    timezone: string | null;
    /** The names of the v3 migrations in the `migrations` table. */
    migrations: string[];
    /**
     * The row count of every table of the v3 entities, and of `migrations`, by table name without
     * the `entityPrefix`.
     */
    tables: Record<string, number>;
    /**
     * The Channels. `sellerKind` is the kind that `detectSellerChannels()` of the v4 migration gives
     * the Channel, `null` for the default Channel.
     */
    channels: Array<{
        code: string;
        id: string;
        token: string;
        pattern: V3FixtureChannelPattern;
        sellerKind: V3FixtureSellerKind | null;
    }>;
    admins: Array<{ name: string; id: string; emailAddress: string; channels: string[] }>;
    /** The API keys, with their secrets. */
    apiKeys: Array<{ name: string; id: string; apiKey: string; channels: string[] }>;
    customers: Array<{ emailAddress: string; channel: string; password: string | null }>;
    stockLocations: Record<string, string>;
    orders: V3FixtureOrder[];
    seedMs: number;
    dumpBytes: number;
    buildMs: { install: number; seed: number; dump: number };
}

export interface LoadedV3Fixture {
    /** The connection to the loaded database, to merge into the `dbConnectionOptions` of a config. */
    dbConnectionOptions: DataSourceOptions;
    manifest: V3FixtureManifest;
    loadMs: number;
}

export function getHarnessHash(): string;

/** The fixture database type for the `DB` env var of the e2e tests. */
export function fixtureDbOf(dbEnv?: string): V3FixtureDatabase;

export function fixtureFiles(
    minor: string,
    db: V3FixtureDatabase,
    variant?: V3FixtureVariant,
): { key: string; dump: string; manifest: string; lock: string };

/** The manifest of the fixture, which is built first when the cache has none (about a minute). */
export function ensureV3Fixture(
    minor: string,
    db: V3FixtureDatabase,
    options?: { force?: boolean; log?: (message: string) => void; variant?: V3FixtureVariant },
): Promise<V3FixtureManifest>;

export function buildV3Fixture(
    minor: string,
    db: V3FixtureDatabase,
    options?: { log?: (message: string) => void; variant?: V3FixtureVariant },
): Promise<V3FixtureManifest>;

/**
 * Loads the fixture into a new database: on a server, `<slot prefix><name>`, created again on each
 * call; on SQLite, a copy at `<sqliteDir>/<name>.sqlite`.
 */
export function loadV3Fixture(
    minor: string,
    db: V3FixtureDatabase,
    options?: {
        name?: string;
        sqliteDir?: string;
        sqliteDriver?: 'sqljs' | 'better-sqlite3';
        log?: (message: string) => void;
        /** A variant of the fixture shop. Its connection options are part of the returned ones. */
        variant?: V3FixtureVariant;
    },
): Promise<LoadedV3Fixture>;

/** Drops the database of {@link loadV3Fixture}, or deletes the SQLite copy. */
export function dropV3Fixture(loaded: LoadedV3Fixture): Promise<void>;

/** A v3 server of the fixture shop, started by {@link startV3Server}. */
export interface V3Server {
    /** The base URL, such as `http://127.0.0.1:41234`. The APIs are `/shop-api` and `/admin-api`. */
    url: string;
    stop(): Promise<void>;
}

/**
 * Starts the v3 server of the fixture shop of a release on a database, in a child process, with
 * no worker. Resolves once it listens.
 */
export function startV3Server(minor: string, dbConnectionOptions: DataSourceOptions): Promise<V3Server>;

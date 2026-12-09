import { VendureDatabaseType } from '../connection/database-type';

/**
 * Range buckets for anonymizing entity and activity counts.
 * Schema v3 extends the upper range beyond 100k to distinguish
 * mid-market (100k-1M) from enterprise (1M+) scale.
 */
export type RangeBucket = '0' | '1-100' | '101-1k' | '1k-10k' | '10k-100k' | '100k-1M' | '1M+';

/**
 * Storage size buckets (database size, asset storage size).
 */
export type SizeBucket = '<100MB' | '100MB-1GB' | '1-10GB' | '10-50GB' | '50-250GB' | '250GB+';

/**
 * Process resident memory (RSS) buckets.
 */
export type MemoryBucket = '<256MB' | '256-512MB' | '512MB-1GB' | '1-2GB' | '2-4GB' | '4GB+';

/**
 * Coarse geographic macro-region derived from cloud region env vars or
 * timezone continent prefix. Never includes city, country, IP or exact region.
 */
export type MacroRegion = 'eu' | 'na' | 'apac' | 'latam' | 'mea';

/**
 * Vendor of the machine that runs Vendure, read from local DMI data.
 * `other` covers bare metal, on-premises hypervisors and vendors not on the list.
 */
export type HostingVendor =
    | 'aws'
    | 'gcp'
    | 'azure'
    | 'hetzner'
    | 'digitalocean'
    | 'ovh'
    | 'scaleway'
    | 'linode'
    | 'vultr'
    | 'upcloud'
    | 'exoscale'
    | 'oracle'
    | 'alibaba'
    | 'tencent'
    | 'other';

/**
 * Shortest cadence across custom scheduled tasks, used to evaluate worker
 * scale-to-zero eligibility.
 */
export type ScheduledTaskIntervalBucket = '<5m' | '5-15m' | '15-60m' | '1-24h' | '>24h' | 'none';

/**
 * Allowlisted Payment Service Provider identifiers.
 * Unknown or private handler codes are normalized to `'custom'` so custom
 * merchant/company vocabulary never leaves the server.
 */
export type KnownPsp =
    | 'vendure-payments'
    | 'stripe'
    | 'mollie'
    | 'adyen'
    | 'braintree'
    | 'paypal'
    | 'klarna'
    | 'square'
    | 'checkout-com'
    | 'worldpay'
    | 'authorize-net'
    | 'razorpay'
    | 'paystack'
    | 'mercado-pago'
    | 'payu'
    | 'revolut'
    | 'sumup'
    | 'dummy'
    | 'manual';

export type NormalizedPsp = KnownPsp | 'custom';

/**
 * Reason a telemetry event was sent. `startup` is the single send shortly after
 * bootstrap; `heartbeat` is the repeating daily send.
 */
export type SendReason = 'startup' | 'heartbeat';

/**
 * Runtime environment information (engine, package manager, hardware shape).
 * All fields are best-effort — any that cannot be resolved are omitted.
 */
export interface TelemetryRuntime {
    /** JavaScript runtime executing the process */
    runtimeType?: 'node' | 'bun' | 'deno';
    /** Package manager that launched the process or owns the project lockfile */
    packageManager?: 'npm' | 'pnpm' | 'yarn' | 'bun' | 'unknown';
    /** Host application module format inferred from package.json `"type"` */
    moduleFormat?: 'esm' | 'cjs';
    /** Whether the process is running under ts-node */
    tsNode?: boolean;
    /** Number of logical CPUs */
    cpuCount?: number;
    /** Total system memory rounded to whole gigabytes */
    totalMemoryGb?: number;
    /** Container cgroup memory limit rounded to 1 decimal gigabyte (Linux containers only) */
    containerMemoryLimitGb?: number;
    /** Resident set size (RSS) of the Node process at collection time */
    processMemoryRssBucket?: MemoryBucket;
}

/**
 * Supported database types for Vendure telemetry.
 * Derived from the driver names Vendure recognises, for type safety.
 * Note: 'better-sqlite3' is normalized to 'sqlite' in the collector.
 */
export type SupportedDatabaseType =
    | Extract<VendureDatabaseType, 'postgres' | 'mysql' | 'mariadb' | 'sqlite'>
    | 'other';

/**
 * Information about plugins used in the Vendure installation
 */
export interface TelemetryPluginInfo {
    /**
     * Names of detected Vendure plugin npm packages. Detected either from loaded
     * modules (official plugins by class name; third-party plugins via
     * require.cache under CommonJS) or from the public ecosystem packages
     * (`@vendure/*`, `@vendure-community/*`, `@vendure-platform/*`) declared in
     * the host package.json.
     * Private/custom plugin names are never collected.
     */
    npm: string[];
    /** Count of custom plugins (names are NOT collected for privacy) */
    customCount: number;
}

/**
 * Capped exact counts (0..50) for small configuration tables where a
 * `'1-100'` range bucket hides the difference between single-store and
 * multi-store/multi-market setups.
 */
export interface TelemetryScaleCounts {
    stores?: number;
    markets?: number;
    salesChannels?: number;
    channels?: number;
    stockLocations?: number;
    sellers?: number;
    paymentMethods?: number;
    shippingMethods?: number;
}

/**
 * Entity count metrics using range buckets for privacy
 */
export interface TelemetryEntityMetrics {
    entities: Partial<Record<string, RangeBucket>>;
    custom: {
        entityCount: number;
        totalRecords?: RangeBucket;
    };
    /** Order lifecycle breakdown (range-bucketed counts) */
    orders?: TelemetryOrderMetrics;
    /** Internationalization and currency breadth derived from Markets / Channels */
    i18n?: TelemetryI18nMetrics;
    /** Capped exact counts for small configuration entities */
    scale?: TelemetryScaleCounts;
}

/**
 * Internationalization breadth derived from the Market and Channel tables.
 */
export interface TelemetryI18nMetrics {
    /** Distinct language codes across all markets/channels */
    languages?: number;
    /** Distinct currency codes across all markets/channels */
    currencies?: number;
    /** Sorted allowlisted ISO CurrencyCode values configured across markets/channels */
    activeCurrencies?: string[];
    /** Whether configured markets/channels price tax-inclusive, tax-exclusive, or both */
    pricesIncludeTaxMix?: 'inclusive' | 'exclusive' | 'mixed';
}

/**
 * Order lifecycle metrics using range buckets for privacy. Every field is
 * independent — a single failed query leaves that field undefined.
 */
export interface TelemetryOrderMetrics {
    /** Orders where orderPlacedAt is not null (skipped on >100k order tables) */
    placed?: RangeBucket;
    /** Orders where active = true (skipped on >100k order tables) */
    active?: RangeBucket;
    /** Orders in the Draft state (skipped on >100k order tables) */
    draft?: RangeBucket;
    /** Orders placed within the last 30 days (always collected via indexed orderPlacedAt) */
    placedLast30d?: RangeBucket;
    /** Order counts keyed by OrderType (only types with count > 0, skipped on >100k tables) */
    byType?: Record<string, RangeBucket>;
}

/**
 * Privacy-safe payment capability and PSP ecosystem signals.
 * Contains NO GMV, AOV, transaction amounts, decline rates, or refund rates.
 */
export interface TelemetryPaymentMetrics {
    /** Exact count of enabled PaymentMethod records (capped at 50) */
    enabledMethodCount?: number;
    /** Whether any PaymentMethod is scoped to specific v4 Markets */
    usesMarketScopedMethods?: boolean;
    /** Allowlisted PSP identifiers registered in paymentOptions.paymentMethodHandlers */
    registeredPsps?: KnownPsp[];
    /** Count of non-allowlisted/custom payment handlers registered in config */
    customHandlerCount?: number;
    /** Allowlisted PSP identifiers with payments on orders placed in the last 30 days */
    activePspsLast30d?: NormalizedPsp[];
    /** Single allowlisted PSP with the highest payment count in the last 30 days */
    primaryPspLast30d?: NormalizedPsp;
    /** True when all payments in the last 30 days used only the dummy handler */
    dummyOnlyLast30d?: boolean;
    /** Range-bucketed count of Settled payments on orders placed in the last 30 days */
    settledPaymentsLast30d?: RangeBucket;
    /** Whether recent payments settle immediately, use two-step auth/capture, or both */
    captureMode?: 'immediate' | 'auth-capture' | 'mixed';
    /** Whether any order placed in the last 30 days has more than one Payment record */
    hasMultiPaymentOrders?: boolean;
    /** Whether any Refund exists for orders placed in the last 30 days */
    usesRefundsLast30d?: boolean;
    /** Whether any partial refund (refund.total < payment.amount) occurred in the last 30 days */
    usesPartialRefundsLast30d?: boolean;
    /** Whether any non-default RefundDestination was used in the last 30 days */
    usesAltRefundDestinations?: boolean;
    /** Allowlisted ISO CurrencyCode with the most placed orders in the last 30 days */
    primaryCurrencyLast30d?: string;
    /** Whether orders placed in the last 30 days span more than one currency */
    multiCurrencyOrdersLast30d?: boolean;
    /** Distinct non-empty Order.taxCountryCode values in the last 30 days (capped at 50) */
    distinctTaxCountriesLast30d?: number;
    /** Number of configured PaymentMethodEligibilityCheckers */
    eligibilityCheckerCount?: number;
    /** Number of configured custom RefundDestinationStrategies */
    refundDestinationCount?: number;
    /** Whether a custom RefundProcess is configured beyond the default */
    hasCustomRefundProcess?: boolean;
}

/**
 * Signals informing managed hosting (Vendure Cloud) sizing, region demand,
 * and self-hosted migration readiness.
 */
export interface TelemetryCloudReadiness {
    /** Database engine major version (e.g. 16 for PostgreSQL 16, 8 for MySQL 8) */
    dbMajorVersion?: number;
    /** Bucketed total database storage size (heartbeat-only, metadata query) */
    databaseSizeBucket?: SizeBucket;
    /** Bucketed sum of Asset.fileSize (heartbeat-only, skipped on >100k Asset tables) */
    assetStorageSizeBucket?: SizeBucket;
    /** Detected search engine architecture */
    searchEngine?: 'database' | 'elasticsearch' | 'typesense' | 'meilisearch' | 'custom' | 'none';
    /** Detected email transport category */
    emailTransport?:
        | 'managed'
        | 'smtp'
        | 'ses'
        | 'sendmail'
        | 'file'
        | 'custom-sender'
        | 'dev-mode'
        | 'testing'
        | 'custom'
        | 'none';
    /** Active admin UI / dashboard stack */
    dashboardStack?: 'v4-dashboard' | 'legacy-admin-ui' | 'none';
    /** Count of customer-defined scheduled tasks (excluding Vendure's built-in defaults) */
    customScheduledTaskCount?: number;
    /** Shortest interval across customer-defined scheduled tasks */
    minCustomScheduledTaskInterval?: ScheduledTaskIntervalBucket;
    /** Whether TypeORM `synchronize: true` is enabled */
    usesSynchronize?: boolean;
    /** Bucketed count of configured TypeORM migrations */
    migrationCount?: RangeBucket;
    /** Whether a custom VendureLogger is configured */
    hasCustomLogger?: boolean;
    /** Whether any EntityMetadataModifiers are configured */
    hasMetadataModifiers?: boolean;
    /** Number of custom HTTP middlewares configured (capped at 50) */
    middlewareCount?: number;
    /** Whether `@dbos-inc/dbos-sdk` or Cloud durable execution is detected */
    usesDbos?: boolean;
}

/**
 * Lightweight 24-hour in-memory activity buckets sent on heartbeats.
 * Counters reset on each heartbeat and never touch the database.
 */
export interface TelemetryActivity24h {
    shopApiRequests?: RangeBucket;
    adminApiRequests?: RangeBucket;
    jobsEnqueued?: RangeBucket;
}

/**
 * Deployment environment information
 */
export interface TelemetryDeployment {
    containerized?: boolean;
    cloudProvider?: string;
    /** Coarse macro-region (`eu`, `na`, `apac`, `latam`, `mea`) */
    macroRegion?: MacroRegion;
    /**
     * Vendor of the machine, from local DMI data (Linux only). Catches plain VMs
     * and Kubernetes nodes that set none of the platform environment variables
     * `cloudProvider` relies on.
     */
    hostingVendor?: HostingVendor;
    /** Whether the process runs in a Kubernetes pod */
    kubernetes?: boolean;
    workerMode?: 'integrated' | 'separate';
    serverless?: boolean;
    /** Present only when running on Vendure Cloud */
    vendureCloudDurableExecution?: boolean;
}

/**
 * Configuration snapshot (strategy class names only, no sensitive data)
 */
export interface TelemetryConfig {
    assetStorageType?: string;
    jobQueueType?: string;
    entityIdStrategy?: string;
    defaultLanguage?: string;
    customFieldsCount?: number;
    authenticationMethods?: string[];

    // Scale indicators (range-bucketed entity counts)
    channelCount?: RangeBucket;
    paymentMethodCount?: RangeBucket;
    shippingMethodCount?: RangeBucket;

    // Additional strategy names
    moneyStrategy?: string;
    cacheStrategy?: string;
    taxLineCalculationStrategy?: string;
    orderSellerStrategy?: string;
    stockReservationStrategy?: string;

    // Integration codes (paymentHandlerCodes are allowlisted PSPs in schema v3)
    paymentHandlerCodes?: string[];
    customPaymentHandlerCount?: number;
    shippingCalculatorCodes?: string[];
    fulfillmentHandlerCodes?: string[];

    // Customization counts
    promotionConditionCount?: number;
    promotionActionCount?: number;
    scheduledTaskCount?: number;
    paymentEligibilityCheckerCount?: number;
    refundDestinationCount?: number;

    // Custom fields breakdown (entity name -> count, only entries > 0)
    customFieldsPerEntity?: Record<string, number>;

    // Process customization flags
    hasCustomOrderProcess?: boolean;
    hasCustomPaymentProcess?: boolean;
    hasCustomFulfillmentProcess?: boolean;
    hasCustomRefundProcess?: boolean;

    // API / security posture — booleans and short enums only, never raw values
    apiIntrospectionEnabled?: boolean;
    trustProxyEnabled?: boolean;
    corsWildcardOrigin?: boolean;
    tokenMethods?: string[];
    requireVerification?: boolean;
    authDisabled?: boolean;
    /** True when superadmin identifier and password are both left at the 'superadmin' default */
    defaultSuperadminCredentials?: boolean;
    cookieSecure?: boolean;
    cookieSameSite?: string;
    settingsStoreFieldCount?: number;
    /**
     * Dotted VendureConfig paths of single-strategy fields whose live strategy
     * class differs from the default config. Paths only — never class names.
     */
    customizedStrategies?: string[];
}

/**
 * Feature adoption flags derived from entity counts and configuration.
 * These booleans give a quick overview of which major Vendure features
 * an installation is actively using.
 */
export interface TelemetryFeatures {
    /** More than one Channel configured */
    multiChannel?: boolean;
    /** More than one Store configured (v4) */
    multiStore?: boolean;
    /** More than one Market configured (v4) */
    multiMarket?: boolean;
    /** More than one SalesChannel configured (v4) */
    multiSalesChannel?: boolean;
    /** Using multi-vendor/marketplace features (Sellers > 1, Listings > 0, or custom OrderSellerStrategy) */
    multiVendor?: boolean;
    /** More than one StockLocation configured */
    multiStockLocation?: boolean;
    /** API keys in use */
    apiKeysEnabled?: boolean;
    /** Any custom fields defined */
    customFieldsInUse?: boolean;
    /** Scheduled tasks configured beyond defaults */
    scheduledTasks?: boolean;
    /** More than one distinct currency configured across markets/channels */
    multiCurrency?: boolean;
    /** PriceLists in use (v4) */
    priceListsInUse?: boolean;
    /** Seller Listings in use (v4) */
    sellerListingsInUse?: boolean;
    /** Cart stock reservations active (v4) */
    stockReservationsEnabled?: boolean;
    /** CustomerGroups or PriceLists in use (B2B signal) */
    b2bSignals?: boolean;
}

/**
 * Full telemetry payload sent to the collection endpoint
 */
export interface TelemetryPayload {
    // Required fields
    schemaVersion: number;
    installationId: string;
    timestamp: string;
    vendureVersion: string;
    nodeVersion: string;
    databaseType: SupportedDatabaseType;

    // Optional fields
    sendReason?: SendReason;
    uptimeSeconds?: number;
    environment?: string;
    platform?: string;
    runtime?: TelemetryRuntime;
    plugins?: TelemetryPluginInfo;
    metrics?: TelemetryEntityMetrics;
    deployment?: TelemetryDeployment;
    config?: TelemetryConfig;
    features?: TelemetryFeatures;
    cloudReadiness?: TelemetryCloudReadiness;
    payments?: TelemetryPaymentMetrics;
    activity24h?: TelemetryActivity24h;
}

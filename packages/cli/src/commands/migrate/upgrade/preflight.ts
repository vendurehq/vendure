import {
    defaultChannelJoinTable,
    MergedUpgradeEntityMapping,
    UpgradeEntityConflict,
    UPGRADE_ENTITY_SKIP,
    UPGRADE_DECISIONS_FILE,
    UPGRADE_ENTITY_MAPPING_FILE,
} from '@vendure/common/lib/upgrade-steps';
import { z } from 'zod';

import { LoadedUpgradeDecisions, upgradeEntityMapping } from './decisions-file.js';
import { isBeforeSchema, UpgradePhase } from './phase.js';
import type { DatabaseIdentity, SchemaReader } from './upgrade-database.js';
import { isUpgradeMigrationClass } from './upgrade-files.js';

/**
 * The codes of the preflight findings. They are stable: a script or an agent may match on them.
 * Add codes, never change or reuse one.
 */
export const PREFLIGHT_CODES = {
    /** The project's `@vendure/core` is older than the oldest v3 release the upgrade takes. */
    versionUnsupported: 'version-unsupported',
    /** The project's `@vendure/core` version could not be read. */
    versionUnknown: 'version-unknown',
    /** The config has `synchronize: true`, which would change the schema outside the migrations. */
    synchronizeOn: 'synchronize-on',
    /** The project has v3 migrations that have not run. */
    pendingV3Migrations: 'pending-v3-migrations',
    /** The `migrations` patterns match no file, while the database has applied migrations. */
    migrationsUnmatched: 'migrations-unmatched',
    /** The migration files could not be loaded, so the pending migrations are unknown. */
    migrationsUnreadable: 'migrations-unreadable',
    /** A plugin entity has a v3 Channels join table, and no v4 shape in the entity mapping. */
    entitiesMappingMissing: 'entities-mapping-missing',
    /**
     * Plugin packages declare the same entity, or the same join table, differently in
     * `vendure.upgrade.entities`, and the project's entity mapping does not settle it.
     */
    entitiesPackageConflict: 'entities-package-conflict',
    /** The project's entity mapping overrides the shape that a plugin package declares. */
    entitiesPackageOverridden: 'entities-package-overridden',
    /**
     * The project's entity mapping skips plugin entities (`Skip`): the upgrade leaves their v3
     * Channels join tables and rows as they are.
     */
    entitiesSkipped: 'entities-skipped',
    /** The migration asks for consent that the database has a backup. */
    backupConsent: 'backup-consent',
    /** `--db-url` was given, so the checks that read the Vendure config did not run. */
    configSkipped: 'config-skipped',
} as const;

export type PreflightCode = (typeof PREFLIGHT_CODES)[keyof typeof PREFLIGHT_CODES];

/**
 * How much a finding matters: `blocker` stops the upgrade, `decision` needs a person's answer in
 * the decisions file, `warning` should be checked, `info` needs nothing.
 */
export const findingSchema = z.object({
    code: z.string().describe('A stable code, such as synchronize-on'),
    severity: z.enum(['info', 'warning', 'decision', 'blocker']),
    message: z.string(),
    fix: z
        .object({
            description: z.string(),
            path: z.array(z.string()).optional(),
            input: z.record(z.string(), z.unknown()).optional(),
        })
        .optional()
        .describe('How to resolve it. When it is a command, path and input name it'),
    docs: z.string().optional().describe('A page of the documentation about it'),
});

export type Finding = z.infer<typeof findingSchema>;

/** The oldest v3 release the upgrade takes. An older database is upgraded to the latest 3.x first. */
export const MIN_V3_VERSION = { major: 3, minor: 7 } as const;

const DOCS_DATABASE_MIGRATION =
    'https://docs.vendure.io/guides/developer-guide/migrating-from-v3/database-migration';

const DOCS_PLUGIN_UPGRADE_STEPS =
    'https://docs.vendure.io/guides/developer-guide/migrating-from-v3/plugin-upgrade-steps';

/** The consent `vendure migrate upgrade run` asks for before it changes the database. */
export const BACKUP_CONSENT = 'backup';

/**
 * What the `backup` consent answers: the database, without credentials. Its digest changes with
 * the database, so a consent given for one database never applies to another.
 */
export function backupConsentPreview(database: DatabaseIdentity) {
    return { backupOf: database };
}

/** The suffix of the v3 join tables of the `channels` relations, such as `product_channels_channel`. */
const CHANNELS_JOIN_TABLE_SUFFIX = '_channels_channel';

/** Whether the table is a v3 join table of a `channels` relation, of a core or a plugin entity. */
export function isChannelsJoinTable(table: string): boolean {
    return table.endsWith(CHANNELS_JOIN_TABLE_SUFFIX);
}

/**
 * The v3 join tables of the `channels` relations of the core entities. The same list as
 * `CORE_JOIN_TABLES` in `@vendure/core`, which a v3 project's core does not export.
 */
export const CORE_CHANNEL_JOIN_TABLES = [
    'api_key',
    'asset',
    'collection',
    'customer',
    'facet',
    'facet_value',
    'order',
    'payment_method',
    'product',
    'product_option',
    'product_option_group',
    'product_variant',
    'promotion',
    'role',
    'shipping_method',
    'stock_location',
].map(entity => `${entity}${CHANNELS_JOIN_TABLE_SUFFIX}`);

export interface PreflightInput {
    db: SchemaReader;
    phase: UpgradePhase;
    database: DatabaseIdentity;
    decisions: LoadedUpgradeDecisions;
    /** The checks of the Vendure config. Absent when `--db-url` was given and the config was not loaded. */
    config?: {
        synchronize: boolean;
        /** Whether the config sets `migrations` patterns. */
        hasMigrationPatterns: boolean;
        /** The migration classes the patterns load, or why they could not load. */
        migrations: { names: string[] } | { error: string } | undefined;
    };
    /** The version of the project's `@vendure/core`, or `undefined` when it could not be read. */
    coreVersion: string | undefined;
}

export interface PreflightResult {
    findings: Finding[];
    /** The project's migrations that the database has not applied, when they could be read. */
    pendingMigrations: string[] | null;
}

/**
 * The checks that must pass before the upgrade migrations are generated and run. The phase
 * decides which apply: the v3 checks are for a database that has not started the upgrade.
 */
export async function runPreflight(input: PreflightInput): Promise<PreflightResult> {
    const findings: Finding[] = [];
    const { phase } = input;
    if (phase === 'empty' || phase === 'migrated') {
        return { findings, pendingMigrations: null };
    }
    if (isBeforeSchema(phase)) {
        findings.push(...versionFindings(input.coreVersion));
    }
    let pendingMigrations: string[] | null = null;
    if (input.config) {
        if (input.config.synchronize) {
            findings.push({
                code: PREFLIGHT_CODES.synchronizeOn,
                severity: 'blocker',
                message:
                    'The Vendure config has dbConnectionOptions.synchronize set to true. The upgrade changes the ' +
                    'schema with migrations only, and synchronize would change it at startup.',
                fix: { description: 'Set dbConnectionOptions.synchronize to false' },
                docs: DOCS_DATABASE_MIGRATION,
            });
        }
        const pending = await migrationFindings(input.db, input.config, phase);
        findings.push(...pending.findings);
        pendingMigrations = pending.pending;
    } else {
        findings.push({
            code: PREFLIGHT_CODES.configSkipped,
            severity: 'info',
            message:
                'The database was given with --db-url, so the Vendure config was not loaded. Its synchronize ' +
                'setting and its migrations were not checked.',
        });
    }
    if (isBeforeSchema(phase) || phase === 'in-progress') {
        const mapping = upgradeEntityMapping(input.decisions);
        findings.push(...packageEntityFindings(mapping));
        const unmapped = await unmappedPluginJoinTables(input.db, mapping);
        if (unmapped.length) {
            findings.push({
                code: PREFLIGHT_CODES.entitiesMappingMissing,
                severity: 'blocker',
                message:
                    `${unmapped.length} plugin entit${unmapped.length === 1 ? 'y has' : 'ies have'} v3 Channels join ` +
                    `tables, but no v4 shape in the entity mapping: ${unmapped.join(', ')}. The upgrade would ` +
                    'leave their rows behind.',
                fix: {
                    description:
                        `Run "vendure codemod channels", which writes ${UPGRADE_ENTITY_MAPPING_FILE}, or give each entity its ` +
                        `shape under "entities" in ${UPGRADE_DECISIONS_FILE}. A plugin package can declare the shapes ` +
                        'of its entities in "vendure.upgrade.entities" of its package.json',
                },
                docs: DOCS_DATABASE_MIGRATION,
            });
        }
        findings.push({
            code: PREFLIGHT_CODES.backupConsent,
            severity: 'info',
            message:
                `Back up the database (${describeIdentity(input.database)}) before you run the upgrade ` +
                'migrations. The phases that change the database ask for consent that it has a backup.',
        });
    }
    return { findings, pendingMigrations };
}

/** The findings of the project's `@vendure/core` version, for a database that is still v3. */
export function versionFindings(coreVersion: string | undefined): Finding[] {
    const match = coreVersion ? /^(\d+)\.(\d+)\./.exec(coreVersion) : null;
    if (!match) {
        return [
            {
                code: PREFLIGHT_CODES.versionUnknown,
                severity: 'warning',
                message:
                    `The version of @vendure/core in the project could not be read${coreVersion ? ` ("${coreVersion}")` : ''}. ` +
                    `The upgrade takes a database of Vendure ${MIN_V3_VERSION.major}.${MIN_V3_VERSION.minor} or later.`,
            },
        ];
    }
    const [major, minor] = [Number(match[1]), Number(match[2])];
    if (major < MIN_V3_VERSION.major || (major === MIN_V3_VERSION.major && minor < MIN_V3_VERSION.minor)) {
        return [
            {
                code: PREFLIGHT_CODES.versionUnsupported,
                severity: 'blocker',
                message:
                    `The project uses @vendure/core ${coreVersion}. The upgrade to v4 takes a database of Vendure ` +
                    `${MIN_V3_VERSION.major}.${MIN_V3_VERSION.minor} or later.`,
                fix: {
                    description:
                        'Upgrade to the latest 3.x release first, run its migrations, then upgrade to v4',
                },
                docs: DOCS_DATABASE_MIGRATION,
            },
        ];
    }
    return [];
}

async function migrationFindings(
    db: SchemaReader,
    config: NonNullable<PreflightInput['config']>,
    phase: UpgradePhase,
): Promise<{ findings: Finding[]; pending: string[] | null }> {
    if (!config.hasMigrationPatterns) {
        return { findings: [], pending: null };
    }
    if (!config.migrations || 'error' in config.migrations) {
        return {
            findings: [
                {
                    code: PREFLIGHT_CODES.migrationsUnreadable,
                    severity: 'warning',
                    message:
                        'The migration files of the config could not be loaded, so the migrations that have not run ' +
                        `are unknown${config.migrations ? `: ${config.migrations.error}` : ''}`,
                },
            ],
            pending: null,
        };
    }
    const executed = await db.executedMigrations();
    const loaded = config.migrations.names;
    if (!loaded.length && executed.length) {
        return {
            findings: [
                {
                    code: PREFLIGHT_CODES.migrationsUnmatched,
                    severity: 'blocker',
                    message:
                        'The migrations patterns of the config match no file, but the database has applied ' +
                        'migrations. If the patterns point at compiled output, build the project first.',
                    fix: { description: 'Fix dbConnectionOptions.migrations, or build the project' },
                },
            ],
            pending: null,
        };
    }
    const applied = new Set(executed);
    const pending = loaded.filter(name => !applied.has(name));
    // Before the upgrade, a pending migration is a v3 one, unless the upgrade generated it. Once it
    // has started, they are the upgrade's.
    const v3Pending = pending.filter(name => !isUpgradeMigrationClass(name));
    if (isBeforeSchema(phase) && v3Pending.length) {
        return {
            findings: [
                {
                    code: PREFLIGHT_CODES.pendingV3Migrations,
                    severity: 'blocker',
                    message:
                        `${v3Pending.length} migration${v3Pending.length === 1 ? ' has' : 's have'} not run: ` +
                        `${v3Pending.join(', ')}. Run them with the v3 project before the upgrade.`,
                    fix: {
                        description: 'Run the pending migrations with the v3 project',
                        path: ['migrate', 'run'],
                        input: {},
                    },
                },
            ],
            pending,
        };
    }
    return { findings: [], pending };
}

/** Packages that declare one entity, or one join table, differently. */
function packageConflictFinding(conflict: UpgradeEntityConflict): Finding {
    return {
        code: PREFLIGHT_CODES.entitiesPackageConflict,
        severity: 'blocker',
        message:
            `The packages ${conflict.packages.join(', ')} declare the v3 Channels entities ` +
            `${conflict.entities.join(', ')} (${conflict.channelJoinTables.join(', ')}) differently in ` +
            '"vendure.upgrade.entities" of their package.json.',
        fix: {
            description: `Give ${conflict.entities.join(', ')} the v4 shape under "entities" in ${UPGRADE_DECISIONS_FILE}`,
        },
        docs: DOCS_PLUGIN_UPGRADE_STEPS,
    };
}

/**
 * The finding of an entity that the project's mapping skips, which packages declare with different
 * join tables: the mapping must name each of them, as the upgrade does not guess which one is the
 * entity's.
 */
function skippedTablesFinding(conflict: UpgradeEntityConflict): Finding {
    const tables = conflict.channelJoinTables.join(', ');
    return {
        code: PREFLIGHT_CODES.entitiesPackageConflict,
        severity: 'blocker',
        message:
            `The entity mapping skips ${conflict.entities.join(', ')}, which the packages ` +
            `${conflict.packages.join(', ')} declare with different v3 join tables, and does not name ` +
            `the join tables ${tables} with a "channelJoinTable". A short "Skip" names none of them.`,
        fix: {
            description:
                `Give each of ${tables} an entry under "entities" in ${UPGRADE_DECISIONS_FILE}, ` +
                'for example { "shape": "Skip", "channelJoinTable": "<table>" }',
        },
        docs: DOCS_PLUGIN_UPGRADE_STEPS,
    };
}

/**
 * The findings of the entities that plugin packages declare: the conflicts between packages, and
 * the declarations that the project's entity mapping overrides.
 */
function packageEntityFindings(mapping: MergedUpgradeEntityMapping): Finding[] {
    const findings: Finding[] = mapping.conflicts.map(conflict =>
        conflict.skipped ? skippedTablesFinding(conflict) : packageConflictFinding(conflict),
    );
    const skipped = mapping.entities.filter(e => e.shape === UPGRADE_ENTITY_SKIP);
    const skippedTables = new Set(skipped.map(e => e.channelJoinTable));
    // A skipped declaration is reported as skipped
    const overridden = mapping.overridden.filter(
        e =>
            !skipped.some(s => s.entity === e.entity) &&
            !skippedTables.has(e.channelJoinTable ?? defaultChannelJoinTable(e.entity)),
    );
    if (overridden.length) {
        findings.push({
            code: PREFLIGHT_CODES.entitiesPackageOverridden,
            severity: 'info',
            message:
                'The entity mapping of the project overrides the v4 shape that plugin packages declare for ' +
                `${overridden.map(e => `${e.entity} (${e.package}: ${e.shape})`).join(', ')}.`,
        });
    }
    if (skipped.length) {
        findings.push({
            code: PREFLIGHT_CODES.entitiesSkipped,
            severity: 'info',
            message:
                `The entity mapping of the project skips ${skipped
                    .map(
                        e =>
                            `${e.entity} (${e.channelJoinTable}${e.package ? `, declared by ${e.package}` : ''})`,
                    )
                    .join(', ')}. ` +
                'The upgrade does not migrate their v3 Channels, and keeps the join tables and their rows. It drops ' +
                'only the foreign key of each join table to the v3 channel table, so that the channel table can go: ' +
                'the channelId values then name Channels which no longer exist.',
            docs: DOCS_PLUGIN_UPGRADE_STEPS,
        });
    }
    return findings;
}

/**
 * The `*_channels_channel` tables that are not those of a core entity, and that no entity of the
 * entity mapping, with a shape, has as its join table: its `channelJoinTable`, or the default name
 * of the entity's join table.
 */
export async function unmappedPluginJoinTables(
    db: SchemaReader,
    mapping: MergedUpgradeEntityMapping,
): Promise<string[]> {
    const core = new Set(CORE_CHANNEL_JOIN_TABLES);
    const plugin = (await db.tables()).filter(t => isChannelsJoinTable(t) && !core.has(t));
    const mapped = new Set(mapping.entities.map(entity => entity.channelJoinTable));
    return plugin.filter(t => !mapped.has(t));
}

function describeIdentity(database: DatabaseIdentity): string {
    return [
        database.type,
        database.host ? `${database.host}${database.port ? `:${database.port}` : ''}` : undefined,
        database.database,
        database.schema ? `schema ${database.schema}` : undefined,
    ]
        .filter(Boolean)
        .join(', ');
}

import {
    MergedUpgradeEntityMapping,
    mergeUpgradeEntityMapping,
    UPGRADE_ENTITY_SHAPES,
    UPGRADE_ENTITY_SKIP,
    UpgradeEntity,
} from '@vendure/common/lib/upgrade-steps';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import { MAPPING_FILE_NAME, readMappingFile } from '../../codemod/channels/mapping-file.js';

/**
 * The file that holds the decisions of a v3 to v4 upgrade, in the directory the command runs in.
 * `vendure migrate upgrade status` and `preview` read it, and the flags of `preview` override it.
 */
export const DECISIONS_FILE_NAME = 'vendure-v4-upgrade.json';

const entityShape = z.enum([...UPGRADE_ENTITY_SHAPES, UPGRADE_ENTITY_SKIP]);

/**
 * The v4 shape of each `ChannelAware` plugin entity, as in `vendure-v4-entities.json`, or `Skip`
 * for an entity whose v3 Channels the upgrade leaves as they are.
 */
const entityMapping = z.record(
    z.string(),
    z.union([
        entityShape,
        z.object({ shape: entityShape, channelJoinTable: z.string().optional() }).strict(),
        z.null(),
    ]),
);

/**
 * The schema of `vendure-v4-upgrade.json`. Every key is optional: a missing key keeps the default
 * of the helper it is passed to. The keys are the options of the v4 data migration helpers, such
 * as `defaultChannelAssignments` and `sellerChannels` of `migrateChannelsFromV3()`.
 */
export const upgradeDecisionsSchema = z
    .object({
        $schema: z.string().optional(),
        customerPools: z
            .enum(['shared', 'per-channel', 'per-seller'])
            .optional()
            .describe(
                'How the Customers of the v3 Channels are put into CustomerPools: one pool for every Store ' +
                    '(shared), one pool per Channel (per-channel) or one pool per Seller (per-seller)',
            ),
        defaultChannelAssignments: z
            .enum(['global', 'store'])
            .optional()
            .describe(
                'Where the role grants on the default Channel go: global (the default) or the default Store',
            ),
        defaultChannelIsStorefront: z
            .boolean()
            .optional()
            .describe('Whether Customers shop in the default Channel'),
        sellerChannels: z
            .record(z.string(), z.enum(['store', 'seller', 'seller-and-store']))
            .optional()
            .describe('The kind of a Channel by its code, whatever Seller detection finds'),
        entities: entityMapping
            .optional()
            .describe(
                `The v4 shape of each ChannelAware plugin entity, or ${UPGRADE_ENTITY_SKIP} to leave its v3 ` +
                    `Channels join table and rows as they are. It takes over ${MAPPING_FILE_NAME}, ` +
                    'which is read only when this key is missing',
            ),
        importedOrders: z
            .enum(['none'])
            .optional()
            .describe('Which Orders the order pricing backfill treats as imported. Only none for now'),
        v38RescaleRan: z
            .boolean()
            .optional()
            .describe('Whether the 3.8 migration that rescaled the promotions of cancelled lines ran'),
        rolling: z
            .boolean()
            .optional()
            .describe(
                'Keep the v3 tables until "vendure migrate upgrade finish", for a deployment in which v3 ' +
                    'servers keep serving anonymous catalog reads and search (no writes, no workers). ' +
                    'The --rolling flag overrides it',
            ),
        pluginSteps: z
            .record(z.string(), z.record(z.string(), z.record(z.string(), z.unknown())))
            .optional()
            .describe(
                'Options of the upgrade steps that plugin packages declare in their package.json, by package ' +
                    'name and step export. They override the options of the declaration, key by key',
            ),
    })
    .strict();

export type UpgradeDecisions = z.infer<typeof upgradeDecisionsSchema>;

/** The decisions of an upgrade, and where they came from. */
export interface LoadedUpgradeDecisions {
    /** The absolute path of the decisions file, whether it exists or not. */
    file: string;
    exists: boolean;
    decisions: UpgradeDecisions;
    /**
     * Where the plugin entity mapping comes from: the `entities` key of the decisions file,
     * `vendure-v4-entities.json`, or nowhere.
     */
    entitiesSource: 'decisions' | 'entities-file' | null;
    /**
     * The entities that the dependencies of the project declare in `vendure.upgrade.entities` of
     * their package.json. The entity mapping of the upgrade adds them under the project's own.
     */
    packageEntities?: UpgradeEntity[];
}

/**
 * The entity mapping of the upgrade: the project's own (the `entities` of the decisions, or
 * `vendure-v4-entities.json`), with the entities that the plugin packages declare under it. The
 * generator of `@vendure/core` merges them the same way.
 */
export function upgradeEntityMapping(decisions: LoadedUpgradeDecisions): MergedUpgradeEntityMapping {
    return mergeUpgradeEntityMapping(decisions.decisions.entities, decisions.packageEntities ?? []);
}

/** Thrown for a decisions file that cannot be read or that the schema rejects. */
export class InvalidDecisionsFileError extends Error {
    constructor(
        readonly file: string,
        readonly problems: string[],
    ) {
        super(`${file} is not valid: ${problems.join('; ')}`);
    }
}

/**
 * Reads and validates the decisions file. A missing file is no error: every decision then keeps
 * its default, and a preview names the decisions that are still open. Without an `entities` key,
 * the plugin entity mapping is read from `vendure-v4-entities.json` in `cwd`, which
 * `vendure codemod channels` writes.
 */
export function readUpgradeDecisions(cwd: string, file?: string): LoadedUpgradeDecisions {
    const filePath = path.resolve(cwd, file ?? DECISIONS_FILE_NAME);
    let decisions: UpgradeDecisions = {};
    const exists = fs.existsSync(filePath);
    if (exists) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        } catch (e) {
            throw new InvalidDecisionsFileError(filePath, [e instanceof Error ? e.message : String(e)]);
        }
        const result = upgradeDecisionsSchema.safeParse(parsed);
        if (!result.success) {
            throw new InvalidDecisionsFileError(
                filePath,
                result.error.issues.map(issue =>
                    issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
                ),
            );
        }
        decisions = result.data;
    } else if (file) {
        // A file the caller named must exist
        throw new InvalidDecisionsFileError(filePath, ['the file does not exist']);
    }
    // An empty mapping says nothing, so the file is read, as the generator of @vendure/core does
    if (decisions.entities && Object.keys(decisions.entities).length) {
        return { file: filePath, exists, decisions, entitiesSource: 'decisions' };
    }
    // Where the codemod writes it and the generator reads it: the directory the command runs in
    const mappingFile = path.join(cwd, MAPPING_FILE_NAME);
    let mapping: ReturnType<typeof readMappingFile>;
    try {
        mapping = readMappingFile(cwd);
    } catch (e) {
        throw new InvalidDecisionsFileError(mappingFile, [e instanceof Error ? e.message : String(e)]);
    }
    if (!mapping.exists) {
        return { file: filePath, exists, decisions, entitiesSource: null };
    }
    const entities = entityMapping.safeParse(mapping.raw);
    if (!entities.success) {
        throw new InvalidDecisionsFileError(mappingFile, [
            `invalid entries: ${mapping.invalid.join(', ') || entities.error.message}`,
        ]);
    }
    return {
        file: filePath,
        exists,
        decisions: { ...decisions, entities: entities.data },
        entitiesSource: 'entities-file',
    };
}

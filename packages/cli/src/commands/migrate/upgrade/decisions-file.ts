import {
    MergedUpgradeEntityMapping,
    mergeUpgradeEntityMapping,
    readProjectUpgradeEntityMapping,
    readUpgradeDecisionsFile,
    UpgradeEntity,
    V4UpgradeDecisions,
} from '@vendure/common/lib/upgrade-steps';

/** The decisions of an upgrade, and where they came from. */
export interface LoadedUpgradeDecisions {
    /** The absolute path of the decisions file, whether it exists or not. */
    file: string;
    exists: boolean;
    decisions: V4UpgradeDecisions;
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

/**
 * Reads and checks the decisions file, `file` or `vendure-v4-upgrade.json` in `cwd`, with the
 * project's entity mapping: the `entities` of the decisions, or else `vendure-v4-entities.json` in
 * `cwd`, which `vendure codemod channels` writes. A missing default file is no error: every
 * decision then keeps its default, and a preview names the decisions that are still open. Throws
 * an `InvalidUpgradeDecisionsError` of `@vendure/common`.
 */
export function loadUpgradeDecisions(cwd: string, file?: string): LoadedUpgradeDecisions {
    const { file: filePath, exists, decisions } = readUpgradeDecisionsFile(cwd, file);
    const entities = readProjectUpgradeEntityMapping(cwd, decisions);
    return {
        file: filePath,
        exists,
        decisions: entities ? { ...decisions, entities: entities.mapping } : decisions,
        entitiesSource: entities?.source ?? null,
    };
}

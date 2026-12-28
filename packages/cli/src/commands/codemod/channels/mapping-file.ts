import {
    isUpgradeEntityMappingValue,
    readUpgradeEntityMappingFile,
    UPGRADE_ENTITY_MAPPING_FILE,
    UPGRADE_ENTITY_SHAPES,
    UpgradeEntityMappingValue,
    UpgradeEntityShape,
} from '@vendure/common/lib/upgrade-steps';
import fs from 'fs-extra';
import path from 'node:path';

/** A v4 shape of a `ChannelAware` plugin entity. See `UPGRADE_ENTITY_SHAPES` in `@vendure/common`. */
export type EntityShape = UpgradeEntityShape;

/**
 * An entry with the name of the v3 join table of the entity's `channels` relation, for a relation
 * which had `@JoinTable({ name })`. The data migration reads it; the codemod needs the shape only.
 */
export interface EntityMappingEntry {
    shape: EntityShape;
    channelJoinTable?: string;
}

/** The mapping file: also `Skip`, for an entity that the upgrade leaves as it is, which the codemod does not rewrite. */
export type EntityMapping = Record<string, UpgradeEntityMappingValue | null>;

export interface LoadedMapping {
    /** The entities with a valid shape */
    shapes: Map<string, EntityShape>;
    /** The file as read, or empty when there is none */
    raw: EntityMapping;
    exists: boolean;
    /** Entries whose value is neither a shape, `Skip` nor null */
    invalid: string[];
}

export function isEntityShape(value: unknown): value is EntityShape {
    return typeof value === 'string' && (UPGRADE_ENTITY_SHAPES as readonly string[]).includes(value);
}

/** The v4 shape of a valid mapping value, or `undefined` for `Skip` and `null`. */
function shapeOf(value: UpgradeEntityMappingValue | null): EntityShape | undefined {
    const shape = value !== null && typeof value === 'object' ? value.shape : value;
    return isEntityShape(shape) ? shape : undefined;
}

/**
 * Reads `vendure-v4-entities.json` of the project, which names the shape of each `ChannelAware`
 * entity. The codemod reads it to rewrite the entities. It does not move their data: each
 * rewritten entity is flagged with the data migration helper of its shape. `null` marks an entity
 * whose shape is not chosen yet. A file that is not a JSON object throws, so a typo never leads
 * the codemod to treat every entity as unmapped and overwrite the file.
 */
export function readMappingFile(projectDir: string): LoadedMapping {
    const { exists, mapping } = readUpgradeEntityMappingFile(projectDir);
    const shapes = new Map<string, EntityShape>();
    const invalid: string[] = [];
    for (const [name, value] of Object.entries(mapping)) {
        if (!isUpgradeEntityMappingValue(value)) {
            invalid.push(name);
            continue;
        }
        // An entity that the upgrade skips is left as it is, as an unmapped one
        const shape = shapeOf(value);
        if (shape) {
            shapes.set(name, shape);
        }
    }
    return { shapes, raw: mapping as EntityMapping, exists, invalid };
}

/**
 * Adds the unmapped entities to the mapping file with a `null` shape, creating the file if there
 * is none. Entries already in the file are kept as they are. Returns the names added.
 */
export function writeStarterMapping(projectDir: string, loaded: LoadedMapping, unmapped: string[]): string[] {
    const added = [...new Set(unmapped)]
        .filter(name => !(name in loaded.raw))
        .sort((a, b) => a.localeCompare(b));
    if (!added.length) {
        return [];
    }
    const next: EntityMapping = { ...loaded.raw };
    for (const name of added) {
        next[name] = null;
    }
    fs.writeFileSync(
        path.join(projectDir, UPGRADE_ENTITY_MAPPING_FILE),
        JSON.stringify(next, null, 4) + '\n',
    );
    return added;
}

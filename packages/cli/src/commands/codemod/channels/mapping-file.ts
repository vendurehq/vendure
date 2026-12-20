import { UPGRADE_ENTITY_SHAPES } from '@vendure/common/lib/upgrade-steps';
import fs from 'fs-extra';
import path from 'node:path';

/**
 * The v4 shapes a `ChannelAware` plugin entity can take. The names follow the interfaces in
 * `@vendure/core`:
 * - `StoreAware`: assigned to any number of Stores, with a `stores` relation;
 * - `StoreRecord`: belongs to exactly one Store, with `@StoreRecordColumns()`;
 * - `Owned`: owned by a Store, a Seller or globally, with `@OwnerColumns()`;
 * - `PoolScoped`: a buyer-side root in one CustomerPool, with `@PoolScopedColumn()`;
 * - `Child`: hangs off a parent and is visible wherever the parent is, so it has no scope.
 */
export const ENTITY_SHAPES = UPGRADE_ENTITY_SHAPES;

export type EntityShape = (typeof ENTITY_SHAPES)[number];

/**
 * The file in the project root that names the shape of each `ChannelAware` entity. The codemod
 * reads it to rewrite the entities. It does not move their data: each rewritten entity is flagged
 * with the data migration helper of its shape. `null` marks an entity whose shape is not chosen yet.
 */
export const MAPPING_FILE_NAME = 'vendure-v4-entities.json';

/**
 * An entry with the name of the v3 join table of the entity's `channels` relation, for a relation
 * which had `@JoinTable({ name })`. The data migration reads it; the codemod needs the shape only.
 */
export interface EntityMappingEntry {
    shape: EntityShape;
    channelJoinTable?: string;
}

export type EntityMapping = Record<string, EntityShape | EntityMappingEntry | null>;

export interface LoadedMapping {
    /** The entities with a valid shape */
    shapes: Map<string, EntityShape>;
    /** The file as read, or empty when there is none */
    raw: EntityMapping;
    exists: boolean;
    /** Entries whose value is neither a shape nor null */
    invalid: string[];
}

export function isEntityShape(value: unknown): value is EntityShape {
    return typeof value === 'string' && (ENTITY_SHAPES as readonly string[]).includes(value);
}

/** The shape of a mapping value: a shape, or an entry with a shape and a join table name. */
function shapeOf(value: unknown): EntityShape | undefined {
    if (isEntityShape(value)) {
        return value;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        const { shape, channelJoinTable } = value as Record<string, unknown>;
        if (
            isEntityShape(shape) &&
            (channelJoinTable === undefined || typeof channelJoinTable === 'string')
        ) {
            return shape;
        }
    }
}

/**
 * Reads the mapping file of the project. A file that is not a JSON object throws, so a typo never
 * leads the codemod to treat every entity as unmapped and overwrite the file.
 */
export function readMappingFile(projectDir: string): LoadedMapping {
    const filePath = path.join(projectDir, MAPPING_FILE_NAME);
    if (!fs.existsSync(filePath)) {
        return { shapes: new Map(), raw: {}, exists: false, invalid: [] };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        throw new Error(`${filePath} is not valid JSON: ${message}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(
            `${filePath} must be a JSON object of entity names and shapes (${ENTITY_SHAPES.join(', ')})`,
        );
    }
    const raw = parsed as EntityMapping;
    const shapes = new Map<string, EntityShape>();
    const invalid: string[] = [];
    for (const [name, value] of Object.entries(raw)) {
        const shape = shapeOf(value);
        if (shape) {
            shapes.set(name, shape);
        } else if (value !== null) {
            invalid.push(name);
        }
    }
    return { shapes, raw, exists: true, invalid };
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
    fs.writeFileSync(path.join(projectDir, MAPPING_FILE_NAME), JSON.stringify(next, null, 4) + '\n');
    return added;
}

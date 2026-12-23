import { BEFORE_SCHEMA_MIGRATION_PART } from '@vendure/common/lib/upgrade-steps';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The name of the upgrade migrations: their files are `<timestamp>-v4-upgrade-<part>.ts`, and the
 * generator names their classes `V4Upgrade<Part><timestamp>`.
 */
export const UPGRADE_MIGRATION_NAME = 'v4-upgrade';

/**
 * The files of the upgrade, in the order the generator writes them. The ones a database does not
 * need are not written: `0-prepare` only when plugins declare `before-schema` upgrade steps (it is
 * written alone, and the others once it has run), `timestamptz` only on Postgres,
 * `4-deferred-schema` not with `rolling`, the order pricing files only on a database with v3 orders.
 */
export const UPGRADE_PARTS = [
    '0-prepare',
    'timestamptz',
    '1-prepare',
    '2-schema',
    '3-data',
    '4-deferred-schema',
    'upgrade-plugin-layout',
    'order-pricing-backfill',
    'order-pricing-constraints',
] as const;

export type UpgradePart = (typeof UPGRADE_PARTS)[number];

/** The schema migration of the upgrade: the one MySQL and MariaDB can leave part way. */
export const SCHEMA_PART: UpgradePart = '2-schema';

/** The migration that removes the v3 tables. A rolling upgrade has none, and `finish` removes them. */
export const DEFERRED_SCHEMA_PART: UpgradePart = '4-deferred-schema';

/**
 * The migration of the `before-schema` upgrade steps of the plugins. The schema of the upgrade is
 * generated once it has run.
 */
export const BEFORE_SCHEMA_PART: UpgradePart = BEFORE_SCHEMA_MIGRATION_PART;

/**
 * The parts that change only data, or whose steps check what they have done, so a failed one rolls
 * back or continues where it stopped. The upgrade steps of the plugins must skip the work which is
 * done, also on MySQL and MariaDB, where their schema changes commit one by one.
 */
const DATA_PARTS: UpgradePart[] = [
    '0-prepare',
    '1-prepare',
    '3-data',
    'upgrade-plugin-layout',
    'order-pricing-backfill',
];

const FILE = new RegExp(`^(\\d+)-${UPGRADE_MIGRATION_NAME}-(${UPGRADE_PARTS.join('|')})\\.[cm]?[jt]s$`);

/** `V4Upgrade2Schema1700000000002`, as TypeORM's `camelCase()` names the class of each part. */
const CLASS = new RegExp(
    `^V4Upgrade(${UPGRADE_PARTS.map(part =>
        part
            .split('-')
            .map(word => word.charAt(0).toUpperCase() + word.slice(1))
            .join(''),
    ).join('|')})(\\d+)$`,
);

export interface UpgradeFile {
    /** The absolute path of the file. */
    file: string;
    part: UpgradePart;
    timestamp: number;
    /** Whether the database has applied the migration. */
    applied: boolean;
}

/** Whether the migration class is one of the upgrade, by the name the database records. */
export function isUpgradeMigrationClass(name: string): boolean {
    return CLASS.test(name);
}

/** The timestamp of an upgrade migration class, which ends its name. */
function classTimestamp(name: string): number | undefined {
    const match = CLASS.exec(name);
    return match ? Number(match[2]) : undefined;
}

/**
 * The upgrade migrations in the folder, in the order they run, each with whether the database has
 * applied it, by the migration names of `executed`. A `.orig` file, which a resumed run keeps, is
 * not a migration.
 */
export function findUpgradeFiles(dir: string, executed: string[]): UpgradeFile[] {
    let files: string[];
    try {
        files = fs.readdirSync(dir);
    } catch {
        return [];
    }
    const applied = new Set(executed.map(classTimestamp).filter(ts => ts !== undefined));
    return files
        .flatMap(file => {
            const match = FILE.exec(file);
            if (!match) {
                return [];
            }
            const timestamp = Number(match[1]);
            return [
                {
                    file: path.join(dir, file),
                    part: match[2] as UpgradePart,
                    timestamp,
                    applied: applied.has(timestamp),
                },
            ];
        })
        .sort((a, b) => a.timestamp - b.timestamp);
}

/** The upgrade migrations of the folder which the database has not applied. */
export function pendingUpgradeFiles(dir: string, executed: string[]): UpgradeFile[] {
    return findUpgradeFiles(dir, executed).filter(file => !file.applied);
}

/** Whether the migration of the class name is the upgrade migration of the file. */
export function isClassOfFile(name: string, file: UpgradeFile): boolean {
    return classTimestamp(name) === file.timestamp;
}

/** Whether a failure in the part leaves only data to redo, which running it again does. */
export function isDataPart(part: UpgradePart): boolean {
    return DATA_PARTS.includes(part);
}

/**
 * The statements of the `up()` of a generated migration: its `queryRunner.query()` calls, one per
 * line as the generator writes them.
 */
export function upStatements(content: string): string[] {
    const up = content.split(/public async down\(/)[0];
    return up
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.startsWith('await queryRunner.query('));
}

/**
 * The comment that the generator writes above a statement which drops an id column, when the
 * `1-prepare` migration does not convert that column and the next statement adds it again. Running
 * the statement deletes the data of the column. Keep it equal to `UNMATCHED_ID_COLUMN_MARKER` of
 * `@vendure/core` (`migrate.ts`).
 */
export const UNMATCHED_ID_COLUMN_MARKER = 'VENDURE_UPGRADE_CHECK';

/**
 * The start of the comment of the timestamptz migration that lists the date columns it leaves, as a
 * JSON array. Keep it equal to `DECLARED_AS_TIMESTAMP_MARKER` of `@vendure/core` (`migrate.ts`).
 */
const DECLARED_AS_TIMESTAMP_MARKER = 'VENDURE_UPGRADE_LEFT_TIMESTAMP';

/** The date columns that the timestamptz migration in `file` leaves as `timestamp`, as `table.column`. */
export function columnsLeftAsTimestamp(file: string): string[] {
    try {
        const list = new RegExp(`^// ${DECLARED_AS_TIMESTAMP_MARKER}: (.*)$`, 'm').exec(
            fs.readFileSync(file, 'utf-8'),
        );
        return list ? (JSON.parse(list[1]) as string[]) : [];
    } catch {
        // The file is the user's to edit, so the comment may no longer be there or be JSON
        return [];
    }
}

/** A statement of an upgrade migration that the generator marked for a check before it runs. */
export interface MarkedStatement {
    file: string;
    statement: string;
}

/**
 * The statements of the `up()` of the migration in `file` which follow the comment of
 * {@link UNMATCHED_ID_COLUMN_MARKER}. The comment stays until someone deletes it.
 */
export function markedStatements(file: string): MarkedStatement[] {
    let content: string;
    try {
        content = fs.readFileSync(file, 'utf-8');
    } catch {
        return [];
    }
    const lines = content
        .split(/public async down\(/)[0]
        .split('\n')
        .map(line => line.trim());
    const result: MarkedStatement[] = [];
    lines.forEach((line, i) => {
        if (!line.startsWith(`// ${UNMATCHED_ID_COLUMN_MARKER}`)) {
            return;
        }
        const statement = lines.slice(i + 1).find(next => next.startsWith('await queryRunner.query('));
        if (statement) {
            result.push({ file, statement });
        }
    });
    return result;
}

import { createHash } from 'crypto';
import path from 'path';

/**
 * Postgres keeps the first 63 bytes of an identifier and drops the rest, and MySQL rejects a
 * database name longer than 64 characters.
 */
const MAX_DATABASE_NAME_LENGTH = 63;
const HASH_LENGTH = 8;

/**
 * @description
 * Options of the {@link PostgresInitializer} and the {@link MysqlInitializer}.
 *
 * @docsCategory testing
 * @since 4.0.0
 */
export interface DatabaseNameOptions {
    /**
     * @description
     * Comes before the name of the test file in the name of the database of each test suite.
     * Give each process that runs the tests against the same database server its own prefix, so
     * that the processes do not drop each other's databases. The prefix may contain only
     * lowercase letters, digits and underscores.
     *
     * @default 'e2e_'
     */
    databaseNamePrefix?: string;
}

/**
 * @description
 * Returns the name of the database of a test suite: the prefix, then the file name of the test,
 * with each character other than a letter, a digit or an underscore replaced by an underscore.
 * A name longer than 63 characters is shortened, and ends with a hash of the full name, so that
 * two long names stay different.
 *
 * @docsCategory testing
 * @since 4.0.0
 */
export function getTestDatabaseName(testFileName: string, prefix = 'e2e_'): string {
    if (!/^[a-z0-9_]*$/.test(prefix)) {
        throw new Error(
            `The database name prefix "${prefix}" may contain only lowercase letters, digits and underscores`,
        );
    }
    const name = prefix + path.basename(testFileName).replace(/[^a-z0-9_]/gi, '_');
    if (name.length <= MAX_DATABASE_NAME_LENGTH) {
        return name;
    }
    const hash = createHash('sha256').update(name).digest('hex').slice(0, HASH_LENGTH);
    return `${name.slice(0, MAX_DATABASE_NAME_LENGTH - HASH_LENGTH - 1)}_${hash}`;
}

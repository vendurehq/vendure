import { InitialData } from '@vendure/core';

/**
 * Creates a mutable version of a type with readonly properties.
 */
export type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * @description
 * Configuration options used to initialize an instance of the {@link TestServer}.
 *
 * @docsCategory testing
 */
export interface TestServerOptions {
    /**
     * @description
     * The path to an optional CSV file containing product data to import.
     */
    productsCsvPath?: string;
    /**
     * @description
     * An object containing non-product data which is used to populate the database.
     */
    initialData: InitialData;
    /**
     * @description
     * The number of fake Customers to populate into the database.
     *
     * @default 10
     */
    customerCount?: number;
    /**
     * @description
     * Set this to `true` to log some information about the database population process.
     *
     * @default false
     */
    logging?: boolean;
    /**
     * @description
     * Overrides the name from which the test database is derived. Set this when one test file
     * initializes servers with different data or schemas, so that they do not share a database.
     * The value must be unique among the test files which run against the same database server
     * or data directory.
     *
     * The initializers treat it like a file path, and only use its base name (the part after
     * the last `/`):
     *
     * - sql.js caches the database in `<base name>.sqlite` in the data directory.
     * - Postgres, MySQL and MariaDB use the database `e2e_<base name>`, with every character
     *   other than letters, digits and `_` replaced by `_`. Keep it short, because Postgres
     *   truncates names to 63 characters and MySQL and MariaDB reject names over 64.
     *
     * When it is not set, the name of the file which calls `init()` is used.
     *
     * @since 4.0.0
     */
    databaseName?: string;
}

export type QueryParams = { [key: string]: string | number };

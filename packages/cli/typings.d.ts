// This file is for any 3rd party JS libs which don't have a corresponding @types/ package.

declare module 'opn' {
    const opn: (path: string) => Promise<any>;
    export default opn;
}

declare module 'i18next-icu' {
    // default
}

declare module 'i18next-fs-backend' {
    // default
}

// Used by the specs that write SQLite databases. A stub avoids adding @types/better-sqlite3
// as a dependency for test code.
declare module 'better-sqlite3' {
    class Database {
        constructor(filename: string);
        exec(sql: string): this;
        prepare(sql: string): { run(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] };
        close(): this;
    }
    export default Database;
}

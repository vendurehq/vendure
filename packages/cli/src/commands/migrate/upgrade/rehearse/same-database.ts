import fs from 'node:fs';
import path from 'node:path';
import type { DataSourceOptions } from 'typeorm';

import { databaseIdentity, upgradeDatabaseType } from '../upgrade-database.js';

/** The names a database server on this machine goes by. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0', '']);

const DEFAULT_PORTS = { postgres: 5432, mysql: 3306, mariadb: 3306 } as const;

/**
 * Where a database is, as a string that two connections to the same database share: the file of a
 * SQLite database, or the host, port and name of a server database, with the schema on Postgres.
 * MySQL and MariaDB servers are one family, since the same server can be reached with either
 * driver. `undefined` when it cannot be told, which a caller treats as not the same.
 */
function locationOf(options: DataSourceOptions, cwd: string): string | undefined {
    const type = upgradeDatabaseType(String(options.type));
    if (!type) {
        return undefined;
    }
    if (type === 'sqlite') {
        const raw = options as unknown as { database?: unknown; location?: unknown };
        const file = typeof raw.database === 'string' ? raw.database : raw.location;
        if (typeof file !== 'string' || file === '' || file === ':memory:') {
            return undefined;
        }
        const resolved = path.resolve(cwd, file);
        try {
            return `file:${fs.realpathSync(resolved)}`;
        } catch {
            return `file:${resolved}`;
        }
    }
    const identity = databaseIdentity(options);
    if (!identity.database) {
        return undefined;
    }
    const host = (identity.host ?? '').toLowerCase();
    const family = type === 'postgres' ? 'postgres' : 'mysql';
    return [
        family,
        LOCAL_HOSTS.has(host) ? 'localhost' : host,
        identity.port ?? DEFAULT_PORTS[type],
        identity.database,
        type === 'postgres' ? (identity.schema ?? 'public') : '',
    ].join('/');
}

/** The device and inode of a SQLite file, which a link or another path to the same file shares. */
function fileId(options: DataSourceOptions, cwd: string): string | undefined {
    const raw = options as unknown as { database?: unknown; location?: unknown };
    const file = typeof raw.database === 'string' ? raw.database : raw.location;
    if (upgradeDatabaseType(String(options.type)) !== 'sqlite' || typeof file !== 'string') {
        return undefined;
    }
    try {
        const stat = fs.statSync(path.resolve(cwd, file));
        return `${stat.dev}:${stat.ino}`;
    } catch {
        return undefined;
    }
}

/**
 * Whether two connections point at the same database: the same SQLite file, also through a link
 * or a hard link, or the same host, port and database on a server, and the same schema on
 * Postgres. Two names for one server that differ, such as a hostname and its address, are not
 * told apart.
 */
export function isSameDatabase(a: DataSourceOptions, b: DataSourceOptions, cwd: string): boolean {
    const locationA = locationOf(a, cwd);
    if (locationA !== undefined && locationA === locationOf(b, cwd)) {
        return true;
    }
    const idA = fileId(a, cwd);
    return idA !== undefined && idA === fileId(b, cwd);
}

import { EntityInterceptor, mergeConfig, VendureEntity } from '@vendure/core';
import {
    testConfig as defaultTestConfig,
    getTestDatabaseName,
    MysqlInitializer,
    PostgresInitializer,
    registerInitializer,
    SqljsInitializer,
} from '@vendure/testing';
import path from 'path';
import { DataSourceOptions } from 'typeorm';

import { getPortRange, PACKAGES_DIR } from './e2e-ports';
import { getE2eSlot } from './e2e-slot';
import { getPackageDir } from './get-package-dir';
import { getTestFileIndex } from './get-test-file-index';

declare global {
    namespace NodeJS {
        interface Global {
            e2eServerPortsUsed: number[];
        }
    }
}

/**
 * We use a relatively long timeout on the initial beforeAll() function of the
 * e2e tests because on the first run (and always in CI) the sqlite databases
 * need to be generated, which can take a while.
 */
export const TEST_SETUP_TIMEOUT_MS = process.env.E2E_DEBUG ? 1800 * 1000 : 120000;

const packageDir = getPackageDir();

if (typeof getTestDatabaseName !== 'function') {
    // An older build of @vendure/testing ignores the database name prefix, so the e2e tests of
    // several checkouts would drop each other's databases.
    throw new Error('@vendure/testing is out of date. Build it with `bunx nx build testing`.');
}
/**
 * The database server is shared by the e2e tests of all checkouts on the machine, so the name of
 * each database contains the e2e slot of the checkout (see e2e-common/e2e-slot.js).
 */
const slot = getE2eSlot();
const databaseNamePrefix = slot === 0 ? 'e2e_' : `e2e_s${slot}_`;

registerInitializer('sqljs', new SqljsInitializer(path.join(packageDir, '__data__')));
registerInitializer('postgres', new PostgresInitializer({ databaseNamePrefix }));
registerInitializer('mysql', new MysqlInitializer({ databaseNamePrefix }));
registerInitializer('mariadb', new MysqlInitializer({ databaseNamePrefix }));

export const testConfig = () => {
    const testFilePath = getCallerFilename(1);
    const index = getTestFileIndex(path.dirname(packageDir), testFilePath);
    const { basePort, size } = getPortRange(PACKAGES_DIR, path.basename(path.dirname(packageDir)), slot);
    if (index === -1) {
        throw new Error(`${testFilePath} is not a test file of ${path.dirname(packageDir)}.`);
    }
    if (index >= size) {
        throw new Error(
            `${path.dirname(packageDir)} has more than ${size} test files. Make its port range in e2e-common/e2e-ports.js larger.`,
        );
    }
    return mergeConfig(defaultTestConfig, {
        apiOptions: {
            port: basePort + index,
        },
        importExportOptions: {
            importAssetsDir: path.join(packageDir, 'fixtures/assets'),
        },
        dbConnectionOptions: getDbConfig(),
        entityOptions:
            process.env.PACKAGE === 'core'
                ? { entityInterceptors: [new SkippedWriteCheckInterceptor()] }
                : {},
    });
};

class SkippedWriteCheckInterceptor implements EntityInterceptor {
    entities = [VendureEntity];
    willCreate() {}
    willUpdate() {}
    willDelete() {}
}

/**
 * Returns the full path to the file which called the function.
 * @param depth
 */
function getCallerFilename(depth: number): string {
    let stack: any;
    let file: any;
    let frame: any;

    const pst = Error.prepareStackTrace;
    Error.prepareStackTrace = (_, _stack) => {
        Error.prepareStackTrace = pst;
        return _stack;
    };

    stack = new Error().stack;
    stack = stack.slice(depth + 1);

    do {
        frame = stack.shift();
        file = frame && frame.getFileName();
    } while (stack.length && file === 'module.js');

    return file;
}

export function getDbConfig(): DataSourceOptions {
    const dbType = process.env.DB || 'sqljs';
    switch (dbType) {
        case 'postgres':
            return {
                synchronize: true,
                type: 'postgres',
                host: '127.0.0.1',
                port: process.env.CI ? +(process.env.E2E_POSTGRES_PORT || 5432) : 5432,
                username: 'vendure',
                password: 'password',
            };
        case 'mariadb':
            return {
                synchronize: true,
                type: 'mariadb',
                host: '127.0.0.1',
                port: process.env.CI ? +(process.env.E2E_MARIADB_PORT || 3306) : 3306,
                username: 'root',
                password: 'password',
            };
        case 'mysql':
            return {
                synchronize: true,
                type: 'mysql',
                host: '127.0.0.1',
                port: process.env.CI ? +(process.env.E2E_MYSQL_PORT || 3306) : 3306,
                username: 'root',
                password: 'password',
            };
        case 'sqljs':
        default:
            return defaultTestConfig.dbConnectionOptions;
    }
}

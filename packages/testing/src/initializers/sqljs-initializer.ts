import fs from 'fs';
import path from 'path';

import { Mutable } from '../types';

import { DriverOptions, TestDbInitializer } from './test-db-initializer';

export class SqljsInitializer implements TestDbInitializer<DriverOptions<'sqljs'>> {
    private dbFilePath: string;
    private connectionOptions: DriverOptions<'sqljs'>;

    /**
     * @param dataDir
     * @param postPopulateTimeoutMs Allows you to specify a timeout to wait after the population
     * step and before the server is shut down. Can resolve occasional race condition issues with
     * the job queue.
     */
    constructor(
        private dataDir: string,
        private postPopulateTimeoutMs: number = 0,
    ) {}

    async init(
        testFileName: string,
        connectionOptions: DriverOptions<'sqljs'>,
    ): Promise<DriverOptions<'sqljs'>> {
        this.dbFilePath = this.getDbFilePath(testFileName);
        this.connectionOptions = connectionOptions;
        (connectionOptions as Mutable<DriverOptions<'sqljs'>>).location = this.dbFilePath;
        return connectionOptions;
    }

    async populate(populateFn: () => Promise<void>): Promise<void> {
        if (!fs.existsSync(this.dbFilePath)) {
            const dirName = path.dirname(this.dbFilePath);
            fs.mkdirSync(dirName, { recursive: true });
            // An interrupted run must not leave a partly populated file at the cached path, because
            // each later run would use it as the complete database.
            const partialFilePath = `${this.dbFilePath}.${process.pid}.partial.sqlite`;
            (this.connectionOptions as Mutable<DriverOptions<'sqljs'>>).location = partialFilePath;
            (this.connectionOptions as Mutable<DriverOptions<'sqljs'>>).autoSave = true;
            (this.connectionOptions as Mutable<DriverOptions<'sqljs'>>).synchronize = true;
            // A killed run with the same process id can have left the file.
            fs.rmSync(partialFilePath, { force: true });
            try {
                await populateFn();
                await new Promise(resolve => setTimeout(resolve, this.postPopulateTimeoutMs));
                fs.renameSync(partialFilePath, this.dbFilePath);
            } finally {
                fs.rmSync(partialFilePath, { force: true });
                (this.connectionOptions as Mutable<DriverOptions<'sqljs'>>).location = this.dbFilePath;
                (this.connectionOptions as Mutable<DriverOptions<'sqljs'>>).autoSave = false;
                (this.connectionOptions as Mutable<DriverOptions<'sqljs'>>).synchronize = false;
            }
        }
    }

    destroy(): void | Promise<void> {
        return undefined;
    }

    private getDbFilePath(testFileName: string) {
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        const dbFileName = path.basename(testFileName) + '.sqlite';
        const dbFilePath = path.join(this.dataDir, dbFileName);
        return dbFilePath;
    }
}

import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { QueryRunner } from 'typeorm';

import { RequestContext } from '../api/common/request-context';
import { EntityInterceptorRejection } from '../common/error/errors';
import { EntityInterceptorApiInput } from '../config/entity/entity-interceptor';

export interface RunningTransaction {
    ctx: RequestContext;
    queryRunner: QueryRunner;
    apiInput: EntityInterceptorApiInput | undefined;
    workIsRunning: boolean;
    rejection?: EntityInterceptorRejection;
}

/**
 * Holds the transaction whose work runs in the current async context.
 */
@Injectable()
export class TransactionStorage {
    // The SQLite drivers of TypeORM share one QueryRunner between all requests, so the transaction
    // of a request cannot be stored on its QueryRunner.
    private readonly storage = new AsyncLocalStorage<RunningTransaction>();

    run<T>(transaction: RunningTransaction, work: () => T): T {
        return this.storage.run(transaction, work);
    }

    getRunningTransaction(queryRunner: QueryRunner | undefined): RunningTransaction | undefined {
        const transaction = this.getTransactionOfRunningWork();
        return transaction?.queryRunner === queryRunner ? transaction : undefined;
    }

    getTransactionOfRunningWork(): RunningTransaction | undefined {
        const transaction = this.storage.getStore();
        return transaction?.workIsRunning ? transaction : undefined;
    }
}

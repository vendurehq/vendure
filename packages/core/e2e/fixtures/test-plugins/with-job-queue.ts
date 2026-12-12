import { Controller, Get, OnModuleInit } from '@nestjs/common';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    JobQueue,
    JobQueueService,
    Logger,
    PluginCommonModule,
    RequestContext,
    RequestContextService,
    SerializedRequestContext,
    VendurePlugin,
} from '@vendure/core';
import { Subject } from 'rxjs';
import { take } from 'rxjs/operators';

@Controller('run-job')
class TestController implements OnModuleInit {
    private queue: JobQueue<{ returnValue?: string }>;
    private progressQueue: JobQueue<{ duration: number }>;
    private ctxQueue: JobQueue<{ ctx: SerializedRequestContext }>;

    constructor(
        private jobQueueService: JobQueueService,
        private requestContextService: RequestContextService,
    ) {}

    async onModuleInit(): Promise<void> {
        this.queue = await this.jobQueueService.createQueue({
            name: 'test',
            process: async job => {
                if (job.data.returnValue) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                    return job.data.returnValue;
                } else {
                    const interval = setInterval(() => {
                        Logger.info(`Job is running...`);
                        if (job.state === 'CANCELLED') {
                            clearInterval(interval);
                            PluginWithJobQueue.jobSubject.next();
                        }
                    }, 500);
                    return PluginWithJobQueue.jobSubject
                        .pipe(take(1))
                        .toPromise()
                        .then(() => {
                            PluginWithJobQueue.jobHasDoneWork = true;
                            clearInterval(interval);
                            return 'job result';
                        });
                }
            },
        });

        this.ctxQueue = await this.jobQueueService.createQueue({
            name: 'test-ctx',
            process: async job => {
                const ctx = RequestContext.deserialize(job.data.ctx);
                const fullCtx = await this.requestContextService.deserialize(job.data.ctx);
                return {
                    serializedPoolId: ctx.pool?.id,
                    poolId: fullCtx.pool?.id,
                    poolCode: fullCtx.pool?.code,
                    salesChannelToken: fullCtx.salesChannel?.token,
                    fullLanguageCode: fullCtx.languageCode,
                    currencyCode: ctx.currencyCode,
                    fullCurrencyCode: fullCtx.currencyCode,
                    storeId: ctx.storeId,
                    marketId: ctx.market?.id,
                    marketCode: ctx.market?.code,
                    fullMarketId: fullCtx.market?.id,
                    salesChannelId: ctx.salesChannel?.id,
                    fullSalesChannelId: fullCtx.salesChannel?.id,
                    storeCode: ctx.store?.code,
                    isGlobal: ctx.isGlobal,
                    languageCode: ctx.languageCode,
                };
            },
        });

        // Queue for testing that updates() emits multiple times until job completion
        this.progressQueue = await this.jobQueueService.createQueue({
            name: 'test-progress',
            process: async job => {
                const duration = job.data.duration;
                const steps = 4;
                const stepDuration = duration / steps;
                for (let i = 1; i <= steps; i++) {
                    await new Promise(resolve => setTimeout(resolve, stepDuration));
                    job.setProgress(i * 25);
                }
                return 'completed';
            },
        });
    }

    /**
     * Runs a job which rebuilds its RequestContext and returns the scope it sees. With `oldShape`,
     * the job data has the shape written before the Store, Market and SalesChannel were added.
     */
    private async runCtxJob(oldShape: boolean) {
        // Not the defaults of the Store, so that the job shows it keeps what it was enqueued with
        const ctx = await this.requestContextService.create({
            apiType: 'admin',
            languageCode: LanguageCode.fr,
            currencyCode: CurrencyCode.JPY,
        });
        const serialized: Record<string, unknown> = ctx.serialize();
        if (oldShape) {
            // The shape written by v3.8: no scope fields and no currency, but the default Channel,
            // whose id is the id of the default Store
            for (const key of ['_store', '_market', '_salesChannel', '_isGlobal', '_currencyCode']) {
                delete serialized[key];
            }
            serialized._channel = {
                id: 1,
                code: '__default_channel__',
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.USD,
            };
        }
        const job = await this.ctxQueue.add({ ctx: serialized as SerializedRequestContext });
        return job
            .updates({ pollInterval: 50 })
            .toPromise()
            .then(update => update?.result);
    }

    @Get('ctx')
    runCtxJobNewShape() {
        return this.runCtxJob(false);
    }

    @Get('ctx-old-shape')
    runCtxJobOldShape() {
        return this.runCtxJob(true);
    }

    @Get()
    async runJob() {
        await this.queue.add({});
        return true;
    }

    @Get('subscribe')
    async runJobAndSubscribe() {
        const job = await this.queue.add({ returnValue: '42!' });
        return job
            .updates()
            .toPromise()
            .then(update => update?.result);
    }

    @Get('subscribe-timeout')
    async runJobAndSubscribeTimeout() {
        const job = await this.queue.add({});
        const result = await job
            .updates({ timeoutMs: 100 })
            .toPromise()
            .then(update => update?.result);
        return result;
    }

    /**
     * This endpoint tests that job.updates() emits multiple times as the job progresses,
     * and continues until the job reaches a terminal state (COMPLETED).
     * See https://github.com/vendure-ecommerce/vendure/issues/4112
     */
    @Get('subscribe-all-updates')
    async runJobAndSubscribeAllUpdates() {
        const job = await this.progressQueue.add({ duration: 500 });
        const allUpdates: Array<{ state: string; progress: number; result: any }> = [];
        return new Promise(resolve => {
            job.updates({ pollInterval: 50, timeoutMs: 10000 }).subscribe({
                next: update => {
                    allUpdates.push({
                        state: update.state as string,
                        progress: update.progress,
                        result: update.result,
                    });
                },
                error: err => {
                    resolve(
                        JSON.stringify({
                            updateCount: allUpdates.length,
                            states: allUpdates.map(u => u.state),
                            finalState: allUpdates[allUpdates.length - 1]?.state,
                            finalResult: allUpdates[allUpdates.length - 1]?.result,
                            error: err.message,
                        }),
                    );
                },
                complete: () => {
                    resolve(
                        JSON.stringify({
                            updateCount: allUpdates.length,
                            states: allUpdates.map(u => u.state),
                            finalState: allUpdates[allUpdates.length - 1]?.state,
                            finalResult: allUpdates[allUpdates.length - 1]?.result,
                        }),
                    );
                },
            });
        });
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    controllers: [TestController],
})
export class PluginWithJobQueue {
    static jobHasDoneWork = false;
    static jobSubject = new Subject<void>();
}

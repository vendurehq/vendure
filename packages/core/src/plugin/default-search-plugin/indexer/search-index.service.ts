import { Injectable, OnModuleInit } from '@nestjs/common';
import { Observable } from 'rxjs';

import { RequestContext } from '../../../api/common/request-context';
import { Logger } from '../../../config/logger/vendure-logger';
import { Asset } from '../../../entity/asset/asset.entity';
import { Job } from '../../../job-queue/job';
import { JobQueue } from '../../../job-queue/job-queue';
import { JobQueueService } from '../../../job-queue/job-queue.service';
import { ReindexMessageResponse, UpdateIndexQueueJobData } from '../types';

import { IndexerController } from './indexer.controller';
import { isEmptySearchIndexScope, SearchIndexScope } from './search-index-scope';

/**
 * This service is responsible for messaging the {@link IndexerController} with search index updates.
 */
@Injectable()
export class SearchIndexService implements OnModuleInit {
    private updateIndexQueue: JobQueue<UpdateIndexQueueJobData>;

    constructor(
        private jobService: JobQueueService,
        private indexerController: IndexerController,
    ) {}

    async onModuleInit() {
        this.updateIndexQueue = await this.jobService.createQueue({
            name: 'update-search-index',
            process: job => {
                const data = job.data;
                switch (data.type) {
                    case 'reindex':
                        Logger.verbose('sending ReindexMessage');
                        return this.jobWithProgress(job, this.indexerController.reindex(job));
                    case 'update-scope':
                        return this.indexerController.updateScope(data);
                    case 'update-asset':
                        return this.indexerController.updateAsset(data);
                    case 'delete-asset':
                        return this.indexerController.deleteAsset(data);
                    default: {
                        // A job of a type which this version no longer has, such as one added
                        // before an upgrade, is skipped: a reindex writes what it would have
                        const type = (data as { type?: unknown }).type;
                        Logger.warn(
                            `Skipped a search index job of the unknown type "${String(type)}". Run a reindex if it was added before an upgrade`,
                            'DefaultSearchPlugin',
                        );
                        return Promise.resolve(false);
                    }
                }
            },
        });
    }

    reindex(ctx: RequestContext) {
        return this.updateIndexQueue.add({ type: 'reindex', ctx: ctx.serialize() }, { ctx });
    }

    /**
     * Writes the rows of the index which the scope names. An empty scope adds no job.
     */
    updateScope(ctx: RequestContext, scope: SearchIndexScope) {
        if (isEmptySearchIndexScope(scope)) {
            return;
        }
        return this.updateIndexQueue.add({ type: 'update-scope', ctx: ctx.serialize(), scope }, { ctx });
    }

    updateAsset(ctx: RequestContext, asset: Asset) {
        return this.updateIndexQueue.add(
            { type: 'update-asset', ctx: ctx.serialize(), asset: asset as any },
            { ctx },
        );
    }

    deleteAsset(ctx: RequestContext, asset: Asset) {
        return this.updateIndexQueue.add(
            { type: 'delete-asset', ctx: ctx.serialize(), asset: asset as any },
            { ctx },
        );
    }

    private jobWithProgress(
        job: Job<UpdateIndexQueueJobData>,
        ob: Observable<ReindexMessageResponse>,
    ): Promise<any> {
        return new Promise((resolve, reject) => {
            let total: number | undefined;
            let duration = 0;
            let completed = 0;
            ob.subscribe({
                next: (response: ReindexMessageResponse) => {
                    if (!total) {
                        total = response.total;
                    }
                    duration = response.duration;
                    completed = response.completed;
                    const progress = total === 0 ? 100 : Math.ceil((completed / total) * 100);
                    job.setProgress(progress);
                },
                complete: () => {
                    resolve({
                        success: true,
                        indexedItemCount: total,
                        timeTaken: duration,
                    });
                },
                error: (err: any) => {
                    Logger.error(err.message || JSON.stringify(err), undefined, err.stack);
                    reject(err);
                },
            });
        });
    }
}

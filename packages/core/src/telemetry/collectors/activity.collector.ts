import { Injectable, OnApplicationShutdown } from '@nestjs/common';

import { toRangeBucket } from '../helpers/range-bucket.helper';
import { TelemetryActivity24h } from '../telemetry.types';

let activeJobEnqueuedListener: (() => void) | undefined;

/**
 * Lightweight hook called when a JobQueue enqueues a job.
 * Zero-cost no-op when telemetry is disabled or not initialized.
 * @internal
 */
export function recordTelemetryJobEnqueued(): void {
    activeJobEnqueuedListener?.();
}

/**
 * Tracks lightweight, in-memory 24-hour activity counters (Shop API requests,
 * Admin API requests, and enqueued jobs). Counters are bucketed and reset on
 * each heartbeat, never touching the database or recording request content.
 */
@Injectable()
export class ActivityCollector implements OnApplicationShutdown {
    private shopApiRequests = 0;
    private adminApiRequests = 0;
    private jobsEnqueued = 0;

    constructor() {
        activeJobEnqueuedListener = () => {
            this.jobsEnqueued++;
        };
    }

    onApplicationShutdown() {
        activeJobEnqueuedListener = undefined;
    }

    recordShopApiRequest(): void {
        this.shopApiRequests++;
    }

    recordAdminApiRequest(): void {
        this.adminApiRequests++;
    }

    recordJobEnqueued(): void {
        this.jobsEnqueued++;
    }

    /**
     * Returns bucketed counts for the current window and resets all counters to 0.
     */
    collectAndReset(): TelemetryActivity24h {
        const snapshot: TelemetryActivity24h = {
            shopApiRequests: toRangeBucket(this.shopApiRequests),
            adminApiRequests: toRangeBucket(this.adminApiRequests),
            jobsEnqueued: toRangeBucket(this.jobsEnqueued),
        };
        this.shopApiRequests = 0;
        this.adminApiRequests = 0;
        this.jobsEnqueued = 0;
        return snapshot;
    }
}

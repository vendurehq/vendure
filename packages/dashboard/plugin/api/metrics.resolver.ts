import { Args, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, Permission, RequestContext } from '@vendure/core';

import { MetricsService } from '../service/metrics.service.js';
import { StoreSummariesService } from '../service/store-summaries.service.js';
import {
    DashboardMetricSummary,
    DashboardMetricSummaryInput,
    DashboardStoreSummariesInput,
    DashboardStoreSummary,
} from '../types.js';

@Resolver()
export class MetricsResolver {
    constructor(
        private service: MetricsService,
        private storeSummariesService: StoreSummariesService,
    ) {}

    @Query()
    @Allow(Permission.ReadOrder)
    async dashboardMetricSummary(
        @Ctx() ctx: RequestContext,
        @Args('input') input: DashboardMetricSummaryInput,
    ): Promise<DashboardMetricSummary[]> {
        return this.service.getMetrics(ctx, input);
    }

    // The service checks the permission to read orders in each Store, whatever the request's scope is
    @Query()
    @Allow(Permission.Authenticated)
    async dashboardStoreSummaries(
        @Ctx() ctx: RequestContext,
        @Args('input') input: DashboardStoreSummariesInput,
    ): Promise<DashboardStoreSummary[]> {
        return this.storeSummariesService.getSummaries(ctx, input);
    }
}

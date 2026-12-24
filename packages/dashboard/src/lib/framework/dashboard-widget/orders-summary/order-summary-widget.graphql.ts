import { graphql } from '@/vdb/graphql/graphql.js';

export const orderSummaryQuery = graphql(`
    query GetOrderSummaryMetrics($start: DateTime!, $end: DateTime!, $timeZone: String) {
        dashboardMetricSummary(
            input: { types: [OrderCount, OrderTotal], startDate: $start, endDate: $end, timeZone: $timeZone }
        ) {
            type
            entries {
                value
            }
        }
    }
`);

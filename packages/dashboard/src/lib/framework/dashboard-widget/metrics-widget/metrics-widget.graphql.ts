import { graphql } from '@/vdb/graphql/graphql.js';

export const orderChartDataQuery = graphql(`
    query GetOrderChartData(
        $types: [DashboardMetricType!]!
        $startDate: DateTime!
        $endDate: DateTime!
        $timeZone: String
    ) {
        dashboardMetricSummary(
            input: { types: $types, startDate: $startDate, endDate: $endDate, timeZone: $timeZone }
        ) {
            type
            entries {
                label
                value
            }
        }
    }
`);

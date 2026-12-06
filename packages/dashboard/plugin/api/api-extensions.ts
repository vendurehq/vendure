import gql from 'graphql-tag';

export const adminApiExtensions = gql`
    type DashboardMetricSummary {
        type: DashboardMetricType!
        title: String!
        entries: [DashboardMetricSummaryEntry!]!
    }
    enum DashboardMetricType {
        OrderCount
        OrderTotal
        AverageOrderValue
    }
    type DashboardMetricSummaryEntry {
        label: String!
        value: Float!
    }
    input DashboardMetricSummaryInput {
        types: [DashboardMetricType!]!
        refresh: Boolean @deprecated(reason: "Metrics are calculated on every request")
        startDate: DateTime!
        endDate: DateTime!
        """
        IANA timezone for calendar day boundaries and labels. When omitted, retains
        server-local boundaries and database calendar-day grouping.
        """
        timeZone: String
    }
    extend type Query {
        """
        Get metrics for the given date range and metric types.
        """
        dashboardMetricSummary(input: DashboardMetricSummaryInput): [DashboardMetricSummary!]!
    }
`;

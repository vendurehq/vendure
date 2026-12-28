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
        startDate: DateTime!
        endDate: DateTime!
    }
    "The orders which a Store took in a period. Since 4.0.0"
    type DashboardStoreSummary {
        store: Store!
        orderCount: Int!
        "The order totals with tax, one row for each currency. Empty without orders"
        revenue: [DashboardStoreRevenue!]!
    }
    "Since 4.0.0"
    type DashboardStoreRevenue {
        currencyCode: CurrencyCode!
        totalWithTax: Money!
    }
    "Since 4.0.0"
    input DashboardStoreSummariesInput {
        startDate: DateTime!
        endDate: DateTime!
        "Only these Stores, at most 100, also those without orders in the period"
        storeIds: [ID!]
        "Without storeIds: at most this number of Stores with orders in the period. Defaults to 100, which is the limit"
        take: Int
    }
    extend type Query {
        """
        Get metrics for the given date range and metric types.
        """
        dashboardMetricSummary(input: DashboardMetricSummaryInput): [DashboardMetricSummary!]!
        """
        The orders of several Stores in a period, those with the most orders first. It leaves out the
        Stores in which the active administrator can't read orders. Since 4.0.0
        """
        dashboardStoreSummaries(input: DashboardStoreSummariesInput!): [DashboardStoreSummary!]!
    }
`;

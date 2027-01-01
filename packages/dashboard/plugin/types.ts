export type DashboardMetricSummary = {
    type: DashboardMetricType;
    title: string;
    entries: DashboardMetricSummaryEntry[];
};

export enum DashboardMetricType {
    OrderCount = 'OrderCount',
    OrderTotal = 'OrderTotal',
    AverageOrderValue = 'AverageOrderValue',
}

export type DashboardMetricSummaryEntry = {
    label: string;
    value: number;
};

export interface DashboardMetricSummaryInput {
    types: DashboardMetricType[];
    /**
     * @deprecated Metrics are calculated on every request.
     */
    refresh?: boolean;
    startDate: string;
    endDate: string;
    /**
     * IANA timezone used for calendar day boundaries and entry labels.
     * Omit (or pass null) to retain server-local day boundaries and database-day grouping.
     * Empty and unsupported timezone names are rejected with USER_INPUT_ERROR.
     */
    timeZone?: string | null;
}

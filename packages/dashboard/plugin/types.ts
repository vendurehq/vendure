import type { CurrencyCode, ID, Store } from '@vendure/core';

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
    startDate: string;
    endDate: string;
}

export type DashboardStoreRevenue = {
    currencyCode: CurrencyCode;
    totalWithTax: number;
};

export type DashboardStoreSummary = {
    store: Store;
    orderCount: number;
    revenue: DashboardStoreRevenue[];
};

export interface DashboardStoreSummariesInput {
    startDate: string;
    endDate: string;
    storeIds?: ID[] | null;
    take?: number | null;
}

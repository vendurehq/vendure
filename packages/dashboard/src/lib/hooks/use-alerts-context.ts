import { DashboardAlertDefinition } from '@/vdb/framework/extension-api/types/alerts.js';

/**
 * @deprecated Alerts are removed in Vendure 4. Always returns an empty context.
 */
export function useAlertsContext(): {
    alertDefs: DashboardAlertDefinition[];
    rawResults: any[];
    dismissedAlerts: Map<string, number>;
    setDismissedAlerts: (value: Map<string, number>) => void;
    enabledQueries: boolean;
} {
    return {
        alertDefs: [],
        rawResults: [],
        dismissedAlerts: new Map(),
        setDismissedAlerts: () => undefined,
        enabledQueries: false,
    };
}

import { AlertSeverity, DashboardAlertDefinition } from '@/vdb/framework/extension-api/types/alerts.js';

/**
 * @description
 * An individual Alert item.
 *
 * @deprecated Alerts are removed in Vendure 4.
 *
 * @docsCategory hooks
 * @docsPage useAlerts
 * @since 3.5.0
 */
export interface AlertEntry {
    definition: DashboardAlertDefinition;
    active: boolean;
    currentSeverity?: AlertSeverity;
    lastData: any;
    dismiss: () => void;
}

/**
 * @description
 * Returns information about all registered Alerts, including how many are
 * active and at what severity.
 *
 * @deprecated Alerts are removed in Vendure 4. It always returns no alerts.
 *
 * @docsCategory hooks
 * @docsPage useAlerts
 * @docsWeight 0
 * @since 3.5.0
 */
export function useAlerts(): { alerts: AlertEntry[]; activeCount: number; highestSeverity: AlertSeverity } {
    return { alerts: [], activeCount: 0, highestSeverity: 'info' };
}

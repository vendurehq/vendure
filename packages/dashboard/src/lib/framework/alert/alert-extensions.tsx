import { DashboardAlertDefinition } from '../extension-api/types/alerts.js';

/**
 * @deprecated Alerts are removed in Vendure 4. This function does nothing.
 */
export function registerAlert<TResponse>(_alert: DashboardAlertDefinition<TResponse>) {
    // Alerts are removed: nothing is registered.
}

/**
 * @deprecated Alerts are removed in Vendure 4. Always returns an empty map.
 */
export function getAlertRegistry() {
    return new Map<string, DashboardAlertDefinition>();
}

/**
 * @deprecated Alerts are removed in Vendure 4. Always returns `undefined`.
 */
export function getAlert(_id: string): DashboardAlertDefinition | undefined {
    return undefined;
}

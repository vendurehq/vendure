import { describe, expect, it } from 'vitest';

import { useAlerts } from '../../hooks/use-alerts.js';
import type { DashboardExtension } from '../extension-api/extension-api-types.js';
import { registerAlertExtensions } from '../extension-api/logic/alerts.js';

import { getAlert, getAlertRegistry, registerAlert } from './alert-extensions.js';

const alert = {
    id: 'always-on',
    check: () => ({ active: true }),
    shouldShow: () => true,
    title: 'Always on',
    severity: 'warning' as const,
};

// OSS-1685: alerts are removed in Vendure 4. The exported API still compiles and does nothing.
describe('removed alerts', () => {
    it('still accepts `alerts` on a dashboard extension', () => {
        const extension: DashboardExtension = { alerts: [alert] };
        expect(extension.alerts).toHaveLength(1);
    });

    it('registers nothing', () => {
        registerAlert(alert);
        registerAlertExtensions([alert]);
        expect(getAlertRegistry().size).toBe(0);
        expect(getAlert('always-on')).toBeUndefined();
    });

    it('reports no alerts', () => {
        expect(useAlerts()).toEqual({ alerts: [], activeCount: 0, highestSeverity: 'info' });
    });
});

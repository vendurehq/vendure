import { VendurePlugin } from '@vendure/core';

/**
 * E2E-only plugin that registers a dashboard alert through a SEPARATE
 * `defineDashboardExtension` call from {@link FormInputsTestPlugin}. The
 * combination of two plugins each contributing extensions is the trigger for
 * #4729 — see `alert-test-dashboard/index.tsx` for the alert definition.
 *
 * Alerts are removed and draw nothing. The plugin stays in the e2e config so that every
 * Dashboard test runs with more than one extension plugin, one of which still defines alerts.
 */
@VendurePlugin({
    dashboard: './alert-test-dashboard/index.tsx',
})
export class AlertTestPlugin {}

import { VendurePlugin } from '@vendure/core';

/**
 * E2E-only plugin that registers a default sort for the built-in customer list
 * through the data table extension API.
 *
 * The dashboard extension is discovered by the Vite plugin's config
 * introspection and dynamically imported at dev-server startup.
 */
@VendurePlugin({
    dashboard: './default-sort-test-dashboard/index.tsx',
})
export class DefaultSortTestPlugin {}

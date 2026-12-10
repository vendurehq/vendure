// Import types for the main interface
import { NavMenuConfig } from '../nav-menu/nav-menu-extensions.js';

import { DashboardCustomProviderDefinition } from './custom-providers.js';
import {
    DashboardActionBarItem,
    DashboardAlertDefinition,
    DashboardCommandPaletteItemDefinition,
    DashboardCustomFormComponents,
    DashboardDataTableExtensionDefinition,
    DashboardDetailFormExtensionDefinition,
    DashboardHistoryEntryComponent,
    DashboardInsightsExtensionDefinition,
    DashboardLoginExtensions,
    DashboardNavSectionDefinition,
    DashboardPageBlockDefinition,
    DashboardPriceListTargetInputDefinition,
    DashboardRefundDestinationDefinition,
    DashboardRouteDefinition,
    DashboardToolbarItemDefinition,
} from './types/index.js';

/**
 * @description
 * This is the main interface for defining _all_ extensions to the dashboard.
 *
 * Every type of customisation of the dashboard can be defined here, including:
 *
 * - Navigation (nav sections and routes)
 * - Layout (action bar items and page blocks)
 * - Widgets for the Insights page
 * - Form input components for custom fields, configurable operation arguments, and native detail-page fields
 * - Data tables
 * - Detail forms
 * - Login page customisation
 * - Alerts
 * - History entries
 * - Toolbar items
 * - Command palette entries
 *
 * @docsCategory extensions-api
 * @docsPage defineDashboardExtension
 * @since 3.3.0
 */
export interface DashboardExtension {
    /**
     * @description
     * Allows you to define custom routes such as list or detail views.
     */
    routes?: DashboardRouteDefinition[];
    /**
     * @description
     * Allows you to define custom nav sections for the dashboard.
     *
     * Can be provided as either:
     * - An **array** of `DashboardNavSectionDefinition` objects to declaratively add new sections
     * - A **function** that receives the current `NavMenuConfig` and returns a new one, allowing
     *   full control over the nav menu (move, remove, reorder items between sections)
     *
     * When using the function form, the function is guaranteed to run _after_ all array-form
     * registrations have completed, so it always sees the fully-populated nav config.
     *
     * @example
     * ```ts
     * // Array form (existing)
     * navSections: [{ id: 'my-section', title: 'My Section' }]
     *
     * // Function form (new)
     * navSections: (config) => ({
     *     sections: config.sections.map(s =>
     *         s.id === 'settings' && 'items' in s
     *             ? { ...s, items: s.items?.filter(i => i.id !== 'administrators') }
     *             : s
     *     ),
     * })
     *
     * // Function form, deciding per user. The function itself still runs once, at
     * // registration; the predicate it attaches is evaluated on every nav render.
     * navSections: config =>
     *     setNavVisibility(config, { sections: [BUILT_IN_NAV_SECTION_IDS.Catalog] }, ctx => !isFloorStaff(ctx)),
     * ```
     *
     * Note: modifier functions should return a **new** config object rather than
     * mutating the input, to ensure predictable behavior when multiple modifiers
     * are composed. The function form was introduced in version 3.6.0.
     */
    navSections?: DashboardNavSectionDefinition[] | ((config: NavMenuConfig) => NavMenuConfig);
    /**
     * @description
     * Allows you to define custom page blocks for any page in the dashboard.
     */
    pageBlocks?: DashboardPageBlockDefinition[];
    /**
     * @description
     * Allows you to define custom action bar items for any page in the dashboard.
     */
    actionBarItems?: DashboardActionBarItem[];
    /**
     * @description
     * Allows you to define custom alerts that can be displayed in the dashboard.
     *
     * @deprecated Alerts are removed in Vendure 4. The field still compiles, and the alerts it lists are ignored.
     */
    alerts?: DashboardAlertDefinition[];
    /**
     * @description
     * Groups all Insights page extension options, such as custom widgets and
     * code-level widget exclusions.
     *
     * @example
     * ```ts
     * defineDashboardExtension({
     *     insights: {
     *         widgets: [myWidget],
     *         excludeWidgets: ['latest-orders-widget'],
     *     },
     * });
     * ```
     *
     * @since 3.8.0
     */
    insights?: DashboardInsightsExtensionDefinition;
    /**
     * @description
     * Registers custom input component IDs for custom fields and configurable operation arguments.
     */
    customFormComponents?: DashboardCustomFormComponents;
    /**
     * @description
     * Allows you to customize aspects of existing data tables in the dashboard.
     */
    dataTables?: DashboardDataTableExtensionDefinition[];
    /**
     * @description
     * Allows you to customize detail pages, including native field input overrides.
     */
    detailForms?: DashboardDetailFormExtensionDefinition[];
    /**
     * @description
     * Allows you to customize the login page with custom components.
     */
    login?: DashboardLoginExtensions;
    /**
     * @description
     * Allows a custom component to be used to render a history entry item
     * in the Order or Customer history lists.
     */
    historyEntries?: DashboardHistoryEntryComponent[];
    /**
     * @description
     * Allows the presentation of a refund destination to be customised in the refund dialog,
     * adding a label, an icon and an optional configuration component. The destination itself is
     * defined on the backend by a `RefundDestinationStrategy`.
     *
     * @since 3.8.0
     */
    refundDestinations?: DashboardRefundDestinationDefinition[];
    /**
     * @description
     * Registers an input for a price list target type which a plugin's `BuyerTargetStrategy`
     * adds. Without one, the price list page shows a text input for the type's `targetId`.
     *
     * @since 4.0.0
     */
    priceListTargetInputs?: DashboardPriceListTargetInputDefinition[];
    /**
     * @description
     * Allows you to define custom toolbar items in the app shell header bar.
     * Toolbar items appear alongside the breadcrumbs and the Dev Mode indicator.
     *
     * @since 3.5.3
     */
    toolbarItems?: DashboardToolbarItemDefinition[];
    /**
     * @description
     * Adds entries to the ⌘K command palette, next to the pages of the nav menu. An entry
     * opens a page or runs an action, and can be restricted by permission.
     *
     * @since 4.0.0
     */
    commandPaletteItems?: DashboardCommandPaletteItemDefinition[];

    /**
     * @description
     * Allows you to add custom providers in different locations.
     *
     * @since 3.7.0
     */
    customProviders?: DashboardCustomProviderDefinition[];
}

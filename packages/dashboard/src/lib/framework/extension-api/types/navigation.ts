import { AnyRoute, RouteOptions } from '@tanstack/react-router';
import { LucideIcon } from 'lucide-react';
import type React from 'react';

import { DashboardExtensionNavigationShortcut, NavMenuItem } from '../../nav-menu/nav-menu-extensions.js';
import type { DashboardUserContext } from '../../user-context/dashboard-user-context.js';

export type DashboardNavMenuItemDefinition = Omit<Partial<NavMenuItem>, 'shortcut'> & {
    sectionId: string;
    /**
     * @description
     * Optional second key for the global `G` navigation chord. For example, `r`
     * makes this item available with `G` then `R`.
     *
     * Built-in Dashboard shortcuts and `g` are excluded at compile time. If two
     * extensions use the same shortcut, the Dashboard reports the collision when
     * the extensions are loaded and disables both conflicting shortcuts.
     */
    shortcut?: DashboardExtensionNavigationShortcut;
};

/**
 * @description
 * Defines a custom route for the dashboard with optional navigation menu integration.
 *
 * @docsCategory extensions-api
 * @docsPage Routes
 * @docsWeight 0
 * @since 3.4.0
 */
export interface DashboardRouteDefinition {
    /**
     * @description
     * The React component that will be rendered for this route.
     */
    component: (route: AnyRoute) => React.ReactNode;
    /**
     * @description
     * The URL path for this route, e.g. '/my-custom-page'.
     */
    path: string;
    /**
     * @description
     * Optional navigation menu item configuration to add this route to the nav menu
     * on the left side of the dashboard.
     *
     * The `sectionId` specifies which nav menu section (e.g. "catalog", "customers")
     * this item should appear in. It can also point to custom nav menu sections that
     * have been defined using the `navSections` extension property.
     */
    navMenuItem?: DashboardNavMenuItemDefinition;
    /**
     * @description
     * Optional loader function to fetch data before the route renders.
     * The value is a TanStack Router
     * [loader function](https://tanstack.com/router/latest/docs/framework/react/guide/data-loading#route-loaders)
     */
    loader?: RouteOptions<any>['loader'];

    /**
     * @description
     * Optional search parameter validation function.
     * The value is a TanStack Router
     * [validateSearch function](https://tanstack.com/router/latest/docs/framework/react/guide/search-params#search-param-validation)
     */
    validateSearch?: RouteOptions<any>['validateSearch'];

    /**
     * @description
     * Data available before the route loader resolves. Set `pendingBreadcrumb` to
     * show known links followed by placeholders for labels supplied by the loader.
     */
    staticData?: RouteOptions<any>['staticData'];

    /**
     * @description
     * Define if the route should be under the authentication context, i.e have the authenticated route
     * as a parent.
     * @default true
     */
    authenticated?: boolean;
}

/**
 * @description
 * Defines a custom navigation section in the dashboard sidebar.
 *
 * Individual items can then be added to the section by defining routes in the
 * `routes` property of your Dashboard extension.
 *
 * @docsCategory extensions-api
 * @docsPage Navigation
 * @docsWeight 0
 * @since 3.4.0
 */
export interface DashboardNavSectionDefinition {
    /**
     * @description
     * A unique identifier for the navigation section.
     */
    id: string;
    /**
     * @description
     * The display title for the navigation section.
     */
    title: string;
    /**
     * @description
     * Optional icon to display next to the section title. The icons should
     * be imported from `'lucide-react'`.
     *
     * @example
     * ```ts
     * import { PlusIcon } from 'lucide-react';
     * ```
     */
    icon?: LucideIcon;
    /**
     * @description
     * Optional order number to control the position of this section in the sidebar.
     */
    order?: number;
    /**
     * @description
     * Optional placement to control the position of this section in the sidebar.
     */
    placement?: 'top' | 'bottom';
    /**
     * @description
     * A predicate evaluated on every nav render to decide whether this section is
     * shown. When it returns false the section and all of its items are hidden. A
     * section is also hidden once every item inside it is, since expanding it would
     * show nothing.
     *
     * Presentation only, never authorization.
     *
     * @since 3.8.0
     */
    isVisible?: (ctx: DashboardUserContext) => boolean;
}

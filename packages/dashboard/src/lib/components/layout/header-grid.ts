/**
 * The layout of the header bar, which `AppLayout` and `GeneratedBreadcrumbs` share. The class
 * names are complete literals, so that Tailwind finds them.
 *
 * In a header of 896px or more, a grid centers the page title on the content area. The columns are:
 *
 * 1. the sidebar toggle
 * 2. the breadcrumb trail
 * 3. the page title
 * 4. and 5. the actions
 *
 * The two `1fr` columns keep the sides equal, and the fourth column balances the toggle: it is
 * narrower by the 4px that the end padding of the header has more than the start. When a side needs
 * more than its share, the title moves aside, and then truncates.
 *
 * A narrower header has no room for that next to a page's actions: the title stays in the trail, and
 * actions that do not fit next to it wrap to their own row.
 */
export const headerGrid = {
    /** The box around the header that the `@4xl/header` queries measure. */
    container: '@container/header',
    columns:
        '@4xl/header:grid @4xl/header:grid-cols-[--spacing(12.25)_minmax(auto,1fr)_minmax(0,auto)_--spacing(11.25)_minmax(auto,1fr)]',
    /** A box between the header and its columns. In the grid, its children are the grid items. */
    group: '@4xl/header:contents',
    /** At most a third of the width, so that a long trail leaves room for the title. */
    trail: '@4xl/header:col-start-2 @4xl/header:max-w-[33cqi] @4xl/header:min-w-auto',
    /** The separator before the title, which is not next to the trail in the grid. */
    titleSeparator: '@4xl/header:hidden',
    title: '@4xl/header:col-start-3 @4xl/header:px-2',
    actions: '@4xl/header:col-span-2 @4xl/header:col-start-4 @4xl/header:min-w-max',
};

import type { Page } from '@playwright/test';

import type { AnchorSpec } from './recorder.js';

/** The DataTable of a list page. */
export const TABLE = '[data-slot="data-table"]';

/** The anchors of a list page: toolbar, header cells, first and last row, footer, content height. */
export const LIST_PAGE_ANCHORS: AnchorSpec[] = [
    {
        key: 'toolbar',
        display: 'toolbar',
        selector: `${TABLE} [data-slot="card-header"]`,
        props: ['x', 'y', 'width', 'height'],
    },
    {
        key: 'header',
        display: 'table header',
        selector: `${TABLE} thead th`,
        props: ['x', 'y', 'width', 'height'],
        each: 'text',
    },
    {
        key: 'row',
        display: 'row',
        selector: `${TABLE} tbody > tr`,
        props: ['y', 'height'],
        each: 'index',
        firstAndLast: true,
    },
    { key: 'body', display: 'table body', selector: `${TABLE} tbody`, props: ['y', 'height'] },
    {
        key: 'footer',
        display: 'footer',
        selector: `${TABLE} [data-slot="card-footer"]`,
        props: ['x', 'y', 'width', 'height'],
    },
    {
        key: 'content',
        display: 'main content',
        selector: 'main[data-slot="app-shell-main"] > div',
        props: ['height'],
        scrollHeight: true,
    },
];

/**
 * The anchors of the app shell. Each matches the boot screen's element first and the app's once the
 * boot screen is gone.
 */
export const SHELL_ANCHORS: AnchorSpec[] = [
    {
        key: 'sidebar',
        display: 'sidebar',
        selector: '.boot-sidebar, [data-slot="sidebar-container"]',
        props: ['x', 'y', 'width'],
    },
    {
        key: 'topbar',
        display: 'top bar',
        selector: '.boot-header, [data-slot="app-shell-header"]',
        props: ['x', 'y', 'width', 'height'],
    },
    {
        key: 'search',
        display: 'sidebar search field',
        selector: '.boot-search, [data-slot="search-trigger"]',
        props: ['x', 'y', 'width', 'height'],
    },
    {
        key: 'nav',
        display: 'first nav item',
        selector: '.boot-nav-item, [data-slot="sidebar-group"] a[data-slot="sidebar-menu-button"]',
        props: ['x', 'y', 'height'],
    },
];

/** Every row by index, for scenarios where the rule depends on a row's position (delete). */
export const EVERY_ROW: AnchorSpec = {
    key: 'rows',
    display: 'row',
    selector: `${TABLE} tbody > tr`,
    props: ['y', 'height'],
    each: 'index',
};

/** Resolves once a list page has loaded: the body has rows (data or the empty state) and is not busy. */
export async function waitForList(page: Page) {
    await page.locator(`${TABLE} tbody:not([aria-busy="true"]) > tr`).first().waitFor({ state: 'attached' });
}

/**
 * Resolves once a detail page itself is drawn. The URL changes while the list is still shown, and
 * the router keeps the skeleton up for a minimum time (`defaultPendingMinMs` in src/app/main.tsx),
 * which `settle()` does not wait for. Call `settle()` after it, for the queries of the page.
 */
export async function waitForDetail(page: Page) {
    await page.locator('[data-column="main"]:not([data-skeleton] *)').first().waitFor();
}

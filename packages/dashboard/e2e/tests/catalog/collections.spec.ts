import { type Locator, type Page, expect, test } from '@playwright/test';

import { DEFAULT_STORE_ID } from '../../constants.js';
import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { ScopeFixtures, showOnlyDefaultStore } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

// The form of a collection requires a value of a Store, the "Store Note", so the tests edit it in one
const IN_DEFAULT_STORE = `?store=${DEFAULT_STORE_ID}`;

// #4388 — When navigating to a collection detail page and back, the previously
// expanded collection rows should be re-expanded. The fix persists expanded IDs
// in the URL (?expanded=1,2) so the tree is restored on re-mount.
test.describe('Issue #4388: Collection tree expanded state persists in URL', () => {
    test.describe.configure({ mode: 'serial' });

    let parentId: string;
    let childId: string;
    const PARENT_NAME = 'E2E Expand Test Parent';
    const CHILD_NAME = 'E2E Expand Test Child';

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();

        const { createCollection: parent } = await client.gql(
            `mutation ($input: CreateCollectionInput!) {
                createCollection(input: $input) { id }
            }`,
            {
                input: {
                    filters: [],
                    translations: [
                        { languageCode: 'en', name: PARENT_NAME, slug: 'e2e-expand-parent', description: '' },
                    ],
                },
            },
        );
        parentId = parent.id as string;

        const { createCollection: child } = await client.gql(
            `mutation ($input: CreateCollectionInput!) {
                createCollection(input: $input) { id }
            }`,
            {
                input: {
                    parentId,
                    filters: [],
                    translations: [
                        { languageCode: 'en', name: CHILD_NAME, slug: 'e2e-expand-child', description: '' },
                    ],
                },
            },
        );
        childId = child.id as string;
        await page.close();
    });

    test.afterAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        if (childId) {
            await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, { id: childId });
        }
        if (parentId) {
            await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, {
                id: parentId,
            });
        }
        await page.close();
    });

    test('should add the expanded collection ID to the URL search params', async ({ page }) => {
        await page.goto('/collections');
        await expect(page.getByRole('heading', { name: 'Collections' })).toBeVisible();

        // The expand button is inside the Name cell (not the drag-handle cell)
        const parentRow = page.locator('tbody tr').filter({ has: page.getByText(PARENT_NAME) });
        const nameCell = parentRow.locator('td').filter({ hasText: PARENT_NAME });
        const expandButton = nameCell.getByLabel(/Expand|Collapse/);
        await expect(expandButton).toBeEnabled({ timeout: 10_000 });
        await expandButton.click();

        // Child collection should appear in the tree
        await expect(page.getByText(CHILD_NAME, { exact: true })).toBeVisible({ timeout: 5_000 });

        // URL must contain ?expanded=<parentId>
        await expect
            .poll(() => new URL(page.url()).searchParams.get('expanded')?.split(',') ?? [])
            .toContain(parentId);
    });

    // This test targets the ROOT CAUSE: queryFn side effects are skipped for TanStack
    // Query cache hits, so accumulatedChildren is never populated on re-mount. The fix
    // syncs cache results to accumulatedChildren via useEffect instead.
    test('should be expandable after navigating directly to detail page without prior expansion', async ({
        page,
    }) => {
        await page.goto('/collections');
        await expect(page.getByRole('heading', { name: 'Collections' })).toBeVisible();

        // Navigate directly to the collection detail — no expansion beforehand,
        // so no ?expanded= param will be in the URL when we return
        const parentRow = page.locator('tbody tr').filter({ has: page.getByText(PARENT_NAME) });
        await parentRow.locator('[data-slot="data-table-row-link"]', { hasText: PARENT_NAME }).click();
        await page.waitForURL(`/collections/${parentId}`, { timeout: 10_000 });

        // Navigate back — URL has no ?expanded= param
        await page.goBack();
        await page.waitForURL(/\/collections(\?|$)/, { timeout: 10_000 });
        await expect(page).not.toHaveURL(/[?&]expanded=/);

        // The expand button should be enabled and clicking it should show children
        const parentRowAfterBack = page.locator('tbody tr').filter({ has: page.getByText(PARENT_NAME) });
        const nameCell = parentRowAfterBack.locator('td').filter({ hasText: PARENT_NAME });
        const expandButton = nameCell.getByLabel(/Expand|Collapse/);
        await expect(expandButton).toBeEnabled({ timeout: 10_000 });
        await expandButton.click();
        await expect(page.getByText(CHILD_NAME, { exact: true })).toBeVisible({ timeout: 5_000 });
    });

    test('should restore expanded tree after navigating to a collection detail and back', async ({
        page,
    }) => {
        await page.goto('/collections');
        await expect(page.getByRole('heading', { name: 'Collections' })).toBeVisible();

        // Expand the parent collection
        const parentRow = page.locator('tbody tr').filter({ has: page.getByText(PARENT_NAME) });
        const nameCell = parentRow.locator('td').filter({ hasText: PARENT_NAME });
        await nameCell.getByLabel(/Expand|Collapse/).click();
        await expect(page.getByText(CHILD_NAME, { exact: true })).toBeVisible({ timeout: 5_000 });

        // Navigate to the parent collection's detail page
        await parentRow.locator('[data-slot="data-table-row-link"]', { hasText: PARENT_NAME }).click();
        await page.waitForURL(`/collections/${parentId}`, { timeout: 10_000 });
        await expect(page.getByRole('heading', { name: PARENT_NAME })).toBeVisible({ timeout: 10_000 });

        // Navigate back — the URL still carries ?expanded=<parentId>
        await page.goBack();
        await page.waitForURL(/\/collections(\?|$)/, { timeout: 10_000 });

        // Child should still be visible — expanded state was restored from URL
        await expect(page.getByText(CHILD_NAME, { exact: true })).toBeVisible({ timeout: 5_000 });
    });
});

createCrudTestSuite({
    entityName: 'collection',
    entityNamePlural: 'collections',
    listPath: '/collections',
    listTitle: 'Collections',
    newButtonLabel: 'New Collection',
    newPageTitle: 'New collection',
    updateSearch: IN_DEFAULT_STORE,
    createFields: [{ label: 'Name', value: 'E2E Test Collection' }],
    afterFillCreate: async (_page, detail) => {
        await expect(detail.formItem('Slug').getByRole('textbox')).not.toHaveValue('', { timeout: 5_000 });
    },
});

// #4389 — After 3.5.4, collections with filters are not noticed as changed when
// editing name or description, because the combineWithAnd arg (added in 3.5.4) is
// required with a defaultValue, but legacy collections don't have it stored. The
// validity check in ConfigurableOperationInput treated it as permanently invalid,
// keeping the Update button disabled via the filtersArgsValid gate.
test.describe('Issue #4389: Collection form dirty state with filters', () => {
    test.describe.configure({ mode: 'serial' });

    let collectionId: string;

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: '/collections/new',
            pathPrefix: '/collections/',
            newTitle: 'New collection',
        });

    // Create a collection with a facet-value-filter that deliberately omits the
    // combineWithAnd arg — this simulates legacy collections created before 3.5.4
    // added that argument, which is the root cause of #4389.
    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();

        // Get a facet value ID to use in the filter
        const { facetValues } = await client.gql(`
            query { facetValues(options: { take: 1 }) { items { id name } } }
        `);
        const facetValueId = facetValues.items[0].id as string;

        // Create collection with filter — note: combineWithAnd is intentionally
        // omitted to reproduce the legacy-data bug
        const { createCollection } = await client.gql(
            `
            mutation ($input: CreateCollectionInput!) {
                createCollection(input: $input) { id }
            }
        `,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'E2E Filter Test',
                            slug: 'e2e-filter-test',
                            description: '',
                        },
                    ],
                    filters: [
                        {
                            code: 'facet-value-filter',
                            arguments: [
                                { name: 'facetValueIds', value: `["${facetValueId}"]` },
                                { name: 'containsAny', value: 'false' },
                            ],
                        },
                    ],
                },
            },
        );
        collectionId = createCollection.id;
        await page.close();
    });

    test.afterAll(async ({ browser }) => {
        if (!collectionId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(
            `
            mutation ($id: ID!) { deleteCollection(id: $id) { result } }
        `,
            { id: collectionId },
        );
        await page.close();
    });

    async function goToCollection(page: Page) {
        await page.goto(`/collections/${collectionId}${IN_DEFAULT_STORE}`);
        // Wait for the filter sentence to render — confirms the detail page loaded
        await expect(page.getByText('Filter by facet values')).toBeVisible({ timeout: 10_000 });
    }

    test('should enable Update button when editing the Name field', async ({ page }) => {
        await goToCollection(page);
        const dp = detailPage(page);

        // Update button should be disabled initially
        await expect(dp.updateButton).toBeDisabled();

        // Edit the name
        await dp.fillInput('Name', 'E2E Filter Test Updated');

        // Update button should now be enabled
        await expect(dp.updateButton).toBeEnabled({ timeout: 5_000 });
    });

    test('should enable Update button when editing the Description field', async ({ page }) => {
        await goToCollection(page);
        const dp = detailPage(page);

        await expect(dp.updateButton).toBeDisabled();

        // The description is a TipTap rich text editor (contenteditable),
        // not a regular input. Click the editor area and type.
        const editor = page.getByTestId('rich-text-editor');
        await editor.click();
        await page.keyboard.type('A test description');

        // Click elsewhere to blur and trigger change detection
        await page.getByText('Filters').first().click();

        await expect(dp.updateButton).toBeEnabled({ timeout: 5_000 });
    });

    test('should persist changes after saving', async ({ page }) => {
        await goToCollection(page);
        const dp = detailPage(page);

        await expect(dp.updateButton).toBeDisabled();

        // Edit the name
        await dp.fillInput('Name', 'E2E Filter Test Saved');
        await expect(dp.updateButton).toBeEnabled({ timeout: 5_000 });

        // Save
        await dp.clickUpdate();
        await dp.expectSuccessToast(/updated/i);

        // Reload and verify the change persisted
        await page.reload();
        await expect(page.getByText('Filter by facet values')).toBeVisible({ timeout: 10_000 });
        await expect(dp.formItem('Name').getByRole('textbox')).toHaveValue('E2E Filter Test Saved');
    });
});

// #3548 — Collection facet filter boolean args
test.describe('Issue #3548: Collection facet filter boolean args', () => {
    let collectionId: string;

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: '/collections/new',
            pathPrefix: '/collections/',
            newTitle: 'New collection',
        });

    test.afterEach(async ({ page }) => {
        if (!collectionId) return;
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(
            `
            mutation ($id: ID!) { deleteCollection(id: $id) { result } }
        `,
            { id: collectionId },
        );
        collectionId = '';
    });

    test('should initialize containsAny through the UI when adding a facet-value-filter', async ({
        page,
    }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const { facetValues } = await client.gql(`
            query { facetValues(options: { take: 1 }) { items { name } } }
        `);
        const facetValueName = facetValues.items[0].name as string;

        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('Name', 'E2E Boolean Arg Filter');
        await expect(dp.formItem('Slug').getByRole('textbox')).not.toHaveValue('', { timeout: 5_000 });

        await page.getByRole('button', { name: /Add collection filter/i }).click();
        await page.getByRole('menuitem', { name: /Filter by facet values/i }).click();

        // The first empty argument opens automatically when the filter is added.
        await expect(page.getByRole('button', { name: 'Facet values', exact: true })).toHaveAttribute(
            'aria-expanded',
            'true',
        );
        await page.getByRole('combobox', { name: /Add facet values/i }).click();
        await page.getByPlaceholder('Search facet values...').fill(facetValueName);
        await page.getByRole('option', { name: facetValueName, exact: true }).click();
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');

        // Open the "Contains any" chip popover and verify the switch defaults to off
        await page.getByRole('button', { name: 'Contains any' }).click();
        await expect(
            page.locator('[data-slot="field"]').filter({ hasText: 'Contains any' }).getByRole('switch'),
        ).not.toBeChecked();
        await page.keyboard.press('Escape');
        await expect(dp.createButton).toBeEnabled({ timeout: 5_000 });
        await dp.clickCreate();
        await dp.expectNavigatedToExisting();
        collectionId = new URL(page.url()).pathname.split('/').pop() ?? '';

        const { collection } = await client.gql(
            `
            query ($id: ID!) {
                collection(id: $id) {
                    filters {
                        code
                        args { name value }
                    }
                }
            }
        `,
            { id: collectionId },
        );
        const facetFilter = collection.filters.find((filter: any) => filter.code === 'facet-value-filter');
        expect(facetFilter?.args).toEqual(expect.arrayContaining([{ name: 'containsAny', value: 'false' }]));
    });
});

test.describe('Collection tree toggles, search subtitles & detail breadcrumb', () => {
    test.describe.configure({ mode: 'serial' });

    const PARENT_NAME = 'E2E Nav Parent';
    const CHILD_NAME = 'E2E Nav Child';
    let parentId = '';
    let childId = '';
    let filterCollectionId = '';

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();

        const { createCollection: parent } = await client.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    filters: [],
                    translations: [
                        { languageCode: 'en', name: PARENT_NAME, slug: 'e2e-nav-parent', description: '' },
                    ],
                },
            },
        );
        parentId = parent.id as string;

        const { createCollection: child } = await client.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    parentId,
                    filters: [],
                    translations: [
                        { languageCode: 'en', name: CHILD_NAME, slug: 'e2e-nav-child', description: '' },
                    ],
                },
            },
        );
        childId = child.id as string;

        // A collection carrying a facet-value-filter, used to exercise the
        // preview → applying → contents flow when a filter is edited and saved.
        const { facetValues } = await client.gql(
            `query { facetValues(options: { take: 1 }) { items { id } } }`,
        );
        const facetValueId = facetValues.items[0].id as string;
        const { createCollection: filtered } = await client.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'E2E Filter Edit Test',
                            slug: 'e2e-filter-edit-test',
                            description: '',
                        },
                    ],
                    filters: [
                        {
                            code: 'facet-value-filter',
                            arguments: [
                                { name: 'facetValueIds', value: `["${facetValueId}"]` },
                                { name: 'containsAny', value: 'false' },
                            ],
                        },
                    ],
                },
            },
        );
        filterCollectionId = filtered.id as string;
        await page.close();
    });

    test.afterAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        for (const id of [childId, parentId, filterCollectionId]) {
            if (id) {
                await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, { id });
            }
        }
        await page.close();
    });

    // Parent rows expose a chevron toggle (aria-label Expand/Collapse); leaf rows
    // render a blank spacer with no toggle. Expanded state is mirrored to ?expanded=.
    test('parent rows toggle children via the chevron; leaf rows have no toggle', async ({ page }) => {
        await page.goto('/collections');
        await expect(page.getByRole('heading', { name: 'Collections' })).toBeVisible();

        const parentRow = page.locator('tbody tr').filter({ has: page.getByText(PARENT_NAME) });
        const parentNameCell = parentRow.locator('td').filter({ hasText: PARENT_NAME });
        const toggle = parentNameCell.getByLabel(/Expand|Collapse/);
        await expect(toggle).toBeEnabled({ timeout: 10_000 });

        // Expand → child appears and the parent id is written to the URL.
        await toggle.click();
        await expect(page.getByText(CHILD_NAME, { exact: true })).toBeVisible({ timeout: 5_000 });
        await expect
            .poll(() => new URL(page.url()).searchParams.get('expanded')?.split(',') ?? [])
            .toContain(parentId);

        // The leaf child row has no expand/collapse toggle.
        const childRow = page
            .locator('tbody tr')
            .filter({ has: page.getByText(CHILD_NAME, { exact: true }) });
        const childNameCell = childRow.locator('td').filter({ hasText: CHILD_NAME });
        await expect(childNameCell.getByLabel(/Expand|Collapse/)).toHaveCount(0);

        // Collapse → child disappears and the URL param clears.
        await toggle.click();
        await expect(page.getByText(CHILD_NAME, { exact: true })).toBeHidden({ timeout: 5_000 });
        await expect.poll(() => new URL(page.url()).searchParams.get('expanded')).toBeFalsy();
    });

    // While searching, matching rows show their ancestor path as a muted subtitle
    // and are not indented; clearing the search restores the top-level tree.
    test('search shows ancestor subtitle and no indentation, then restores on clear', async ({ page }) => {
        await page.goto('/collections');
        await expect(page.getByRole('heading', { name: 'Collections' })).toBeVisible();

        const lp = new BaseListPage(page, {
            path: '/collections',
            title: 'Collections',
            newButtonLabel: 'New Collection',
        });
        await lp.search(CHILD_NAME);

        const childRow = page
            .locator('tbody tr')
            .filter({ has: page.getByText(CHILD_NAME, { exact: true }) });
        await expect(childRow).toBeVisible({ timeout: 10_000 });
        // Ancestor path rendered as a subtitle under the name.
        await expect(childRow.getByText(PARENT_NAME, { exact: true })).toBeVisible();
        // The row is not indented while searching (no left margin on the name wrapper).
        const nameWrapper = childRow
            .locator('td')
            .filter({ hasText: CHILD_NAME })
            .locator('div.flex.gap-2.items-center')
            .first();
        await expect(nameWrapper).toHaveCSS('margin-left', '0px');

        // Clearing the search restores the tree: the child (a non-top-level
        // collection) is no longer shown at the top level.
        await lp.clearSearch();
        await expect(page.getByText(PARENT_NAME, { exact: true })).toBeVisible({ timeout: 10_000 });
        await expect(page.getByText(CHILD_NAME, { exact: true })).toHaveCount(0);
    });

    // A nested collection's detail page renders its ancestor(s) as links in the top
    // breadcrumb; clicking an ancestor navigates to that ancestor's detail page.
    test('nested collection detail links ancestors in the breadcrumb', async ({ page }) => {
        await page.goto(`/collections/${childId}`);
        await expect(page.getByRole('heading', { name: CHILD_NAME })).toBeVisible({ timeout: 10_000 });

        // The parent is a navigable breadcrumb link (ancestors use breadcrumb-link;
        // the current collection is a non-navigable breadcrumb-page).
        const parentCrumb = page.locator('[data-slot="breadcrumb-link"]').filter({ hasText: PARENT_NAME });
        await expect(parentCrumb).toBeVisible({ timeout: 10_000 });
        await parentCrumb.click();
        await expect(page).toHaveURL(new RegExp(`/collections/${parentId}$`));
        await expect(page.getByRole('heading', { name: PARENT_NAME })).toBeVisible({ timeout: 10_000 });
    });

    // A top-level collection has no ancestors: its name shows in the breadcrumb as the
    // current page (plain text, not a link), and no crumb links to a collection detail page.
    // The "Collections" list link has href "/collections" (no trailing id) and is excluded
    // by the trailing slash.
    test('top-level collection detail has no ancestor breadcrumb link', async ({ page }) => {
        await page.goto(`/collections/${parentId}`);
        await expect(page.getByRole('heading', { name: PARENT_NAME })).toBeVisible({ timeout: 10_000 });
        // The collection name is the current-page crumb…
        await expect(
            page.locator('[data-slot="breadcrumb-page"]').filter({ hasText: PARENT_NAME }),
        ).toBeVisible();
        // …and no crumb links to a collection detail page (no ancestor).
        await expect(page.locator('[data-slot="breadcrumb-link"][href^="/collections/"]')).toHaveCount(0);
    });

    // The embedded contents table does not opt into saved views but keeps its own
    // search control.
    test('collection contents table omits saved-views tabs but keeps filtering', async ({ page }) => {
        await page.goto(`/collections/${parentId}`);
        await expect(page.getByRole('heading', { name: PARENT_NAME })).toBeVisible({ timeout: 10_000 });

        await expect(page.getByText('Contents', { exact: true })).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('dt-views-tabs')).toHaveCount(0);
        await expect(page.getByRole('textbox', { name: /Search variants/i })).toBeVisible();
    });

    // Editing a saved collection filter shows the preview alert; saving clears the
    // preview and the block eventually resolves to the real contents table.
    // NOTE: the transient "Applying filters…" alert is deliberately NOT asserted — the
    // apply-collection-filters job can settle before the poll flips the UI, so that
    // window is too short to catch reliably (it made the test flaky). We assert the
    // stable start (preview) and end (real contents) states instead.
    test('editing a filter previews, then resolves to real contents on save', async ({ page }) => {
        await page.goto(`/collections/${filterCollectionId}${IN_DEFAULT_STORE}`);
        await expect(page.getByText('Filter by facet values')).toBeVisible({ timeout: 10_000 });
        const dp = new BaseDetailPage(page, {
            newPath: '/collections/new',
            pathPrefix: '/collections/',
            newTitle: 'New collection',
        });

        // Edit the filter: flip the "Contains any" switch inside its chip popover.
        await page.getByRole('button', { name: 'Contains any' }).click();
        await page
            .locator('[data-slot="field"]')
            .filter({ hasText: 'Contains any' })
            .getByRole('switch')
            .click();
        await page.keyboard.press('Escape');

        // The preview alert appears while the filters are dirty. Scope to the alert
        // title so the assertions never collide with the collection name in the
        // breadcrumb/heading.
        const previewAlert = page.locator('[data-slot="alert-title"]').filter({ hasText: 'Preview' });
        const applyingAlert = page
            .locator('[data-slot="alert-title"]')
            .filter({ hasText: /Applying filters/i });
        await expect(previewAlert).toBeVisible({ timeout: 10_000 });

        // Save; the preview/applying alerts eventually clear and the real contents
        // table (its own "Search variants" control) is shown.
        await dp.clickUpdate();
        await dp.expectSuccessToast(/updated/i);
        await expect(previewAlert).toHaveCount(0, { timeout: 35_000 });
        await expect(applyingAlert).toHaveCount(0, { timeout: 35_000 });
        await expect(page.getByRole('textbox', { name: /Search variants/i })).toBeVisible();
    });
});

// #4987 — String list values in configurable-operation inputs (json-string value
// mode) dropped numeric-looking entries: "3249" either failed to render as a badge
// or was overwritten when a second value was added. The fix routes string lists to
// the tag-style StringListInput and stops parseArrayValue from re-serializing an
// already-parsed array. Uses the `string-list-test-filter` registered in
// e2e-shared-config.ts.
test.describe('Issue #4987: String list filter args preserve numeric values', () => {
    let collectionId: string;

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: '/collections/new',
            pathPrefix: '/collections/',
            newTitle: 'New collection',
        });

    test.afterEach(async ({ page }) => {
        if (!collectionId) return;
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, {
            id: collectionId,
        });
        collectionId = '';
    });

    test('should keep numeric-looking values through add, save and reload', async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();

        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('Name', 'E2E String List Filter');
        await expect(dp.formItem('Slug').getByRole('textbox')).not.toHaveValue('', { timeout: 5_000 });

        await page.getByRole('button', { name: /Add collection filter/i }).click();
        await page.getByRole('menuitem', { name: /Filter by external IDs/i }).click();

        const listInput = page.getByPlaceholder('Type and press Enter or comma to add...');
        await expect(listInput).toBeVisible({ timeout: 5_000 });

        // A single numeric value renders as a badge rather than being dropped.
        await listInput.fill('3249');
        await listInput.press('Enter');
        await expect(page.getByLabel('Remove 3249')).toBeVisible({ timeout: 5_000 });

        // Adding a second value keeps the first instead of overwriting it.
        await listInput.fill('5');
        await listInput.press('Enter');
        await expect(page.getByLabel('Remove 3249')).toBeVisible();
        await expect(page.getByLabel('Remove 5')).toBeVisible();

        await expect(dp.createButton).toBeEnabled({ timeout: 5_000 });
        await dp.clickCreate();
        await dp.expectNavigatedToExisting();
        collectionId = new URL(page.url()).pathname.split('/').pop() ?? '';

        // Both values survive a reload.
        await page.reload();
        await page.getByRole('button', { name: 'externalIds', exact: true }).click();
        await expect(page.getByLabel('Remove 3249')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByLabel('Remove 5')).toBeVisible();

        // ...and are stored verbatim, in order.
        const { collection } = await client.gql(
            `query ($id: ID!) {
                collection(id: $id) { filters { code args { name value } } }
            }`,
            { id: collectionId },
        );
        const filter = collection.filters.find((f: any) => f.code === 'string-list-test-filter');
        expect(filter?.args).toEqual(
            expect.arrayContaining([{ name: 'externalIds', value: '["3249","5"]' }]),
        );
    });
});

// OSS-567 — a structurally different page (configurable-operation `filters` array,
// no update transform). Editing only the name must send just id + translations,
// leaving the `filters` replace-array untouched so a concurrent filter change
// can't be clobbered.
test.describe('collection update sends only changed fields (OSS-567)', () => {
    let collectionId: string;

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        const { facetValues } = await client.gql(
            `query { facetValues(options: { take: 1 }) { items { id } } }`,
        );
        const facetValueId = facetValues.items[0].id as string;
        const { createCollection } = await client.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'OSS567 Collection',
                            slug: `oss567-collection-${Date.now()}`,
                            description: '',
                        },
                    ],
                    filters: [
                        {
                            code: 'facet-value-filter',
                            arguments: [
                                { name: 'facetValueIds', value: `["${facetValueId}"]` },
                                { name: 'containsAny', value: 'false' },
                            ],
                        },
                    ],
                },
            },
        );
        collectionId = createCollection.id;
        await page.close();
    });

    test('editing only the name submits just id + translations, not filters', async ({ page }) => {
        const dp = new BaseDetailPage(page, {
            newPath: '/collections/new',
            pathPrefix: '/collections/',
            newTitle: 'New collection',
        });
        await page.goto(`/collections/${collectionId}${IN_DEFAULT_STORE}`);
        await expect(dp.formItem('Name').getByRole('textbox')).toBeVisible({ timeout: 10_000 });
        const newName = `OSS567 Collection ${Date.now()}`;
        await dp.fillInput('Name', newName);

        const updateRequest = page.waitForRequest(
            req => req.method() === 'POST' && (req.postData() ?? '').includes('mutation UpdateCollection('),
            { timeout: 15_000 },
        );
        await dp.clickUpdate();
        const input = (await updateRequest).postDataJSON()?.variables?.input;

        // The exhaustive key assertion already proves filters/inheritFilters are omitted.
        expect(input).toBeTruthy();
        expect(Object.keys(input).sort()).toEqual(['id', 'translations']);
        expect(input.translations?.[0]?.name).toBe(newName);

        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /updated/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });
    });

    test.afterAll(async ({ browser }) => {
        if (!collectionId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, {
            id: collectionId,
        });
        await page.close();
    });
});

// All Stores works in the Store of an installation with one Store, and in no Store once there are several.
// A collection has the "Store Note", a required value of a Store, which All Stores can't save then.
test.describe('collections when a second Store is created while a page is open', () => {
    let client: VendureAdminClient;
    let id: string;
    let name: string;

    /** Opens the list as in an installation with one Store, and then creates the second Store. */
    async function openListBeforeSecondStore(page: Page) {
        await page.clock.install();
        await showOnlyDefaultStore(page);
        const lp = new BaseListPage(page, {
            path: '/collections',
            title: 'Collections',
            newButtonLabel: 'New Collection',
        });
        await lp.goto();
        await lp.expectLoaded();
        await lp.search(name);
        await lp.expectOnlyRows(name);
        // The server has several Stores: from here on, the page gets its own answers
        await page.unrouteAll({ behavior: 'wait' });
        return lp;
    }

    async function openCollection(page: Page, lp: BaseListPage) {
        const dp = new BaseDetailPage(page, {
            newPath: '/collections/new',
            pathPrefix: '/collections/',
            newTitle: 'New collection',
        });
        await lp.clickEntity(name);
        await expect(dp.formItem('Name').getByRole('textbox')).toHaveValue(name, { timeout: 10_000 });
        return dp;
    }

    async function expectSavedName(expected: string) {
        const { collection } = await client.gql(`query ($id: ID!) { collection(id: $id) { name } }`, { id });
        expect(collection.name).toBe(expected);
    }

    test.beforeEach(async ({ page }) => {
        client = new VendureAdminClient(page);
        await client.login();
        const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
        name = `Second Store ${suffix}`;
        const { createCollection } = await client.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    filters: [],
                    translations: [
                        { languageCode: 'en', name, slug: `second-store-${suffix}`, description: '' },
                    ],
                },
            },
        );
        id = createCollection.id;
    });

    test.afterEach(async () => {
        await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, { id });
    });

    test('a page that opens a minute later saves', async ({ page }) => {
        const lp = await openListBeforeSecondStore(page);
        await page.clock.fastForward(60_000);
        const dp = await openCollection(page, lp);

        await dp.fillInput('Name', `${name} renamed`);
        await dp.clickUpdate();
        await dp.expectSuccessToast(/updated/i);
        await expectSavedName(`${name} renamed`);
    });

    test('a page that opens before that saves at the second try', async ({ page }) => {
        const lp = await openListBeforeSecondStore(page);
        const dp = await openCollection(page, lp);
        const note = dp.formItem('Store Note').getByRole('textbox');

        await dp.fillInput('Name', `${name} renamed`);
        await note.fill('A note without a Store');
        await dp.clickUpdate();
        await expect(page.getByText('Failed to update collection')).toBeVisible();
        await expect(note).toBeDisabled();
        await expect(dp.formItem('Name').getByRole('textbox')).toHaveValue(`${name} renamed`);

        await dp.clickUpdate();
        await dp.expectSuccessToast(/updated/i);
        await expectSavedName(`${name} renamed`);
    });
});

// #5393 — the Move-collections dialog's filter input did not accept any keystrokes.
test.describe('Issue #5393: Collections Move dialog filter input', () => {
    let collectionAId: string;
    let collectionBId: string;
    const COLLECTION_A_NAME = 'E2E Move Filter Test A';
    const COLLECTION_B_NAME = 'E2E Move Filter Test B';

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();

        // A failed run can skip afterAll and leave these collections behind; a retry would then
        // list them twice.
        const { collections } = await client.gql(
            `query ($names: [String!]!) { collections(options: { filter: { name: { in: $names } } }) { items { id } } }`,
            { names: [COLLECTION_A_NAME, COLLECTION_B_NAME] },
        );
        for (const { id } of collections.items as Array<{ id: string }>) {
            await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, { id });
        }

        const { createCollection: a } = await client.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    filters: [],
                    translations: [
                        {
                            languageCode: 'en',
                            name: COLLECTION_A_NAME,
                            slug: 'e2e-move-filter-a',
                            description: '',
                        },
                    ],
                },
            },
        );
        collectionAId = a.id as string;

        const { createCollection: b } = await client.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    filters: [],
                    translations: [
                        {
                            languageCode: 'en',
                            name: COLLECTION_B_NAME,
                            slug: 'e2e-move-filter-b',
                            description: '',
                        },
                    ],
                },
            },
        );
        collectionBId = b.id as string;
        await page.close();
    });

    test.afterAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        if (collectionAId) {
            await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, {
                id: collectionAId,
            });
        }
        if (collectionBId) {
            await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, {
                id: collectionBId,
            });
        }
        await page.close();
    });

    test('should accept keystrokes and filter the destination tree', async ({ page }) => {
        await page.goto('/collections');
        await expect(page.getByRole('heading', { name: 'Collections' })).toBeVisible();

        const row = page.locator('tbody tr').filter({ has: page.getByText(COLLECTION_A_NAME) });
        await row.getByRole('checkbox').click();

        await page
            .getByRole('toolbar', { name: 'Bulk actions' })
            .getByRole('button', { name: 'Actions', exact: true })
            .click();
        await page.getByRole('menuitem', { name: 'Move', exact: true }).click();

        const dialog = page.getByRole('dialog', { name: 'Move Collections' });
        await expect(dialog).toBeVisible();

        const filterInput = dialog.getByPlaceholder('Filter by collection name');
        await filterInput.click();
        await filterInput.pressSequentially(COLLECTION_B_NAME);

        // The core regression: keystrokes must land in the controlled input's value.
        await expect(filterInput).toHaveValue(COLLECTION_B_NAME);

        // The debounced query then narrows the destination tree to the match.
        // Collection A's name stays visible in the header strip listing the
        // collections being moved, regardless of the filter, so scope these
        // assertions to the tree's own row buttons rather than the whole dialog.
        // Each row's accessible name is "{name} {name}": Vendure's breadcrumbs
        // field always includes the collection itself as the last entry, and
        // CollectionTreeNode renders that entry a second time as a subtitle. That
        // duplication is harmless here, since neither fixture name is a substring
        // of the other.
        await expect(dialog.getByRole('button', { name: COLLECTION_B_NAME })).toBeVisible({ timeout: 5_000 });
        await expect(dialog.getByRole('button', { name: COLLECTION_A_NAME })).not.toBeVisible();
    });
});

// v4 Stores redesign: bulk "List in Store…" on collections
test.describe('list collections in Store', () => {
    test('lists a collection in the second Store via the Store picker dialog', async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const stamp = Date.now();
        const storeCode = `e2e-col-store-${stamp}`;
        const name = `E2E Store Collection ${stamp}`;
        const store = await client.createStore(storeCode);
        const { createCollection } = await client.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    filters: [],
                    translations: [
                        { languageCode: 'en', name, slug: `e2e-store-collection-${stamp}`, description: '' },
                    ],
                },
            },
        );
        const collectionId = createCollection.id as string;
        try {
            const lp = new BaseListPage(page, {
                path: '/collections',
                title: 'Collections',
                newButtonLabel: 'New Collection',
            });
            await lp.goto();
            await lp.expectLoaded();
            await lp.search(name);
            await lp.getRows().filter({ hasText: name }).first().getByRole('checkbox').click();
            await page
                .getByRole('toolbar', { name: 'Bulk actions' })
                .getByRole('button', { name: 'Actions', exact: true })
                .click();
            await page.getByRole('menuitem', { name: 'List in Store…' }).click();

            const dialog = page.getByTestId('store-picker-dialog');
            await expect(dialog).toBeVisible();
            await dialog.getByTestId(`store-picker-option-${storeCode}`).click();
            await dialog.getByTestId('store-picker-confirm').click();
            await expect(dialog).toBeHidden();
            await lp.expectSuccessToast();

            const { collections } = await client.gql(
                `query ($name: String!) {
                    collections(options: { filter: { name: { eq: $name } } }) { items { id } }
                }`,
                { name },
                storeCode,
            );
            expect(collections.items.map((c: { id: string }) => c.id)).toContain(collectionId);
        } finally {
            await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, {
                id: collectionId,
            });
            await client.deleteStore(store.id);
        }
    });
});

// v4 Stores redesign (B4): search-backed ProductMultiSelectorDialog in Global ("All Stores") scope
test.describe('Collection product picker search across scopes', () => {
    test('searches and picks a product in "All Stores" scope', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        try {
            const email = await fixtures.createAdministratorWithRole(
                `e2e-col-picker-global-${stamp}`,
                ['ReadCatalog', 'CreateCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await page.goto('/collections/new');
                await expect(page.getByRole('heading', { name: 'New collection' })).toBeVisible({
                    timeout: 10_000,
                });

                await page.getByRole('button', { name: /Add collection filter/i }).click();
                await page.getByRole('menuitem', { name: 'Manually select products', exact: true }).click();

                await page.getByRole('button', { name: /Select products/i }).click();
                const dialog = page.getByRole('dialog', { name: 'Select Products' });
                await expect(dialog).toBeVisible({ timeout: 10_000 });

                const searchInput = dialog.getByPlaceholder('Search products...');
                await searchInput.fill('Laptop');
                const laptopRow = dialog.getByRole('checkbox').filter({ hasText: 'Laptop' }).first();
                await expect(laptopRow).toBeVisible({ timeout: 10_000 });
                await laptopRow.click();
                await expect(dialog.getByRole('button', { name: /Select 1 Items/i })).toBeVisible();
                await saveScreenshot(page, 'b4-product-picker-global');

                await dialog.getByRole('button', { name: /Select 1 Items/i }).click();
                await expect(dialog).toBeHidden();
                await expect(page.getByText('1 items selected')).toBeVisible();
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});

test.describe('Collection reorder on a later page', () => {
    const ids: string[] = [];

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        const prefix = `e2e-later-page-${Date.now().toString(36)}`;
        // Enough for two pages of two. Each one queues a filter job that other specs wait for, so no more
        for (let i = 0; i < 4; i++) {
            const name = `${prefix}-${i}`;
            const { createCollection } = await client.gql(
                `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
                {
                    input: {
                        filters: [],
                        translations: [{ languageCode: 'en', name, slug: name, description: '' }],
                    },
                },
            );
            ids.push(createCollection.id);
        }
        await page.close();
    });

    test.afterAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        for (const id of ids) {
            await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, { id });
        }
        await page.close();
    });

    test('counts the collections of the pages before it', async ({ page }) => {
        // The answer is an error, so that the order of the other specs does not change
        let input: { index: number } | undefined;
        await page.route('**/admin-api**', async route => {
            const body = route.request().postDataJSON();
            if (!body?.query?.includes('mutation MoveCollection')) return route.fallback();
            input = body.variables.input;
            return route.fulfill({ json: { data: null, errors: [{ message: 'refused' }] } });
        });
        await page.goto('/collections?perPage=2&page=2');
        const handles = page.getByRole('button', { name: /^Reorder / });
        await expect(handles).toHaveCount(2);
        await dropBelow(page, handles.first(), 1);
        // The first row of page two is at index 2, and goes one place down
        await expect.poll(() => input?.index).toBe(3);
    });
});

// The server counts all siblings of a collection. A Store does not list those of other Stores.
test.describe('Collection reorder in a Store with hidden siblings', () => {
    // They change the order of the same children
    test.describe.configure({ mode: 'default' });

    const stamp = Date.now().toString(36);
    const storeCode = `e2e-hidden-${stamp}`;
    let fixtures: ScopeFixtures;
    let storeId: string;
    let parentId: string;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        storeId = await fixtures.createStore(storeCode);
        const otherStoreCode = `e2e-other-${stamp}`;
        const otherStoreId = await fixtures.createStore(otherStoreCode);
        parentId = await create(`hidden-parent-${stamp}`);
        await fixtures.gql(
            `mutation ($input: SetCollectionsStoreListingInput!) { setCollectionsStoreListing(input: $input) { id } }`,
            { input: { collectionIds: [parentId], storeIds: [storeId, otherStoreId], status: 'LISTED' } },
        );
        for (const name of ['hidden-1', 'hidden-2']) await create(name, parentId, otherStoreCode);
        for (const name of ['shown-a', 'shown-b', 'shown-c']) await create(name, parentId, storeCode);
    });

    test.afterAll(async () => {
        await fixtures.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, { id: parentId });
        await fixtures.cleanUp();
    });

    async function create(name: string, parent?: string, store?: string) {
        const { createCollection } = await fixtures.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    parentId: parent,
                    filters: [],
                    translations: [{ languageCode: 'en', name, slug: `${name}-${stamp}`, description: '' }],
                },
            },
            store,
        );
        return createCollection.id as string;
    }

    const children = async (store?: string, id = parentId) => {
        const { collections } = await fixtures.gql(
            `query ($id: String!) { collections(options: { filter: { parentId: { eq: $id } } }) { items { name } } }`,
            { id },
            store,
        );
        return collections.items.map((item: { name: string }) => item.name);
    };
    const shownRows = (page: Page) => page.getByRole('link', { name: /^shown-/ });
    const treeUrl = (id = parentId) => `/collections?perPage=100&expanded=${encodeURIComponent(`"${id}"`)}`;

    test('puts the collection where a global administrator dropped it', async ({ browser }) => {
        const email = await fixtures.createAdministratorWithRole(
            `e2e-hidden-global-${stamp}`,
            ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
            { kind: 'GLOBAL' },
        );
        const { page, close } = await fixtures.signIn(browser, email);
        try {
            await page.goto(treeUrl());
            // In all Stores the list has the collections of both
            await expect(shownRows(page)).toHaveText(['shown-a', 'shown-b', 'shown-c']);
            await expect(page.getByRole('link', { name: /^hidden-\d/ })).toHaveCount(2);
            await dropBelow(page, page.getByRole('button', { name: 'Reorder shown-a' }), 1);
            await expect(page.getByText('Collection position updated')).toBeVisible();
            expect(await children()).toEqual(['hidden-1', 'hidden-2', 'shown-b', 'shown-a', 'shown-c']);
            await expect(shownRows(page)).toHaveText(['shown-b', 'shown-a', 'shown-c']);
        } finally {
            await close();
        }
    });

    test('moves nothing next to a collection that has moved to another parent', async ({ browser }) => {
        const email = await fixtures.createAdministratorWithRole(
            `e2e-hidden-stale-${stamp}`,
            ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
            { kind: 'STORE', storeId },
        );
        const move = (collectionId: string, parent: string, index: number) =>
            fixtures.gql(`mutation ($input: MoveCollectionInput!) { moveCollection(input: $input) { id } }`, {
                input: { collectionId, parentId: parent, index },
            });
        const { collections } = await fixtures.gql(
            `query ($id: String!) { collections(options: { filter: { parentId: { eq: $id } } }) { items { id name } } }`,
            { id: parentId },
        );
        const before = await children();
        const [first, second, third] = await children(storeCode);
        const idOf = (name: string) => collections.items.find((c: { name: string }) => c.name === name).id;
        const { page, close } = await fixtures.signIn(browser, email);
        try {
            await page.goto(treeUrl());
            await expect(shownRows(page)).toHaveText([first, second, third]);
            // Another administrator moves the neighbor, and the page does not know it
            await move(idOf(second), idOf(third), 0);
            await dropBelow(page, page.getByRole('button', { name: `Reorder ${first}` }), 1);
            await expect(page.getByText('Failed to update collection position')).toBeVisible();
            expect(await children()).toEqual(before.filter((name: string) => name !== second));
            // The page has the new rows for the next try
            await expect(shownRows(page)).toHaveText([first, third]);
        } finally {
            await move(idOf(second), parentId, before.indexOf(second));
            await close();
        }
    });

    test('moves nothing for a Store administrator who cannot know the position', async ({ browser }) => {
        const email = await fixtures.createAdministratorWithRole(
            `e2e-hidden-admin-${stamp}`,
            ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
            { kind: 'STORE', storeId },
        );
        // Its own starting order, so that it does not need the test above
        const before = await children();
        const [first, second, third] = await children(storeCode);
        const { page, close } = await fixtures.signIn(browser, email);
        try {
            await page.goto(treeUrl());
            await expect(shownRows(page)).toHaveText([first, second, third]);
            await dropBelow(page, page.getByRole('button', { name: `Reorder ${first}` }), 1);
            await expect(page.getByText('Failed to update collection position')).toBeVisible();
            await expect(shownRows(page)).toHaveText([first, second, third]);
            expect(await children()).toEqual(before);

            // The last place is the last one with the hidden collections too
            await dropBelow(page, page.getByRole('button', { name: `Reorder ${first}` }), 2);
            await expect(page.getByText('Collection position updated')).toBeVisible();
            expect(await children(storeCode)).toEqual([second, third, first]);
            await expect(shownRows(page)).toHaveText([second, third, first]);
        } finally {
            await close();
        }
    });

    test('lets a Store administrator use every place under a parent of the Store', async ({ browser }) => {
        const email = await fixtures.createAdministratorWithRole(
            `e2e-own-admin-${stamp}`,
            ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
            { kind: 'STORE', storeId },
        );
        const ownParentId = await create(`own-parent-${stamp}`, undefined, storeCode);
        for (const name of ['own-a', 'own-b', 'own-c']) await create(name, ownParentId, storeCode);
        const ownRows = (page: Page) => page.getByRole('link', { name: /^own-[abc]$/ });
        const { page, close } = await fixtures.signIn(browser, email);
        try {
            await page.goto(treeUrl(ownParentId));
            await expect(ownRows(page)).toHaveText(['own-a', 'own-b', 'own-c']);
            await dropBelow(page, page.getByRole('button', { name: 'Reorder own-a' }), 1);
            await expect(page.getByText('Collection position updated')).toBeVisible();
            expect(await children(storeCode, ownParentId)).toEqual(['own-b', 'own-a', 'own-c']);
            await expect(ownRows(page)).toHaveText(['own-b', 'own-a', 'own-c']);
        } finally {
            await fixtures.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, {
                id: ownParentId,
            });
            await close();
        }
    });

    test('moves nothing for a Store administrator next to a global collection', async ({ browser }) => {
        const email = await fixtures.createAdministratorWithRole(
            `e2e-global-sibling-${stamp}`,
            ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
            { kind: 'STORE', storeId },
        );
        // The server does not save the position of this one for a Store administrator
        const globalId = await create('shown-global', parentId);
        await fixtures.gql(
            `mutation ($input: SetCollectionsStoreListingInput!) { setCollectionsStoreListing(input: $input) { id } }`,
            { input: { collectionIds: [globalId], storeIds: [storeId], status: 'LISTED' } },
        );
        const before = await children();
        const shown = await children(storeCode);
        const { page, close } = await fixtures.signIn(browser, email);
        try {
            await page.goto(treeUrl());
            await expect(shownRows(page)).toHaveText(shown);
            await dropBelow(page, page.getByRole('button', { name: `Reorder ${shown[0]}` }), 3);
            await expect(page.getByText('Failed to update collection position')).toBeVisible();
            await expect(page.getByText('Collection position updated')).toHaveCount(0);
            await expect(shownRows(page)).toHaveText(shown);
            expect(await children()).toEqual(before);
        } finally {
            await fixtures.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, {
                id: globalId,
            });
            await close();
        }
    });
});

/** Picks up a row with the keyboard, and drops it `count` rows further down. */
async function dropBelow(page: Page, handle: Locator, count: number) {
    await handle.focus();
    await page.keyboard.press('Space');
    const status = page.getByText(/^Draggable item \S+ was moved over droppable area/);
    await expect(status).toBeAttached();
    for (let i = 0; i < count; i++) {
        const before = await status.textContent();
        // dnd-kit listens for the arrow keys a moment after the pick-up, so a key at once is lost
        await expect(async () => {
            if ((await status.textContent()) === before) await page.keyboard.press('ArrowDown');
            await expect(status).not.toHaveText(before ?? '', { timeout: 500 });
        }).toPass({ timeout: 10_000 });
    }
    await page.keyboard.press('Space');
}

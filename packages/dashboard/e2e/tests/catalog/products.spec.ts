import { type APIResponse, type Locator, type Page, expect, test } from '@playwright/test';
import path from 'path';

import { DEFAULT_STORE_ID } from '../../constants.js';
import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { ScopeFixtures, setDashboardScope } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import { emulateTouchScreen } from '../../utils/touch-screen.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

async function navigateToLaptopProduct(page: Page) {
    await page.goto('/products');
    await expect(page.locator('table')).toBeVisible();
    await page.getByRole('textbox', { name: 'Search products...' }).fill('Laptop');
    const laptopRow = page.locator('table tbody tr').filter({ hasText: 'Laptop' }).first();
    await expect(laptopRow).toBeVisible();
    await laptopRow.locator('[data-slot="data-table-row-link"]').first().click();
    await expect(page).toHaveURL(/\/products\/.+/);
}

createCrudTestSuite({
    entityName: 'product',
    entityNamePlural: 'products',
    listPath: '/products',
    listTitle: 'Products',
    newButtonLabel: 'New Product',
    newPageTitle: 'New product',
    createFields: [{ label: 'Product name', value: 'E2E Test Product' }],
    afterFillCreate: async (_page, detail) => {
        await expect(detail.formItem('Slug').getByRole('textbox')).not.toHaveValue('', { timeout: 5_000 });
    },
});

test.describe('Product detail features', () => {
    test('should display all detail page sections', async ({ page }) => {
        // Navigate to the seeded "Laptop" product via search to avoid race conditions
        await navigateToLaptopProduct(page);

        // Product name field
        await expect(
            page.locator('[data-slot="field-label"]').getByText('Product name', { exact: true }),
        ).toBeVisible();

        // Slug field
        await expect(
            page.locator('[data-slot="field-label"]').getByText('Slug', { exact: true }),
        ).toBeVisible();

        // Description field
        await expect(
            page.locator('[data-slot="field-label"]').getByText('Description', { exact: true }),
        ).toBeVisible();

        // Enabled switch lives in the action bar, not in a sidebar field
        await expect(page.getByTestId('product-enabled-switch')).toBeVisible();
        await expect(page.locator('[data-slot="field-label"]').filter({ hasText: /^Enabled$/ })).toHaveCount(
            0,
        );

        // Facet values block
        await expect(
            page.locator('[data-slot="card-title"]').getByText('Facet values', { exact: true }),
        ).toBeVisible();

        // OSS-1710 — the assets are in the main card, under the description
        await expect(
            page
                .locator('[data-column="main"] [data-slot="field-legend"]')
                .getByText('Assets', { exact: true }),
        ).toBeVisible();
    });

    // The Enabled switch was moved from the sidebar into the action bar. Toggling it must
    // mark the form dirty and persist only on Update (no instant mutation).
    test('enabled switch in the action bar toggles the form dirty and persists on update', async ({
        page,
    }) => {
        // Use a dedicated product, not the seeded "Laptop": switching Laptop off pollutes the other
        // tests that run in parallel, and a failed restore leaves it off for the retry as well.
        const client = new VendureAdminClient(page);
        await client.login();
        const { createProduct } = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    enabled: true,
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'E2E Enabled Switch Product',
                            slug: `e2e-enabled-switch-${Date.now()}`,
                            description: '',
                        },
                    ],
                },
            },
        );
        const productId = createProduct.id as string;

        try {
            await page.goto(`/products/${productId}`);
            const enabledSwitch = page.getByTestId('product-enabled-switch').getByRole('switch');
            await expect(enabledSwitch).toBeChecked({ timeout: 10_000 });

            // The form is pristine on load, so Update is disabled (no instant mutation)
            await expect(page.getByRole('button', { name: 'Update' })).toBeDisabled({ timeout: 10_000 });

            // Toggling marks the form dirty, enabling Update — but does not persist yet
            await enabledSwitch.click();
            await expect(page.getByRole('button', { name: 'Update' })).toBeEnabled();

            // Persist via Update
            await Promise.all([
                page.waitForResponse(
                    response =>
                        response.url().includes('/admin-api') &&
                        response.request().postData()?.includes('UpdateProduct') === true &&
                        response.status() === 200,
                ),
                page.getByRole('button', { name: 'Update' }).click(),
            ]);
            await expect(
                page.locator('[data-sonner-toast]').filter({ hasNotText: /error/i }).first(),
            ).toBeVisible({ timeout: 10_000 });

            // Reload and verify the toggled state persisted
            await page.reload();
            await expect(page).toHaveURL(/\/products\/.+/);
            const reloadedSwitch = page.getByTestId('product-enabled-switch').getByRole('switch');
            await expect(reloadedSwitch).not.toBeChecked();
        } finally {
            await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, {
                id: productId,
            });
        }
    });

    // OSS-1953 — after going back from one product straight to another, the variants table shows only
    // the variants of the current product, with no selection
    test.describe('variants table after going back directly to another product', () => {
        const monitorVariants = ['Curvy Monitor 24 inch', 'Curvy Monitor 27 inch'];

        async function openProductFromList(page: Page, name: string) {
            await page
                .locator('[data-slot="sidebar"]')
                .getByRole('link', { name: 'Products', exact: true })
                .click();
            await expect(page).toHaveURL(/\/products(\?|$)/);
            await page.getByRole('textbox', { name: 'Search products...' }).fill(name);
            await page.locator('table').getByRole('link', { name, exact: true }).click();
            await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
        }

        const variantLinks = (page: Page) => page.locator('table a[href*="/product-variants/"]');
        const variantHrefs = (page: Page) =>
            variantLinks(page).evaluateAll(links => links.map(link => link.getAttribute('href')));
        const historyLength = (page: Page) => page.evaluate(() => window.history.length);

        /** Opens Curvy Monitor and then Laptop, each from the Products list. */
        async function openMonitorThenLaptop(page: Page) {
            await page.goto('/products');
            await openProductFromList(page, 'Curvy Monitor');
            await expect(variantLinks(page)).toHaveText(monitorVariants);
            const monitor = {
                pathname: new URL(page.url()).pathname,
                hrefs: await variantHrefs(page),
            };
            const lengthAtMonitor = await historyLength(page);
            await openProductFromList(page, 'Laptop');
            await expect(variantLinks(page)).toHaveCount(4);
            // Only the Products list is between the two products
            expect((await historyLength(page)) - lengthAtMonitor).toBe(2);
            return monitor;
        }

        async function selectFirstVariant(page: Page) {
            await page
                .locator('table tbody tr')
                .filter({ has: page.locator('a[href*="/product-variants/"]') })
                .first()
                .getByRole('checkbox')
                .click();
            await expect(page.getByText('1 selected')).toBeVisible();
        }

        /** Goes back over the Products list in one step, so the list does not render. */
        async function goBackToMonitor(page: Page, pathname: string) {
            await page.evaluate(() => window.history.go(-2));
            await expect(page).toHaveURL(url => url.pathname === pathname);
            await expect(
                page.getByRole('heading', { level: 1, name: 'Curvy Monitor', exact: true }),
            ).toBeVisible({ timeout: 15_000 });
        }

        test('shows the variants of the current product and no selection', async ({ page }) => {
            const monitor = await openMonitorThenLaptop(page);
            await selectFirstVariant(page);

            await goBackToMonitor(page, monitor.pathname);

            await expect(variantLinks(page)).toHaveText(monitorVariants);
            expect(await variantHrefs(page)).toEqual(monitor.hrefs);
            await expect(page.getByText('1 selected')).toBeHidden();
        });

        test('shows no variants of the other product while its own are loading', async ({ page }) => {
            const monitor = await openMonitorThenLaptop(page);
            // The reload empties the query cache, so the variants of Curvy Monitor load again
            await page.reload();
            await expect(variantLinks(page)).toHaveCount(4, { timeout: 15_000 });
            await selectFirstVariant(page);

            let heldRequests = 0;
            let release = () => {};
            const released = new Promise<void>(resolve => (release = resolve));
            await page.route('**/admin-api**', async route => {
                if (/query ProductVariantList\b/.test(route.request().postData() ?? '')) {
                    heldRequests++;
                    await released;
                }
                await route.continue();
            });
            try {
                await goBackToMonitor(page, monitor.pathname);

                await expect(page.getByRole('link', { name: /Manage variants/i })).toBeVisible();
                await expect(variantLinks(page)).toHaveCount(0);
                await expect(page.getByText('1 selected')).toBeHidden();
                await expect.poll(() => heldRequests).toBeGreaterThan(0);
            } finally {
                release();
            }
            await expect(variantLinks(page)).toHaveText(monitorVariants);
            expect(await variantHrefs(page)).toEqual(monitor.hrefs);
        });
    });

    test('should navigate to manage variants page', async ({ page }) => {
        await navigateToLaptopProduct(page);

        await page.getByRole('link', { name: /Manage variants/i }).click();
        await expect(page).toHaveURL(/\/products\/[^/]+\/variants/);
    });

    test('should display the rich text editor for description', async ({ page }) => {
        await navigateToLaptopProduct(page);

        // The rich text editor renders a ProseMirror container with a toolbar
        // Look for the editor toolbar (formatting buttons) or the editable area
        const editorContainer = page.getByTestId('rich-text-editor');
        await expect(editorContainer.first()).toBeVisible({ timeout: 5_000 });
    });

    // Saved views are keyed by page id + block id only, so a view saved on one
    // product's embedded variants table would leak onto every other product. The
    // embedded table therefore does not opt into views, while keeping filtering
    // and column customization intact.
    // Note: the e2e fixture doesn't register the DashboardPlugin settings-store
    // fields, so saved-views tabs never render in this environment regardless;
    // the observable guarantees here are that filtering and column customization
    // controls remain, and the views-tabs assertion guards against regressions.
    test('embedded variants table omits views tabs but keeps filter and column controls', async ({
        page,
    }) => {
        // Navigate to the seeded "Laptop" product which has variants
        await navigateToLaptopProduct(page);

        // Wait for the embedded variants table to be present
        await expect(page.getByRole('link', { name: /Manage variants/i })).toBeVisible({
            timeout: 10_000,
        });

        // No saved-views tabs on the embedded table
        await expect(page.getByTestId('dt-views-tabs')).toHaveCount(0);

        // Filtering and column customization controls remain
        await expect(page.getByTestId('dt-add-filter-trigger')).toBeVisible();
        await expect(page.getByTestId('dt-column-settings-trigger')).toBeVisible();
    });

    // #5619 — the SKU column of the product's variants table shows each variant's SKU
    test('should show variant SKUs in the embedded variants table SKU column', async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const unique = Date.now();
        const { productId, optionGroupId, smallOptionId, largeOptionId } = await createVariantEditorProduct(
            client,
            unique,
        );
        const smallSku = `E2E-SKU-S-${unique}`;
        const largeSku = `E2E-SKU-L-${unique}`;
        try {
            await createVariantEditorVariant(client, productId, 'Small variant', smallSku, [smallOptionId]);
            await createVariantEditorVariant(client, productId, 'Large variant', largeSku, [largeOptionId]);

            await page.goto(`/products/${productId}`);
            const variantsTable = page.locator('table').filter({ hasText: 'Small variant' });
            await expect(variantsTable).toBeVisible({ timeout: 10_000 });

            // Column visibility is saved per user, so reset it to the defaults (SKU hidden)
            const columnSettingsTrigger = page.getByTestId('dt-column-settings-trigger');
            const skuHeader = variantsTable.locator('thead th').filter({ hasText: /sku/i });
            await columnSettingsTrigger.click();
            await page.getByRole('menuitem', { name: 'Reset' }).click();
            await page.keyboard.press('Escape');
            await expect(skuHeader).toHaveCount(0);

            await columnSettingsTrigger.click();
            await page.getByRole('menuitemcheckbox', { name: /sku/i }).click();
            await page.keyboard.press('Escape');

            await expect(skuHeader).toBeVisible();
            await expect(
                variantsTable.locator('tbody tr').filter({ hasText: 'Small variant' }),
            ).toContainText(smallSku);
            await expect(
                variantsTable.locator('tbody tr').filter({ hasText: 'Large variant' }),
            ).toContainText(largeSku);

            // Restore the default columns so other product detail tests are unaffected
            await columnSettingsTrigger.click();
            await page.getByRole('menuitem', { name: 'Reset' }).click();
        } finally {
            await cleanupVariantEditorProduct(client, productId, optionGroupId);
        }
    });

    // #5080 - a whitespace-only name must be rejected by the form instead of being saved
    test('blocks creating a product with a blank name', async ({ page }) => {
        await page.goto('/products/new');
        const field = page
            .getByRole('main')
            .locator('[data-slot="field"]')
            .filter({
                has: page.locator('[data-slot="field-label"]').getByText('Product name', { exact: true }),
            });
        await field.getByRole('textbox').fill('   ');

        await expect(field.getByText('This field cannot be blank')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeDisabled();
    });
});

// Provisions a throwaway product with a single "Size" option group (Small/Large) via the
// admin API, so the cached seed DB is never mutated. Returns the ids the inline-editor
// tests need; callers add variants and must clean up with `cleanupVariantEditorProduct`.
async function createVariantEditorProduct(
    client: VendureAdminClient,
    unique: number,
): Promise<{ productId: string; optionGroupId: string; smallOptionId: string; largeOptionId: string }> {
    const { createProduct } = await client.gql(
        `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
        {
            input: {
                translations: [
                    {
                        languageCode: 'en',
                        name: `E2E Inline Variant ${unique}`,
                        slug: `e2e-inline-variant-${unique}`,
                        description: '',
                    },
                ],
            },
        },
    );
    const productId = createProduct.id as string;

    const { createProductOptionGroup } = await client.gql(
        `mutation ($input: CreateProductOptionGroupInput!) {
            createProductOptionGroup(input: $input) { id options { id name } }
        }`,
        {
            input: {
                code: `size-${unique}`,
                translations: [{ languageCode: 'en', name: 'Size' }],
                options: [
                    { code: `small-${unique}`, translations: [{ languageCode: 'en', name: 'Small' }] },
                    { code: `large-${unique}`, translations: [{ languageCode: 'en', name: 'Large' }] },
                ],
            },
        },
    );
    const optionGroupId = createProductOptionGroup.id as string;
    const options = createProductOptionGroup.options as Array<{ id: string; name: string }>;

    await client.gql(
        `mutation ($productId: ID!, $optionGroupId: ID!) {
            addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) { id }
        }`,
        { productId, optionGroupId },
    );

    return {
        productId,
        optionGroupId,
        smallOptionId: options.find(o => o.name === 'Small')!.id,
        largeOptionId: options.find(o => o.name === 'Large')!.id,
    };
}

async function createVariantEditorVariant(
    client: VendureAdminClient,
    productId: string,
    name: string,
    sku: string,
    optionIds: string[],
): Promise<string> {
    const { createProductVariants } = await client.gql(
        `mutation ($input: [CreateProductVariantInput!]!) {
            createProductVariants(input: $input) { id }
        }`,
        {
            input: [
                {
                    productId,
                    translations: [{ languageCode: 'en', name }],
                    sku,
                    optionIds,
                    prices: [{ currencyCode: 'USD', price: 1000 }],
                },
            ],
        },
    );
    return (createProductVariants as Array<{ id: string }>)[0].id;
}

interface HeldVariantUpdate {
    input: Record<string, unknown>;
    /** Sends the change to the server. The page does not get the answer yet. */
    send: () => Promise<void>;
    /** Gives the page the answer of the server, and sends the change first if that is not done yet. */
    accept: () => Promise<void>;
    /** Answers with an error. The server never gets the change. */
    refuse: () => Promise<void>;
}

/** Holds each update of a variant until the test accepts or refuses it. */
async function holdVariantUpdates(page: Page): Promise<HeldVariantUpdate[]> {
    const updates: HeldVariantUpdate[] = [];
    await page.route('**/admin-api**', async route => {
        const request = route.request();
        if (!request.postData()?.includes('mutation UpdateProductVariant(')) {
            await route.fallback();
            return;
        }
        let response: APIResponse | undefined;
        const send = async () => {
            response ??= await route.fetch();
        };
        updates.push({
            input: request.postDataJSON().variables.input,
            send,
            accept: async () => {
                await send();
                await route.fulfill({ response });
            },
            refuse: () => route.fulfill({ json: { errors: [{ message: 'Simulated refusal' }] } }),
        });
    });
    return updates;
}

/** Holds each reload of the variants from now on. Call an entry to let that reload go on. */
async function holdVariantReloads(page: Page): Promise<Array<() => Promise<void>>> {
    const reloads: Array<() => Promise<void>> = [];
    await page.route('**/admin-api**', async route => {
        if (route.request().postData()?.includes('query ProductDetailWithVariants(')) {
            reloads.push(() => route.continue());
        } else {
            await route.fallback();
        }
    });
    return reloads;
}

async function cleanupVariantEditorProduct(
    client: VendureAdminClient,
    productId: string,
    optionGroupId: string,
) {
    await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: productId });
    await client.gql(`mutation ($id: ID!) { deleteProductOptionGroup(id: $id, force: true) { result } }`, {
        id: optionGroupId,
    });
}

// The Manage variants page is now an inline editor: every option cell renders as an
// always-editable select (no read-only badges, no per-row Save button), and picking a
// value auto-saves immediately and survives a reload. These tests provision a throwaway
// product via the admin API so the cached seed DB is never mutated, and clean up
// unconditionally in `finally`.
// OSS-1775 — the featured image had no tab stop, the Actions button of a thumbnail stayed invisible
// with keyboard focus, and the keys of the Reorder control did nothing.
test.describe('Product assets with the keyboard', () => {
    const imageNames = ['alexandru-acea-686569-unsplash.jpg', 'derick-david-409858-unsplash.jpg'];
    let productId: string;
    /** The two assets of the product. The first one is the featured asset. */
    let assetIds: string[];
    let names: string[];

    /** Presses Tab until `target` has focus. The read is immediate, so a slow page cannot pass it. */
    async function tabTo(page: Page, target: Locator) {
        for (let presses = 0; presses < 5; presses++) {
            await page.keyboard.press('Tab');
            if (await target.evaluate(element => element === document.activeElement)) {
                return;
            }
        }
        await expect(target).toBeFocused();
    }

    test.beforeEach(async ({ page }) => {
        // The seeded products have one asset each, and other tests read them in parallel.
        const client = new VendureAdminClient(page);
        await client.login();
        const { assets } = await client.gql(
            `query ($options: AssetListOptions) { assets(options: $options) { items { id name } } }`,
            { options: { filter: { name: { in: imageNames } }, sort: { name: 'ASC' } } },
        );
        expect(assets.items).toHaveLength(2);
        assetIds = assets.items.map((asset: { id: string }) => asset.id);
        names = assets.items.map((asset: { name: string }) => asset.name);
        const { createProduct } = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    enabled: true,
                    assetIds,
                    featuredAssetId: assetIds[0],
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'E2E Keyboard Assets Product',
                            slug: `e2e-keyboard-assets-${Date.now()}`,
                            description: '',
                        },
                    ],
                },
            },
        );
        productId = createProduct.id;

        // The seeded asset URLs do not resolve. Serve a real image instead.
        await page.route('http://test-asset.local/**', route =>
            route.fulfill({
                contentType: 'image/jpeg',
                path: path.resolve('../core/e2e/fixtures/assets/derick-david-409858-unsplash.jpg'),
            }),
        );
        await page.goto(`/products/${productId}`);
        await expect(page.getByRole('button', { name: `Reorder ${names[1]}` })).toBeVisible();
        // The description is the last field before the assets.
        await page.getByRole('textbox', { name: 'Description' }).click();
    });

    test.afterEach(async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: productId });
    });

    test('opens the featured asset preview and returns focus to the image', async ({ page }) => {
        const preview = page.getByRole('button', { name: `Preview of ${names[0]}` });
        const dialog = page.getByRole('dialog', { name: 'Asset' });

        await page.keyboard.press('Tab');
        await expect(preview).toBeFocused();

        for (const key of ['Enter', 'Space']) {
            await page.keyboard.press(key);
            await expect(dialog).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(dialog).toBeHidden();
            await expect(preview).toBeFocused();
        }
    });

    test('shows the Actions button of a thumbnail while it has focus or its menu is open', async ({
        page,
    }) => {
        const actions = page.getByRole('button', { name: `Actions for ${names[0]}` });
        const revealed = actions.locator('..');
        await expect(revealed).toHaveCSS('opacity', '0');
        // The opacity as focus arrives, before a fade could finish
        const opacityOnFocus = actions.evaluate(
            button =>
                new Promise(resolve =>
                    button.addEventListener(
                        'focus',
                        () => resolve(getComputedStyle(button.parentElement!).opacity),
                        { once: true },
                    ),
                ),
        );

        await tabTo(page, actions);
        expect(await opacityOnFocus).toBe('1');
        await expect(revealed).toHaveCSS('opacity', '1');
        // The button lies on a photo. A color with an alpha value lets the photo show through.
        await expect(actions).not.toHaveCSS('background-color', /\/|rgba|transparent/);

        await page.keyboard.press('Enter');
        await expect(page.getByRole('menuitem', { name: 'Preview' })).toBeFocused();
        await expect(revealed).toHaveCSS('opacity', '1');

        // The button does not fade while the menu closes and focus is on its way back
        const lowestOpacity = actions.evaluate(
            button =>
                new Promise(resolve => {
                    let lowest = 1;
                    const readFrame = () => {
                        lowest = Math.min(lowest, Number(getComputedStyle(button.parentElement!).opacity));
                        if (document.activeElement === button) {
                            resolve(lowest);
                        } else {
                            requestAnimationFrame(readFrame);
                        }
                    };
                    readFrame();
                }),
        );
        await page.keyboard.press('Escape');
        await expect(actions).toBeFocused();
        expect(await lowestOpacity).toBeGreaterThan(0.9);

        await page.keyboard.press('Enter');
        await expect(page.getByRole('menuitem', { name: 'Preview' })).toBeFocused();
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog', { name: 'Asset' });
        await expect(dialog).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(actions).toBeFocused();
        await expect(revealed).toHaveCSS('opacity', '1');

        await page.keyboard.press('Tab');
        await expect(revealed).toHaveCSS('opacity', '0');
    });

    // OSS-2110 — a touch screen has no hover, so the menu of a thumbnail could not be found
    test('shows the Actions button of each thumbnail on a touch screen', async ({ page }) => {
        const revealed = page.getByRole('button', { name: `Actions for ${names[1]}` }).locator('..');
        await expect(revealed).toHaveCSS('opacity', '0');

        await emulateTouchScreen(page);
        await expect(revealed).toHaveCSS('opacity', '1');
    });

    test('reorders the thumbnails and keeps focus on the moved one', async ({ page }) => {
        const reorderNames = () =>
            page
                .getByRole('button', { name: /^Reorder / })
                .evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')));
        const movedOver = (id: string) =>
            page.getByText(`Draggable item ${assetIds[0]} was moved over droppable area ${id}.`);
        const pickUpAndMoveRight = async () => {
            await page.keyboard.press('Space');
            await expect(movedOver(assetIds[0])).toBeAttached();
            // dnd-kit listens for the arrow keys a moment after the pick-up, so a key that follows at
            // once is lost. A second press does nothing: there is no thumbnail further right.
            await expect(async () => {
                await page.keyboard.press('ArrowRight');
                await expect(movedOver(assetIds[1])).toBeAttached({ timeout: 500 });
            }).toPass({ timeout: 5_000 });
        };
        const first = page.getByRole('button', { name: `Reorder ${names[0]}` });
        const initialOrder = [`Reorder ${names[0]}`, `Reorder ${names[1]}`];
        expect(await reorderNames()).toEqual(initialOrder);

        await tabTo(page, first);

        // Escape cancels the move
        await pickUpAndMoveRight();
        await page.keyboard.press('Escape');
        await expect(page.getByText(/^Dragging was cancelled/)).toBeAttached();
        expect(await reorderNames()).toEqual(initialOrder);
        await expect(first).toBeFocused();
        await expect(page.getByRole('button', { name: 'Update' })).toBeDisabled();

        // Space drops the thumbnail. The test does not save the new order.
        await pickUpAndMoveRight();
        await page.keyboard.press('Space');
        await expect.poll(reorderNames).toEqual([...initialOrder].reverse());
        await expect(first).toBeFocused();
        await expect(page.getByRole('button', { name: 'Update' })).toBeEnabled();
    });
});

test.describe('Manage variants inline editing', () => {
    test('option cells are editable selects that auto-save on change', async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const unique = Date.now();
        const { productId, optionGroupId, smallOptionId } = await createVariantEditorProduct(client, unique);

        try {
            const variantId = await createVariantEditorVariant(
                client,
                productId,
                `Small ${unique}`,
                `e2e-inline-${unique}`,
                [smallOptionId],
            );
            const selectTestId = `variant-option-select-${variantId}-${optionGroupId}`;

            await page.goto(`/products/${productId}/variants`);

            // The assigned option renders as an editable select (combobox) preloaded with
            // the current value — not a static badge — so assignment can be changed inline.
            const optionSelect = page.getByTestId(selectTestId);
            await expect(optionSelect).toBeVisible({ timeout: 10_000 });
            // The cell is an editable select (combobox role), not a static badge.
            await expect(optionSelect.and(page.getByRole('combobox'))).toBeVisible();
            await expect(optionSelect).toContainText('Small');

            // Changing the select fires the update immediately (no Save click).
            await optionSelect.click();
            await Promise.all([
                page.waitForResponse(
                    resp =>
                        resp.url().includes('/admin-api') &&
                        resp.request().postData()?.includes('UpdateProductVariant') === true &&
                        resp.status() === 200,
                ),
                page.getByRole('option', { name: 'Large', exact: true }).click(),
            ]);
            await expect(optionSelect).toContainText('Large');

            // The change persisted server-side: a reload still shows "Large".
            await page.reload();
            const reloadedSelect = page.getByTestId(selectTestId);
            await expect(reloadedSelect).toBeVisible({ timeout: 10_000 });
            await expect(reloadedSelect).toContainText('Large');
        } finally {
            await cleanupVariantEditorProduct(client, productId, optionGroupId);
        }
    });

    // The duplicate pre-check is client-side (core skips combination-uniqueness on variant
    // UPDATE), so changing one variant onto another variant's combination must be blocked
    // before any mutation: an error toast naming the colliding variant, the select reverts,
    // and no UpdateProductVariant request is ever sent.
    test('blocks a change that collides with another variant without calling the server', async ({
        page,
    }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const unique = Date.now();
        const { productId, optionGroupId, smallOptionId, largeOptionId } = await createVariantEditorProduct(
            client,
            unique,
        );

        try {
            const smallVariantId = await createVariantEditorVariant(
                client,
                productId,
                `Small ${unique}`,
                `e2e-dup-small-${unique}`,
                [smallOptionId],
            );
            // A second variant already owns the "Large" combination.
            await createVariantEditorVariant(
                client,
                productId,
                `Large ${unique}`,
                `e2e-dup-large-${unique}`,
                [largeOptionId],
            );
            const smallSelectTestId = `variant-option-select-${smallVariantId}-${optionGroupId}`;

            await page.goto(`/products/${productId}/variants`);
            const smallSelect = page.getByTestId(smallSelectTestId);
            await expect(smallSelect).toBeVisible({ timeout: 10_000 });
            await expect(smallSelect).toContainText('Small');

            // Track any update mutation sent while we attempt the colliding change.
            let updateRequested = false;
            const onRequest = (req: import('@playwright/test').Request) => {
                if (
                    req.url().includes('/admin-api') &&
                    req.postData()?.includes('UpdateProductVariant') === true
                ) {
                    updateRequested = true;
                }
            };
            page.on('request', onRequest);
            try {
                await smallSelect.click();
                await page.getByRole('option', { name: 'Large', exact: true }).click();
                // The error toast names the colliding variant.
                await expect(
                    page.locator('[data-sonner-toast]').filter({ hasText: /already used by/i }),
                ).toBeVisible({ timeout: 10_000 });
            } finally {
                page.off('request', onRequest);
            }

            // No mutation was sent, and the select reverted to its original value.
            expect(updateRequested).toBe(false);
            await expect(smallSelect).toContainText('Small');
        } finally {
            await cleanupVariantEditorProduct(client, productId, optionGroupId);
        }
    });

    test.describe('while the server answers late or refuses', () => {
        let client: VendureAdminClient;
        let product: Awaited<ReturnType<typeof createVariantEditorProduct>>;
        let variantId: string;
        let optionSelect: Locator;

        test.beforeEach(async ({ page }) => {
            client = new VendureAdminClient(page);
            await client.login();
            const unique = Date.now();
            product = await createVariantEditorProduct(client, unique);
            variantId = await createVariantEditorVariant(
                client,
                product.productId,
                `Small ${unique}`,
                `e2e-late-${unique}`,
                [product.smallOptionId],
            );
            optionSelect = page.getByTestId(`variant-option-select-${variantId}-${product.optionGroupId}`);
        });

        test.afterEach(() => cleanupVariantEditorProduct(client, product.productId, product.optionGroupId));

        const errorToast = (page: Page) =>
            page.locator('[data-sonner-toast]').filter({ hasText: 'Failed to update variant' });

        async function pickOption(page: Page, name: string, select = optionSelect) {
            await select.click();
            await page.getByRole('option', { name, exact: true }).click();
            await expect(select).toContainText(name);
        }

        /** Lets a held reload go on, and waits until the page has its answer. */
        async function finishReload(page: Page, reload: () => Promise<void>) {
            const [response] = await Promise.all([
                page.waitForResponse(r => !!r.request().postData()?.includes('ProductDetailWithVariants(')),
                reload(),
            ]);
            await response.finished();
        }

        async function optionOnServer() {
            const { productVariant } = await client.gql(
                `query ($id: ID!) { productVariant(id: $id) { options { name } } }`,
                { id: variantId },
            );
            return (productVariant.options as Array<{ name: string }>).map(o => o.name).join();
        }

        test('shows a pending option at once and confirms it when the server answers', async ({ page }) => {
            const updates = await holdVariantUpdates(page);
            await page.goto(`/products/${product.productId}/variants`);
            await expect(optionSelect).toContainText('Small');
            const cell = page.getByRole('cell').filter({ has: optionSelect });

            await pickOption(page, 'Large');
            await expect(cell.getByRole('status', { name: 'Loading' })).toBeVisible();
            await expect(optionSelect).toBeFocused();
            // Only the options change at once. Stock and prices are not part of this save.
            await expect.poll(() => updates.length).toBe(1);
            expect(updates[0].input).toEqual({ id: variantId, optionIds: [product.largeOptionId] });

            await updates[0].accept();
            await expect(cell.getByRole('status', { name: 'Loading' })).toBeHidden();
            await expect(optionSelect).toContainText('Large');
            await expect(optionSelect).toBeFocused();
            expect(await optionOnServer()).toBe('Large');
        });

        test('restores the confirmed option when the server refuses the change', async ({ page }) => {
            const updates = await holdVariantUpdates(page);
            await page.goto(`/products/${product.productId}/variants`);
            await pickOption(page, 'Large');
            await expect.poll(() => updates.length).toBe(1);

            await updates[0].refuse();
            await expect(errorToast(page)).toContainText('Simulated refusal');
            await expect(optionSelect).toContainText('Small');
            await expect(optionSelect).toBeFocused();
            expect(await optionOnServer()).toBe('Small');

            // The same change can be tried again
            await pickOption(page, 'Large');
            await expect.poll(() => updates.length).toBe(2);
            await updates[1].accept();
            await expect.poll(optionOnServer).toBe('Large');
            await expect(optionSelect).toContainText('Large');
        });

        /** Picks Large and then `second` before the server answers, and holds each reload after that. */
        async function pickTwice(page: Page, second = 'Small') {
            const updates = await holdVariantUpdates(page);
            await page.goto(`/products/${product.productId}/variants`);
            await expect(optionSelect).toContainText('Small');
            const reloads = await holdVariantReloads(page);
            await pickOption(page, 'Large');
            await expect.poll(() => updates.length).toBe(1);
            await pickOption(page, second);
            await expect.poll(() => updates.length).toBe(2);
            return { updates, reloads, cell: page.getByRole('cell').filter({ has: optionSelect }) };
        }

        // A refused change goes back to what the server has, which is not always what the page loaded
        for (const order of ['before', 'after']) {
            test(`restores an earlier change that the server accepts ${order} it refuses the next one`, async ({
                page,
            }) => {
                const { updates, reloads } = await pickTwice(page);
                if (order === 'before') {
                    await updates[0].accept();
                    await expect.poll(() => reloads.length).toBe(1);
                    await updates[1].refuse();
                } else {
                    await updates[1].refuse();
                    await expect(errorToast(page)).toBeVisible();
                    await updates[0].accept();
                    await expect.poll(() => reloads.length).toBe(1);
                }
                await expect(errorToast(page)).toBeVisible();
                expect(await optionOnServer()).toBe('Large');
                // Also while the reload is slow
                await expect(optionSelect).toContainText('Large');

                await finishReload(page, reloads[0]);
                await expect(optionSelect).toContainText('Large');
            });
        }

        test('keeps a pending change when the server accepts the one before it', async ({ page }) => {
            const { updates, reloads, cell } = await pickTwice(page);
            await updates[0].accept();
            await expect.poll(() => reloads.length).toBe(1);
            await finishReload(page, reloads[0]);
            await expect(cell.getByRole('status', { name: 'Loading' })).toBeVisible();
            await expect(optionSelect).toContainText('Small');

            await updates[1].accept();
            await expect.poll(() => reloads.length).toBe(2);
            await reloads[1]();
            await expect(cell.locator('svg.text-success')).toBeVisible();
            await expect(cell.locator('svg.text-success')).toBeHidden();
            await expect(optionSelect).toContainText('Small');
            expect(await optionOnServer()).toBe('Small');
        });

        test('confirms the last change when the answer to the one before it is late', async ({ page }) => {
            await page.clock.install();
            const { updates, reloads, cell } = await pickTwice(page);
            await updates[0].send();
            await updates[1].accept();
            await expect.poll(() => reloads.length).toBe(1);
            // This answer starts a second reload, which replaces the first one
            await updates[0].accept();
            await expect.poll(() => reloads.length).toBe(2);
            await finishReload(page, reloads[0]);
            // The replaced reload does not start the timer that removes the check mark. The page clock
            // moves by more than the time limit of the last check, so a longer timer fails there.
            await page.clock.runFor(10_000);
            await expect(cell.locator('svg.text-success')).toBeVisible();
            await expect(optionSelect).toContainText('Small');

            await finishReload(page, reloads[1]);
            await expect(cell.locator('svg.text-success')).toBeHidden({ timeout: 5_000 });
            await expect(optionSelect).toContainText('Small');
            expect(await optionOnServer()).toBe('Small');
        });

        test('restores the last accepted change when the answer to the one before it is late', async ({
            page,
        }) => {
            await client.gql(
                `mutation ($input: CreateProductOptionInput!) { createProductOption(input: $input) { id } }`,
                {
                    input: {
                        productOptionGroupId: product.optionGroupId,
                        code: `medium-${variantId}`,
                        translations: [{ languageCode: 'en', name: 'Medium' }],
                    },
                },
            );
            const { updates, reloads } = await pickTwice(page, 'Medium');
            await updates[0].send();
            await updates[1].accept();
            await expect.poll(() => reloads.length).toBe(1);
            await updates[0].accept();
            await expect.poll(() => reloads.length).toBe(2);

            await pickOption(page, 'Small');
            await expect.poll(() => updates.length).toBe(3);
            await updates[2].refuse();
            await expect(errorToast(page)).toBeVisible();
            // Before a reload is complete
            await expect(optionSelect).toContainText('Medium');
            expect(await optionOnServer()).toBe('Medium');

            await finishReload(page, reloads[1]);
            await expect(optionSelect).toContainText('Medium');
        });

        test('keeps the changes of two option groups when the first answer is late', async ({ page }) => {
            const { createProductOptionGroup: colours } = await client.gql(
                `mutation ($input: CreateProductOptionGroupInput!) {
                    createProductOptionGroup(input: $input) { id options { id name } }
                }`,
                {
                    input: {
                        code: `colour-${variantId}`,
                        translations: [{ languageCode: 'en', name: 'Colour' }],
                        options: ['Red', 'Blue'].map(name => ({
                            code: `${name}-${variantId}`,
                            translations: [{ languageCode: 'en', name }],
                        })),
                    },
                },
            );
            const colourId = (name: string) =>
                (colours.options as Array<{ id: string; name: string }>).find(o => o.name === name)!.id;
            try {
                await client.gql(
                    `mutation ($productId: ID!, $optionGroupId: ID!) {
                        addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) { id }
                    }`,
                    { productId: product.productId, optionGroupId: colours.id },
                );
                await client.gql(
                    `mutation ($input: UpdateProductVariantInput!) { updateProductVariant(input: $input) { id } }`,
                    { input: { id: variantId, optionIds: [product.smallOptionId, colourId('Red')] } },
                );
                const updates = await holdVariantUpdates(page);
                await page.goto(`/products/${product.productId}/variants`);
                const colourSelect = page.getByTestId(`variant-option-select-${variantId}-${colours.id}`);
                await expect(colourSelect).toContainText('Red');
                const reloads = await holdVariantReloads(page);
                await pickOption(page, 'Large');
                await expect.poll(() => updates.length).toBe(1);
                await pickOption(page, 'Blue', colourSelect);
                await expect.poll(() => updates.length).toBe(2);

                await updates[0].send();
                await updates[1].accept();
                await expect.poll(() => reloads.length).toBe(1);
                await updates[0].accept();
                await expect.poll(() => reloads.length).toBe(2);

                await pickOption(page, 'Red', colourSelect);
                await expect.poll(() => updates.length).toBe(3);
                await updates[2].refuse();
                await expect(errorToast(page)).toHaveCount(1);
                await expect(colourSelect).toContainText('Blue');
                await expect(optionSelect).toContainText('Large');

                // The next save of the other group keeps the restored option
                await pickOption(page, 'Small');
                await expect.poll(() => updates.length).toBe(4);
                expect(new Set(updates[3].input.optionIds as string[])).toEqual(
                    new Set([product.smallOptionId, colourId('Blue')]),
                );
                await updates[3].refuse();
                await expect(optionSelect).toContainText('Large');
                await expect(colourSelect).toContainText('Blue');
                expect((await optionOnServer()).split(',').sort()).toEqual(['Blue', 'Large']);
            } finally {
                await client.gql(
                    `mutation ($id: ID!) { deleteProductOptionGroup(id: $id, force: true) { result } }`,
                    { id: colours.id },
                );
            }
        });
    });

    // After a new option value is added, the "Generate variants" dialog lets the user create
    // only the now-missing combinations: existing combinations render greyed-out with an
    // "Exists" label and are not editable, while missing combinations are offered as an
    // editable form. Self-provisions a throwaway product and cleans up unconditionally.
    test('generate-variants dialog offers only the missing combinations and creates them', async ({
        page,
    }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const unique = Date.now();
        const productName = `E2E Generate Variant ${unique}`;

        const { createProduct } = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: productName,
                            slug: `e2e-generate-variant-${unique}`,
                            description: '',
                        },
                    ],
                },
            },
        );
        const productId = createProduct.id as string;
        let optionGroupId: string | undefined;

        try {
            const { createProductOptionGroup } = await client.gql(
                `mutation ($input: CreateProductOptionGroupInput!) {
                    createProductOptionGroup(input: $input) { id options { id name } }
                }`,
                {
                    input: {
                        code: `size-${unique}`,
                        translations: [{ languageCode: 'en', name: 'Size' }],
                        options: [
                            {
                                code: `small-${unique}`,
                                translations: [{ languageCode: 'en', name: 'Small' }],
                            },
                            {
                                code: `large-${unique}`,
                                translations: [{ languageCode: 'en', name: 'Large' }],
                            },
                        ],
                    },
                },
            );
            optionGroupId = createProductOptionGroup.id as string;
            const options = createProductOptionGroup.options as Array<{ id: string; name: string }>;
            const smallOption = options.find(o => o.name === 'Small')!;
            const largeOption = options.find(o => o.name === 'Large')!;

            await client.gql(
                `mutation ($productId: ID!, $optionGroupId: ID!) {
                    addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) { id }
                }`,
                { productId, optionGroupId },
            );

            // Create variants for every current combination (Small, Large) so nothing is missing yet.
            await client.gql(
                `mutation ($input: [CreateProductVariantInput!]!) {
                    createProductVariants(input: $input) { id }
                }`,
                {
                    input: [
                        {
                            productId,
                            translations: [{ languageCode: 'en', name: `${productName} Small` }],
                            sku: `e2e-gen-small-${unique}`,
                            optionIds: [smallOption.id],
                            prices: [{ currencyCode: 'USD', price: 1000 }],
                        },
                        {
                            productId,
                            translations: [{ languageCode: 'en', name: `${productName} Large` }],
                            sku: `e2e-gen-large-${unique}`,
                            optionIds: [largeOption.id],
                            prices: [{ currencyCode: 'USD', price: 1000 }],
                        },
                    ],
                },
            );

            // Add a new option value: this introduces a "Medium" combination with no variant yet.
            await client.gql(
                `mutation ($input: CreateProductOptionInput!) {
                    createProductOption(input: $input) { id }
                }`,
                {
                    input: {
                        productOptionGroupId: optionGroupId,
                        code: `medium-${unique}`,
                        translations: [{ languageCode: 'en', name: 'Medium' }],
                    },
                },
            );

            await page.goto(`/products/${productId}/variants?store=${DEFAULT_STORE_ID}`);

            // Open the generator dialog.
            const generateButton = page.getByTestId('generate-variants-btn');
            await expect(generateButton).toBeVisible({ timeout: 10_000 });
            await generateButton.click();

            const dialog = page.getByRole('dialog');
            await expect(dialog).toBeVisible();

            // Small and Large already exist: two greyed-out "Exists" rows, none editable.
            await expect(dialog.getByTestId('variant-exists-label')).toHaveCount(2);
            // Only the missing Medium combination is offered as an editable row.
            await expect(dialog.getByTestId('missing-variant-row')).toHaveCount(1);
            const skuInput = dialog.getByTestId('variant-sku-input');
            await expect(skuInput).toHaveCount(1);

            const mediumSku = `e2e-gen-medium-${unique}`;
            await skuInput.fill(mediumSku);

            // Explicit review-then-confirm: only after clicking create does the mutation fire.
            await Promise.all([
                page.waitForResponse(
                    resp =>
                        resp.url().includes('/admin-api') &&
                        resp.request().postData()?.includes('CreateProductVariants') === true &&
                        resp.status() === 200,
                ),
                dialog.getByTestId('create-missing-variants-btn').click(),
            ]);

            // The dialog closes and the new variant appears in the manage-variants table.
            await expect(page.getByTestId('create-missing-variants-btn')).toBeHidden();
            await expect(page.getByRole('cell', { name: mediumSku })).toBeVisible({ timeout: 10_000 });
            await expect(page.getByRole('cell', { name: `${productName} Medium` })).toBeVisible();
        } finally {
            await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, {
                id: productId,
            });
            if (optionGroupId) {
                await client.gql(
                    `mutation ($id: ID!) { deleteProductOptionGroup(id: $id, force: true) { result } }`,
                    { id: optionGroupId },
                );
            }
        }
    });
    test('adds a second variant to a product that has no option groups', async ({ page }) => {
        // https://github.com/vendurehq/vendure/issues/5325
        const client = new VendureAdminClient(page);
        await client.login();
        const unique = Date.now();

        const { createProduct } = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: `E2E Optionless ${unique}`,
                            slug: `e2e-optionless-${unique}`,
                            description: '',
                        },
                    ],
                },
            },
        );
        const productId = createProduct.id as string;
        const firstSku = `e2e-optionless-first-${unique}`;
        const secondSku = `e2e-optionless-second-${unique}`;

        try {
            await createVariantEditorVariant(client, productId, `First ${unique}`, firstSku, []);

            await page.goto(`/products/${productId}/variants?store=${DEFAULT_STORE_ID}`);
            await expect(page.getByRole('cell', { name: firstSku })).toBeVisible({ timeout: 10_000 });

            await page.getByRole('button', { name: 'Add variant' }).click();
            const dialog = page.getByRole('dialog');
            await expect(dialog.getByRole('button', { name: 'Create variant' })).toBeVisible();
            // No option groups, so the dialog does not render the option selects at all.
            await expect(dialog.getByText('Product options')).toHaveCount(0);

            await dialog.getByLabel('Name', { exact: true }).fill(`Second ${unique}`);
            await dialog.getByLabel('SKU', { exact: true }).fill(secondSku);
            await Promise.all([
                page.waitForResponse(
                    resp =>
                        resp.url().includes('/admin-api') &&
                        resp.request().postData()?.includes('CreateProductVariants') === true &&
                        resp.status() === 200,
                ),
                dialog.getByRole('button', { name: 'Create variant' }).click(),
            ]);

            // Both variants are now listed.
            await expect(page.getByRole('cell', { name: secondSku })).toBeVisible({ timeout: 10_000 });
            await expect(page.getByRole('cell', { name: firstSku })).toBeVisible();

            // Adding a third variant starts from an empty form, not the second variant's values.
            await page.getByRole('button', { name: 'Add variant' }).click();
            await expect(dialog).toBeVisible();
            await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('');
            await expect(dialog.getByLabel('SKU', { exact: true })).toHaveValue('');
        } finally {
            await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, {
                id: productId,
            });
        }
    });

    // #5325 — the Add variant dialog stays on the page while the product has no option groups,
    // so it must pick up a group added afterwards without a page reload.
    test('Add variant dialog shows an option group added on the same page visit', async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const unique = Date.now();
        const groupName = `Size ${unique}`;
        const newSku = `e2e-late-group-new-${unique}`;

        const { createProduct } = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: `E2E Late Group ${unique}`,
                            slug: `e2e-late-group-${unique}`,
                            description: '',
                        },
                    ],
                },
            },
        );
        const productId = createProduct.id as string;

        try {
            const firstSku = `e2e-late-group-first-${unique}`;
            await createVariantEditorVariant(client, productId, `First ${unique}`, firstSku, []);

            await page.goto(`/products/${productId}/variants?store=${DEFAULT_STORE_ID}`);
            await expect(page.getByRole('cell', { name: firstSku })).toBeVisible({ timeout: 10_000 });

            await page.getByRole('button', { name: 'Add option group' }).click();
            const groupDialog = page.getByRole('dialog');
            await page.getByRole('tab', { name: 'Create new' }).click();
            await page.getByPlaceholder('e.g. Size').fill(groupName);
            const optionInput = page.getByPlaceholder('Enter value and press Enter');
            await optionInput.fill('Small');
            await optionInput.press('Enter');
            await expect(groupDialog.locator('[data-slot="chip"]', { hasText: 'Small' })).toBeVisible();
            await page.getByRole('button', { name: 'Save option group' }).click();
            await expect(groupDialog).toBeHidden({ timeout: 10_000 });
            await expect(page.getByRole('columnheader', { name: groupName })).toBeVisible({
                timeout: 10_000,
            });

            await page.getByRole('button', { name: 'Add variant' }).click();
            const dialog = page.getByRole('dialog');
            await expect(dialog.getByText('Product options')).toBeVisible({ timeout: 10_000 });
            await dialog.getByRole('combobox').click();
            await page.getByRole('option', { name: 'Small' }).click();
            await dialog.getByLabel('SKU', { exact: true }).fill(newSku);
            await dialog.getByRole('button', { name: 'Create variant' }).click();

            await expect(page.getByRole('cell', { name: newSku })).toBeVisible({ timeout: 10_000 });
        } finally {
            const { product } = await client.gql(
                `query ($id: ID!) { product(id: $id) { optionGroups { id } } }`,
                { id: productId },
            );
            await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, {
                id: productId,
            });
            for (const group of product.optionGroups as Array<{ id: string }>) {
                await client.gql(
                    `mutation ($id: ID!) { deleteProductOptionGroup(id: $id, force: true) { result } }`,
                    { id: group.id },
                );
            }
        }
    });

    // #5325 — an option picked before its group is removed on the same page visit must not
    // be sent when the dialog is opened again.
    test('Add variant dialog starts empty after an option group is removed on the same page visit', async ({
        page,
    }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const unique = Date.now();
        const { productId, optionGroupId, smallOptionId } = await createVariantEditorProduct(client, unique);
        const smallSku = `e2e-removed-group-small-${unique}`;
        const newSku = `e2e-removed-group-new-${unique}`;

        try {
            await createVariantEditorVariant(client, productId, `Small ${unique}`, smallSku, [smallOptionId]);

            await page.goto(`/products/${productId}/variants?store=${DEFAULT_STORE_ID}`);
            await expect(page.getByRole('cell', { name: smallSku })).toBeVisible({ timeout: 10_000 });

            await page.getByRole('button', { name: 'Add variant' }).click();
            const dialog = page.getByRole('dialog', { name: 'Add product variant' });
            await expect(dialog.getByText('Product options')).toBeVisible({ timeout: 10_000 });
            await dialog.getByRole('combobox').click();
            await page.getByRole('option', { name: 'Large' }).click();
            await dialog.getByRole('button', { name: 'Close' }).click();
            await expect(dialog).toBeHidden();

            // The first trash button on the page is the Size group's remove control.
            await page.locator('button:has([class*="lucide-trash"])').first().click();
            await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Continue' }).click();
            await page
                .locator('[role="alertdialog"]')
                .filter({ hasText: 'Force remove option group' })
                .getByRole('button', { name: 'Force remove' })
                .click();
            await expect(page.getByText('No option groups defined yet')).toBeVisible({ timeout: 10_000 });

            await page.getByRole('button', { name: 'Add variant' }).click();
            await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('');
            await dialog.getByLabel('Name', { exact: true }).fill(`New ${unique}`);
            await dialog.getByLabel('SKU', { exact: true }).fill(newSku);
            await dialog.getByRole('button', { name: 'Create variant' }).click();

            await expect(page.getByRole('cell', { name: newSku })).toBeVisible({ timeout: 10_000 });
        } finally {
            await cleanupVariantEditorProduct(client, productId, optionGroupId);
        }
    });
});

// OSS-567 — the changed-fields-only update behaviour is framework-wide, not just
// the variant page. Editing only the (translated) product name must send just
// `id` + `translations`, leaving replace-semantics fields (facetValueIds, assetIds,
// enabled) untouched so they can't clobber a concurrent edit.
test.describe('product update sends only changed fields (OSS-567)', () => {
    test.describe.configure({ mode: 'serial' });

    let productId: string;
    let facetValueIdA: string;
    let facetValueIdB: string;

    // Create a dedicated product instead of editing a seed product: these tests rename and save,
    // and mutating shared seed data (e.g. the "Laptop" product) pollutes other specs that assert on
    // it — notably translation-placeholders, which expects the Laptop name to stay "Laptop". Seed it
    // with a non-empty `facetValueIds` so the assertions prove the unchanged non-empty replace-array
    // is *omitted* (not merely that an empty one is).
    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        const { facetValues } = await client.gql(
            `query { facetValues(options: { take: 2 }) { items { id } } }`,
        );
        facetValueIdA = facetValues.items[0].id as string;
        facetValueIdB = facetValues.items[1].id as string;
        const { createProduct } = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    facetValueIds: [facetValueIdA],
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'OSS567 Product',
                            slug: `oss567-product-${Date.now()}`,
                            description: '',
                        },
                    ],
                },
            },
        );
        productId = createProduct.id;
        await page.close();
    });

    test('editing only the name submits just id + translations', async ({ page }) => {
        await page.goto(`/products/${productId}`);

        const nameField = page
            .getByRole('main')
            .locator('[data-slot="field"]')
            .filter({
                has: page.locator('[data-slot="field-label"]').getByText('Product name', { exact: true }),
            })
            .getByRole('textbox');
        await expect(nameField).toBeVisible({ timeout: 10_000 });
        const newName = `OSS567 Product ${Date.now()}`;
        await nameField.fill(newName);

        const updateRequest = page.waitForRequest(
            req => req.method() === 'POST' && (req.postData() ?? '').includes('mutation UpdateProduct('),
            { timeout: 15_000 },
        );
        await page.getByRole('button', { name: 'Update' }).click();
        const input = (await updateRequest).postDataJSON()?.variables?.input;

        // The exhaustive key assertion already proves facetValueIds/assetIds/enabled are omitted.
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

    // The actual guarantee: a concurrent change to a field the user did NOT touch must survive the
    // save. Load the page (facetValueIds = [A]), change them to [B] out of band via the API, then
    // edit only the name in the UI and save. Because facetValueIds is omitted from the payload, the
    // out-of-band [B] is preserved rather than clobbered back to the page's stale [A].
    test('does not clobber a concurrent change to an untouched field', async ({ page }) => {
        await page.goto(`/products/${productId}`);
        const nameField = page
            .getByRole('main')
            .locator('[data-slot="field"]')
            .filter({
                has: page.locator('[data-slot="field-label"]').getByText('Product name', { exact: true }),
            })
            .getByRole('textbox');
        await expect(nameField).toBeVisible({ timeout: 10_000 });

        // Concurrent out-of-band edit to an untouched field. `page.request` is a bare HTTP call, so
        // it does not navigate away from the detail page the form was loaded from.
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($input: UpdateProductInput!) { updateProduct(input: $input) { id } }`, {
            input: { id: productId, facetValueIds: [facetValueIdB] },
        });

        // Edit only the name and save.
        await nameField.fill(`OSS567 Concurrent ${Date.now()}`);
        const updateRequest = page.waitForRequest(
            req => req.method() === 'POST' && (req.postData() ?? '').includes('mutation UpdateProduct('),
            { timeout: 15_000 },
        );
        await page.getByRole('button', { name: 'Update' }).click();
        await updateRequest;
        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /updated/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });

        // The out-of-band facet value survived — it was not overwritten by the page's stale value.
        const { product } = await client.gql(`query ($id: ID!) { product(id: $id) { facetValues { id } } }`, {
            id: productId,
        });
        const facetValueIds = (product.facetValues as Array<{ id: string }>).map(fv => fv.id);
        expect(facetValueIds).toEqual([facetValueIdB]);
    });

    test.afterAll(async ({ browser }) => {
        if (!productId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, {
            id: productId,
        });
        await page.close();
    });
});

// #5348 — shared option edits affect every product using the same group.
for (const productCount of [0, 1, 2]) {
    test(`shared option warning with ${productCount} assigned products`, async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const suffix = `${productCount}-${Date.now()}`;
        const products: string[] = [];
        let groupId: string | undefined;
        try {
            const group = await client.gql(
                `mutation ($input: CreateProductOptionGroupInput!) {
                    createProductOptionGroup(input: $input) { id options { id } }
                }`,
                {
                    input: {
                        code: `shared-warning-${suffix}`,
                        translations: [{ languageCode: 'en', name: `Shared Size ${suffix}` }],
                        options: [
                            {
                                code: `small-${suffix}`,
                                translations: [{ languageCode: 'en', name: 'Small' }],
                            },
                        ],
                    },
                },
            );
            groupId = group.createProductOptionGroup.id;
            const optionId = group.createProductOptionGroup.options[0].id;
            for (let i = 0; i < productCount; i++) {
                const product = await client.gql(
                    `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
                    {
                        input: {
                            translations: [
                                {
                                    languageCode: 'en',
                                    name: `Shared product ${suffix}-${i}`,
                                    slug: `shared-${suffix}-${i}`,
                                    description: '',
                                },
                            ],
                        },
                    },
                );
                const productId = product.createProduct.id;
                products.push(productId);
                await client.gql(
                    `mutation ($productId: ID!, $groupId: ID!) {
                        addOptionGroupToProduct(productId: $productId, optionGroupId: $groupId) { id }
                    }`,
                    { productId, groupId },
                );
            }
            const routes = [
                ...products.map(id => `/products/${id}`),
                `/option-groups/${groupId}`,
                `/option-groups/${groupId}/options/${optionId}`,
                `/option-groups/${groupId}/options/new`,
            ];
            for (const route of routes) {
                await page.goto(route);
                await expect(
                    page.getByRole('button', {
                        name: route.endsWith('/new') ? 'Create' : 'Update',
                        exact: true,
                    }),
                ).toBeVisible();
                const warning = page.getByText(
                    'This option group is shared across 2 products. Changes will affect all of them.',
                    { exact: true },
                );
                if (productCount > 1) {
                    await expect(warning).toBeVisible();
                } else {
                    await expect(page.getByText(/This option group is (shared|used)/)).toHaveCount(0);
                }
            }
        } finally {
            const cleanupErrors: unknown[] = [];
            for (const id of products) {
                try {
                    await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id });
                } catch (error) {
                    cleanupErrors.push(error);
                }
            }
            if (groupId) {
                try {
                    await client.gql(
                        `mutation ($id: ID!) { deleteProductOptionGroup(id: $id, force: true) { result } }`,
                        { id: groupId },
                    );
                } catch (error) {
                    cleanupErrors.push(error);
                }
            }
            expect.soft(cleanupErrors, 'Fixture cleanup failures').toEqual([]);
        }
    });
}

// v4 Stores redesign: the Product "Stores" block lists Stores and lets admins list, pause and resume
test.describe('Stores block on the product detail page', () => {
    test('lists both seeded Stores in All Stores scope and supports list, pause, resume and unlist', async ({
        browser,
    }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const storeCode = `e2e-product-stores-${stamp}`;
        const name = `E2E Product Stores Block ${stamp}`;
        try {
            await fixtures.createStore(storeCode);
            const { productId } = await fixtures.createProduct(name);
            const email = await fixtures.createAdministratorWithRole(
                `e2e-product-stores-${stamp}`,
                ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await page.goto(`/products/${productId}`);
                await setDashboardScope(page, { kind: 'GLOBAL' });
                const block = page.getByTestId('product-stores-block');
                await expect(block).toBeVisible();

                const defaultRow = block.getByTestId('store-listing-row-default-store');
                const secondRow = block.getByTestId(`store-listing-row-${storeCode}`);
                await expect(defaultRow).toBeVisible();
                await expect(secondRow).toBeVisible();
                await expect(defaultRow).toContainText('Listed');
                await expect(secondRow).toContainText('Not listed');

                // List in second Store
                await secondRow.getByRole('button', { name: 'List', exact: true }).click();
                await expect(secondRow).toContainText('Listed');
                await saveScreenshot(page, 'b2-product-stores-block');

                // Pause in second Store
                await secondRow.getByRole('button', { name: 'Pause', exact: true }).click();
                await expect(secondRow).toContainText('Paused');

                // Resume in second Store
                await secondRow.getByRole('button', { name: 'Resume', exact: true }).click();
                await expect(secondRow).toContainText('Listed');

                // Unlist from second Store
                await secondRow.getByRole('button', { name: 'Unlist', exact: true }).click();
                await expect(secondRow).toContainText('Not listed');
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// v4 Stores redesign: only the owner, or a global admin, edits the base data of a Product
test.describe('read-only base data of a product', () => {
    test('shows the base data of a global product read-only to a Store admin', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const storeCode = `e2e-readonly-${stamp}`;
        const name = `E2E Global Product ${stamp}`;
        try {
            const storeId = await fixtures.createStore(storeCode);
            const { productId } = await fixtures.createProduct(name);
            await fixtures.gql(
                `mutation ($input: SetProductsStoreListingInput!) {
                    setProductsStoreListing(input: $input) { storeId }
                }`,
                { input: { productIds: [productId], storeIds: [storeId], status: 'LISTED' } },
            );
            const email = await fixtures.createAdministratorWithRole(
                `e2e-readonly-${stamp}`,
                ['ReadCatalog', 'UpdateCatalog'],
                { kind: 'STORE', storeId },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await page.goto(`/products/${productId}`);
                await expect(page.getByTestId('base-data-owner-notice')).toContainText('a global admin');
                const nameInput = page
                    .locator('[data-slot="field"]')
                    .filter({ hasText: 'Product name' })
                    .getByRole('textbox');
                await expect(nameInput).toHaveValue(name);
                await expect(nameInput).toBeDisabled();
                await expect(page.getByTestId('product-enabled-switch').getByRole('switch')).toBeDisabled();
                await saveScreenshot(page, 'b2a-readonly-base-data');
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// OSS-2003 — open the price editor on the variants of a product from the product page
test.describe('Edit prices from the product page', () => {
    const variantRows = (page: Page) =>
        page.locator('table tbody tr').filter({ has: page.locator('a[href*="/product-variants/"]') });
    const variantId = (row: Locator) =>
        row
            .locator('a[href*="/product-variants/"]')
            .getAttribute('href')
            .then(href => href?.split('/').pop());
    const editorSource = (page: Page) => new URL(page.url()).searchParams.get('source');

    test('opens the price editor on the selected variants', async ({ page }) => {
        await navigateToLaptopProduct(page);
        await expect(variantRows(page)).toHaveCount(4);
        const ids = [await variantId(variantRows(page).nth(0)), await variantId(variantRows(page).nth(2))];
        await variantRows(page).nth(0).getByRole('checkbox').click();
        await variantRows(page).nth(2).getByRole('checkbox').click();

        const bulk = page.getByRole('toolbar', { name: 'Bulk actions' });
        await expect(bulk.getByText('2 selected')).toBeVisible();
        await bulk.getByRole('button', { name: 'Actions', exact: true }).click();
        await saveScreenshot(page, 'oss-2003-edit-variant-prices-bulk-action');
        await page.getByRole('menuitem', { name: 'Edit prices' }).click();

        await expect(page).toHaveURL(/\/price-lists\/edit-prices\?/);
        expect(editorSource(page)?.replace('variants:', '').split(',').sort()).toEqual(ids.sort());
        await expect(page.getByTestId('price-editor')).toBeVisible();
        await expect(page.getByRole('rowheader')).toHaveCount(2);
    });

    test('opens the price editor on every variant of the product', async ({ page }) => {
        await navigateToLaptopProduct(page);
        const productId = new URL(page.url()).pathname.split('/').pop();
        await expect(variantRows(page)).toHaveCount(4);
        await saveScreenshot(page, 'oss-2003-edit-product-prices-button');
        await page.getByRole('link', { name: 'Edit prices' }).click();

        await expect(page).toHaveURL(/\/price-lists\/edit-prices\?/);
        expect(editorSource(page)).toBe(`products:${productId}`);
        await expect(page.getByTestId('price-editor')).toBeVisible();
        await expect(page.getByRole('rowheader')).toHaveCount(4);
    });

    // OSS-2003 (review of vendure#6473) — a narrow table hides the button, the bulk action stays
    test('keeps only the bulk action in a variants table narrower than 36rem', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await navigateToLaptopProduct(page);
        await expect(variantRows(page)).toHaveCount(4);
        await expect(page.getByRole('link', { name: /Manage variants/i })).toBeVisible();
        // The button is still rendered, but has no room beside the other tools.
        const button = page.locator('a[href*="/price-lists/edit-prices"]');
        await expect(button).toHaveCount(1);
        await expect(button).toBeHidden();

        await variantRows(page).first().getByRole('checkbox').click();
        await page
            .getByRole('toolbar', { name: 'Bulk actions' })
            .getByRole('button', { name: 'Actions', exact: true })
            .click();
        await expect(page.getByRole('menuitem', { name: 'Edit prices' })).toBeVisible();
    });

    test('offers neither to a role that cannot change prices', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const email = await fixtures.createAdministratorWithRole(
                `e2e-no-price-edit-${Date.now()}`,
                ['ReadCatalog', 'UpdateProduct', 'ReadSettings', 'ReadStore'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await navigateToLaptopProduct(page);
                await expect(page.getByRole('link', { name: /Manage variants/i })).toBeVisible();
                await expect(page.getByRole('link', { name: 'Edit prices' })).toHaveCount(0);

                await variantRows(page).first().getByRole('checkbox').click();
                await page
                    .getByRole('toolbar', { name: 'Bulk actions' })
                    .getByRole('button', { name: 'Actions', exact: true })
                    .click();
                await expect(page.getByRole('menuitem', { name: 'Edit facet values' })).toBeVisible();
                await expect(page.getByRole('menuitem', { name: 'Edit prices' })).toHaveCount(0);
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// OSS-2005 — each card with translated fields picks the language of the page, not of the whole Dashboard
test.describe('Language select of the translated cards', () => {
    test.describe.configure({ mode: 'serial' });

    const stamp = Date.now();
    const english = { name: `Lang Lamp ${stamp}`, slug: `lang-lamp-${stamp}`, seoTitle: 'Lamp SEO' };
    const german = { name: `Sprachlampe ${stamp}`, slug: `sprachlampe-${stamp}`, seoTitle: 'Lampe SEO' };
    let productId: string;
    let englishOnlyProductId: string;

    const languageSelects = (page: Page) => page.getByRole('main').getByTestId('page-language-select');
    const field = (page: Page, label: string) =>
        page
            .getByRole('main')
            .locator('[data-slot="field"]')
            .filter({ has: page.locator('[data-slot="field-label"]').getByText(label, { exact: true }) })
            .getByRole('textbox');

    async function pickLanguage(select: Locator, language: string) {
        await select.click();
        await select.page().getByRole('option', { name: language, exact: true }).click();
        await expect(select).toContainText(language);
    }

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        // German must be a language of the server and of the default Store's Market
        const { globalSettings } = await client.gql(`query { globalSettings { availableLanguages } }`);
        if (!globalSettings.availableLanguages.includes('de')) {
            await client.gql(
                `mutation ($input: UpdateGlobalSettingsInput!) { updateGlobalSettings(input: $input) { __typename } }`,
                { input: { availableLanguages: [...globalSettings.availableLanguages, 'de'] } },
            );
        }
        const { stores } = await client.gql(
            `query { stores(options: { sort: { id: ASC }, take: 1 }) { items { defaultMarket { id availableLanguageCodes } } } }`,
        );
        const market = stores.items[0].defaultMarket;
        if (!market.availableLanguageCodes.includes('de')) {
            await client.gql(`mutation ($input: UpdateMarketInput!) { updateMarket(input: $input) { id } }`, {
                input: { id: market.id, availableLanguageCodes: [...market.availableLanguageCodes, 'de'] },
            });
        }
        const { createProduct } = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    translations: [english, german].map(({ seoTitle, ...translation }, i) => ({
                        ...translation,
                        languageCode: i === 0 ? 'en' : 'de',
                        description: '',
                        customFields: { seoTitle },
                    })),
                },
            },
        );
        productId = createProduct.id;
        const { createProduct: englishOnly } = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: `Lang Light ${stamp}`,
                            slug: `lang-light-${stamp}`,
                            description: '',
                        },
                    ],
                },
            },
        );
        englishOnlyProductId = englishOnly.id;
        await page.close();
    });

    test.afterAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        for (const id of [productId, englishOnlyProductId]) {
            await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id });
        }
        await page.close();
    });

    test('edits German on the page while the rest of the Dashboard stays in English', async ({ page }) => {
        await page.goto(`/products/${productId}`);
        await expect(field(page, 'Product name')).toHaveValue(english.name, { timeout: 10_000 });
        // The main card and the custom fields card, whose localized fields sit on the SEO tab
        await expect(languageSelects(page)).toHaveCount(2);
        await expect(languageSelects(page).nth(0)).toContainText('English');
        await expect(languageSelects(page).nth(1)).toContainText('English');

        await pickLanguage(languageSelects(page).first(), 'German');
        await expect(page).toHaveURL(/[?&]lang=de\b/);
        await expect(field(page, 'Product name')).toHaveValue(german.name);
        await expect(languageSelects(page).nth(1)).toContainText('German');
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'SEO' }).click();
        await expect(field(page, 'SEO Title')).toHaveValue(german.seoTitle);
        await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
        await saveScreenshot(page, 'oss-2005-5-page-language-german', { fullPage: false });

        // The product list still shows the English name
        await page.goto('/products');
        await page.getByRole('textbox', { name: 'Search products...' }).fill(String(stamp));
        await expect(page.locator('table tbody tr').filter({ hasText: english.name })).toBeVisible();
        await expect(page.locator('table tbody tr').filter({ hasText: german.name })).toHaveCount(0);
    });

    test('opens a link with lang=de in German', async ({ page }) => {
        await page.goto(`/products/${productId}?lang=de`);
        await expect(field(page, 'Product name')).toHaveValue(german.name, { timeout: 10_000 });
        await expect(languageSelects(page).nth(0)).toContainText('German');
        await expect(languageSelects(page).nth(1)).toContainText('German');
    });

    test('keeps unsaved edits of each language and shows the slug of the picked language', async ({
        page,
    }) => {
        await page.goto(`/products/${productId}`);
        await expect(field(page, 'Product name')).toHaveValue(english.name, { timeout: 10_000 });
        await expect(field(page, 'Slug')).toHaveValue(english.slug);
        await field(page, 'Product name').fill(`${english.name} edited`);

        // The select of the custom fields card changes the main card too
        await pickLanguage(languageSelects(page).nth(1), 'German');
        await expect(languageSelects(page).nth(0)).toContainText('German');
        await expect(field(page, 'Product name')).toHaveValue(german.name);
        await expect(field(page, 'Slug')).toHaveValue(german.slug);
        await field(page, 'Product name').fill(`${german.name} bearbeitet`);

        await pickLanguage(languageSelects(page).first(), 'English');
        await expect(field(page, 'Product name')).toHaveValue(`${english.name} edited`);
        await expect(field(page, 'Slug')).toHaveValue(english.slug);

        await page.getByRole('button', { name: 'Update', exact: true }).click();
        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /updated/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });
        const client = new VendureAdminClient(page);
        await client.login();
        const { product } = await client.gql(
            `query ($id: ID!) { product(id: $id) { translations { languageCode name slug } } }`,
            { id: productId },
        );
        const byLanguage = Object.fromEntries(
            product.translations.map((t: { languageCode: string; name: string; slug: string }) => [
                t.languageCode,
                t,
            ]),
        );
        expect(byLanguage.en).toMatchObject({ name: `${english.name} edited`, slug: english.slug });
        expect(byLanguage.de).toMatchObject({ name: `${german.name} bearbeitet`, slug: german.slug });
    });

    test('generates the slug of a new translation from its name in the picked language', async ({ page }) => {
        await page.goto(`/products/${englishOnlyProductId}`);
        await expect(field(page, 'Slug')).toHaveValue(`lang-light-${stamp}`, { timeout: 10_000 });
        await pickLanguage(languageSelects(page).first(), 'German');
        await expect(field(page, 'Slug')).toHaveValue('');
        await field(page, 'Product name').fill(`Leuchte ${stamp}`);
        await expect(field(page, 'Slug')).toHaveValue(`leuchte-${stamp}`, { timeout: 10_000 });

        await pickLanguage(languageSelects(page).first(), 'English');
        await expect(field(page, 'Slug')).toHaveValue(`lang-light-${stamp}`);
    });
});

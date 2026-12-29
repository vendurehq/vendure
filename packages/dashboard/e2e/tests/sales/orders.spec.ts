import { type Locator, type Page, type Response, expect, test } from '@playwright/test';

import { DEFAULT_STORE_ID, DEFAULT_STORE_SALES_CHANNEL_TOKEN, VENDURE_PORT } from '../../constants.js';
import { E2E_KIT } from '../../fixtures/kit-strategy.js';
import { PRICING_TEST_SKUS } from '../../fixtures/pricing-test-skus.js';
import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { createBackToListSuite } from '../../utils/back-to-list-suite.js';
import { closePopup, expectPopupClosed } from '../../utils/base-ui-popups.js';
import { withOwnSession } from '../../utils/own-session.js';
import { expectNoOverlap, serveSettingsStore, type SettingsStore } from '../../utils/saved-views.js';
import { ScopeFixtures, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import {
    addStoreFilter,
    openNewStoreFilter,
    removeStoreFilter,
    storeFilterChip,
} from '../../utils/store-filter.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

/**
 * Resolves with the response of the named mutation. Start it before the action: a wait that starts
 * after the click misses a response that came back first, and then waits for the test's timeout.
 */
function mutationResponse(page: Page, name: string) {
    return page.waitForResponse(
        resp =>
            resp.url().includes('/admin-api') &&
            resp.status() === 200 &&
            (resp.request().postData() ?? '').includes(`mutation ${name}(`),
    );
}

// The route of an order redirects to the page of the draft
createBackToListSuite({
    title: 'Orders',
    path: '/orders',
    searchPlaceholder: 'Search orders...',
    query: 'GetOrders',
    search: { sort: 'code', filters: JSON.stringify([{ id: 'state', value: ['Draft'] }]) },
    detailPath: /\/orders\/draft\/[^/]+$/,
    permissions: ['ReadOrder', 'ReadCustomer'],
    hasStoreFilter: true,
    create: async (fixtures, customerId) => {
        const { createDraftOrder } = await fixtures.gql(
            `mutation { createDraftOrder { id } }`,
            undefined,
            DEFAULT_STORE_SALES_CHANNEL_TOKEN,
        );
        await fixtures.gql(
            `mutation ($orderId: ID!, $customerId: ID!) {
                setCustomerForDraftOrder(orderId: $orderId, customerId: $customerId) { __typename }
            }`,
            { orderId: createDraftOrder.id, customerId },
            DEFAULT_STORE_SALES_CHANNEL_TOKEN,
        );
        return createDraftOrder.id;
    },
    remove: (fixtures, id) =>
        fixtures.gql(
            `mutation ($id: ID!) { deleteDraftOrder(orderId: $id) { result } }`,
            { id },
            DEFAULT_STORE_SALES_CHANNEL_TOKEN,
        ),
});

// Orders use a multi-step draft flow rather than a single CRUD form.
// Each action (set customer, add line, set address, set shipping) is an
// individual mutation — there's no "Create" button. The "Complete draft"
// button finalizes the order once all requirements are met.

test.describe('Orders', () => {
    test.describe.configure({ mode: 'serial' });

    const listPage = (page: Page, path = '/orders') =>
        new BaseListPage(page, {
            path,
            title: 'Orders',
            newButtonLabel: 'Draft order',
            newButtonRole: 'button',
        });

    /** The orders of the default Store. "Draft order" creates the order in it, without asking for a Store. */
    const defaultStoreListPage = (page: Page) => listPage(page, `/orders?store=${DEFAULT_STORE_ID}`);

    test('should display the orders list page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
    });

    // #2850 — order list can show the customer's email address
    test('should show the customer email address column in the orders list', async ({ page }) => {
        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        const orderId = await createPaidOrder(client);
        const { order } = await client.gql(
            `query ($id: ID!) { order(id: $id) { code customer { emailAddress } } }`,
            { id: orderId },
        );

        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();

        // Hiding the Customer column must not stop the email column from getting its data.
        await lp.openColumnSettings();
        await page.getByRole('menuitemcheckbox', { name: /^customer$/i }).click();
        await page.getByRole('menuitemcheckbox', { name: /customer email/i }).click();
        await page.keyboard.press('Escape');

        await expect(lp.dataTable.locator('thead th').filter({ hasText: /^customer$/i })).toBeHidden();
        await expect(lp.dataTable.locator('thead th').filter({ hasText: 'Customer email' })).toHaveText(
            'Customer email',
        );
        const orderRow = lp.getRows().filter({ hasText: order.code });
        await expect(orderRow).toContainText(order.customer.emailAddress);

        // Column settings are saved per user, so restore them for the other tests.
        await lp.openColumnSettings();
        await page.getByRole('menuitem', { name: 'Reset' }).click();
    });

    // #4748 — enum columns (e.g. Order.type / OrderType) must be offered in the
    // "Add filter" menu, render a working enum filter input (not an empty dialog),
    // and actually filter server-side (core maps every enum column to StringOperators,
    // so `eq` is valid — this is the same path a custom-entity enum field uses).
    test('should allow filtering the orders list by the enum "type" column', async ({ page }) => {
        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        await createPaidOrder(client); // a Regular-type order so the list is non-empty

        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.expectRowCountGreaterThan(0);

        await lp.openAddFilterMenu();

        // On master the enum column is not filterable, so it never appears here.
        const typeFilterItem = page.getByRole('menuitem', { name: /^type$/i });
        await expect(typeFilterItem).toBeVisible();
        await typeFilterItem.click();

        // The dialog renders the enum filter pre-populated with the first OrderType
        // value — not the empty dialog you got from enabling the filter alone.
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText('Regular')).toBeVisible();

        // Applying must send `type: { eq: "Regular" }` as a server-side filter — proving
        // the enum filter is wired through, not silently dropped on the client.
        const filteredRequest = page.waitForRequest(
            req =>
                req.url().includes('/admin-api') &&
                req.method() === 'POST' &&
                (req.postData() ?? '').replace(/\s/g, '').includes('"type":{"eq":"Regular"}'),
        );
        await dialog.getByRole('button', { name: /Apply filter/i }).click();
        await expect(dialog).toBeHidden();
        await filteredRequest;
        // The Regular order survives the matching filter, and an active filter badge appears.
        await lp.expectRowCountGreaterThan(0);
        const filterBadge = page
            .getByRole('button')
            .filter({ hasText: 'type' })
            .filter({ hasText: 'Regular' });
        await expect(filterBadge).toBeVisible();
        await expect(page.getByText(/An error occurred:/i)).toHaveCount(0);

        // Negative case: switch the filter to an OrderType no order has (Seller/Aggregate
        // only exist in multi-vendor setups). If the filter is genuinely applied
        // server-side the list empties; if it were accepted-and-ignored the Regular order
        // would wrongly remain. This is what the old `rowCount > 0` assertion couldn't catch.
        await filterBadge.click();
        const editDialog = page.getByRole('dialog');
        await expect(editDialog).toBeVisible();
        // Second combobox is the value select (the first is the operator select).
        await editDialog.getByRole('combobox').nth(1).click();
        await page.getByRole('option', { name: 'Aggregate', exact: true }).click();
        await editDialog.getByRole('button', { name: /Apply filter/i }).click();
        await expect(editDialog).toBeHidden();
        await expect(lp.dataTable.getByText('No results')).toBeVisible();
        await expect(page.getByText(/An error occurred:/i)).toHaveCount(0);
    });

    test('should show "Draft order" button', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await expect(lp.newButton).toBeVisible();
    });

    test('should create, configure, and complete a draft order', async ({ page }) => {
        test.setTimeout(60_000); // Draft order flow involves multiple mutations

        // Step 1: Create a draft order from the list page
        const lp = defaultStoreListPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.newButton.click();
        await expect(page).toHaveURL(/\/orders\/draft\//, { timeout: 10_000 });

        // Step 2: Set a customer — CustomerSelector uses Command/Popover
        await page.getByRole('button', { name: /Select customer/i }).click();
        await page.getByPlaceholder('Search customers...').fill('hayden');
        // The list shows recent customers until the search results arrive, so pick by name.
        const haydenOption = page.getByRole('option').filter({ hasText: /hayden/i });
        await expect(haydenOption.first()).toBeVisible({ timeout: 5_000 });
        const setCustomer = mutationResponse(page, 'SetCustomerForDraftOrder');
        await haydenOption.first().click();
        await setCustomer;

        // Step 3: Add a product variant — ProductVariantSelector uses Command/Popover
        // The button has role="combobox" but no aria-label, so we match by role + text content
        const addItemButton = page.locator('[role="combobox"]').filter({ hasText: 'Add item to order' });
        await addItemButton.scrollIntoViewIfNeeded();
        await addItemButton.click();
        await page.getByPlaceholder('Add item to order...').fill('laptop');
        await expect(page.getByRole('option').first()).toBeVisible({ timeout: 5_000 });
        const addItem = mutationResponse(page, 'AddItemToDraftOrder');
        await page.getByRole('option').first().click();
        await addItem;

        // Step 4: Set shipping address — CustomerAddressSelector lists saved addresses as radio choice cards in a Popover
        // There are two "Select address" buttons (shipping + billing); target the first one
        await page
            .getByRole('button', { name: /Select address/i })
            .first()
            .click();
        // Click the first saved address
        const setAddress = mutationResponse(page, 'SetDraftOrderShippingAddress');
        await page.locator('[data-slot="popover-content"]').getByRole('radio').first().click();
        await setAddress;

        // Step 5: Select a shipping method — inline cards (not a popover)
        // Shipping methods appear after address is set; wait for them
        // Use exact text match to avoid ambiguity with the outer wrapper card
        const shippingLabel = page.getByText('Standard Shipping', { exact: true });
        await shippingLabel.scrollIntoViewIfNeeded();
        await expect(shippingLabel).toBeVisible({ timeout: 5_000 });
        const setShippingMethod = mutationResponse(page, 'SetDraftOrderShippingMethod');
        await shippingLabel.click();
        await setShippingMethod;

        // Step 6: Complete the draft order
        const completeDraftButton = page.getByRole('button', { name: /Complete draft/i });
        await completeDraftButton.scrollIntoViewIfNeeded();
        await expect(completeDraftButton).toBeEnabled({ timeout: 5_000 });
        await completeDraftButton.click();
        // After completion, navigates to the regular order detail page
        await expect(page).toHaveURL(/\/orders\/[^/]+$/, { timeout: 10_000 });
        await expect(page).not.toHaveURL(/\/draft\//);
    });

    // #5696 — a relation custom field must be sent by its input name when adjusting a draft order line
    test('should adjust a draft order line quantity when the line has a relation custom field', async ({
        page,
    }) => {
        test.setTimeout(60_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        const { createDraftOrder } = await client.gql(`mutation { createDraftOrder { id } }`);
        const orderId: string = createDraftOrder.id;
        const { productVariants } = await client.gql(
            `query { productVariants(options: { take: 1 }) { items { id } } }`,
        );
        const { customers } = await client.gql(`query { customers(options: { take: 1 }) { items { id } } }`);
        const customerId: string = customers.items[0].id;
        await client.gql(
            `
            mutation ($orderId: ID!, $variantId: ID!, $customerId: ID!) {
                addItemToDraftOrder(orderId: $orderId, input: {
                    productVariantId: $variantId, quantity: 1, customFields: { giftFromId: $customerId }
                }) { ... on Order { id } ... on ErrorResult { errorCode message } }
            }
        `,
            { orderId, variantId: productVariants.items[0].id, customerId },
        );

        await page.goto(`/orders/draft/${orderId}`);
        const quantityInput = page.getByTestId('order-line-quantity').first();
        await expect(quantityInput).toBeVisible({ timeout: 10_000 });

        const adjustResponse = page.waitForResponse(
            resp => resp.request().postData()?.includes('mutation AdjustDraftOrderLine(') ?? false,
        );
        await quantityInput.fill('2');
        await quantityInput.press('Enter');

        const body = await (await adjustResponse).json();
        expect(body.errors).toBeUndefined();
        expect(body.data.adjustDraftOrderLine.__typename).toBe('Order');

        // The relation must survive the quantity change rather than being cleared
        const { order } = await client.gql(
            `query ($id: ID!) { order(id: $id) { lines { quantity customFields { giftFrom { id } } } } }`,
            { id: orderId },
        );
        expect(order.lines[0].quantity).toBe(2);
        expect(order.lines[0].customFields.giftFrom?.id).toBe(customerId);
    });

    // #5253 — eligible shipping methods must refresh after a line is added, without
    // a page reload.
    test('should refresh eligible shipping methods after adding a line to an existing draft order', async ({
        page,
    }) => {
        test.setTimeout(60_000); // Draft order flow involves multiple mutations

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        const { countries } = await client.gql(
            `query { countries(options: { take: 1 }) { items { code } } }`,
        );
        const customerSuffix = Date.now();
        const customerName = `Shipping Refresh ${customerSuffix}`;
        const { createCustomer } = await client.gql(
            `mutation ($input: CreateCustomerInput!) {
                createCustomer(input: $input) {
                    ... on Customer { id }
                    ... on ErrorResult { errorCode message }
                }
            }`,
            {
                input: {
                    firstName: 'Shipping',
                    lastName: `Refresh ${customerSuffix}`,
                    emailAddress: `shipping.refresh.${customerSuffix}@test.com`,
                },
            },
        );
        await client.gql(
            `mutation ($customerId: ID!, $input: CreateAddressInput!) {
                createCustomerAddress(customerId: $customerId, input: $input) { id }
            }`,
            {
                customerId: createCustomer.id,
                input: {
                    fullName: customerName,
                    streetLine1: '5253 Shipping Lane',
                    city: 'Testville',
                    postalCode: 'T3 5ST',
                    countryCode: countries.items[0].code,
                    defaultShippingAddress: true,
                },
            },
        );
        // Both seeded methods accept an empty order, so this test needs one that does
        // not. It is created and deleted here rather than reconfiguring a seeded method,
        // because spec files run in parallel against one shared server.
        const conditionalMethodName = `Minimum Order Shipping ${customerSuffix}`;
        const { createShippingMethod } = await client.gql(
            `mutation ($input: CreateShippingMethodInput!) {
                createShippingMethod(input: $input) { id }
            }`,
            {
                input: {
                    code: `minimum-order-shipping-${customerSuffix}`,
                    fulfillmentHandler: 'manual-fulfillment',
                    checker: {
                        code: 'default-shipping-eligibility-checker',
                        arguments: [{ name: 'orderMinimum', value: '1' }],
                    },
                    calculator: {
                        code: 'default-shipping-calculator',
                        arguments: [
                            { name: 'rate', value: '750' },
                            { name: 'taxRate', value: '0' },
                            { name: 'includesTax', value: 'auto' },
                        ],
                    },
                    translations: [{ languageCode: 'en', name: conditionalMethodName, description: '' }],
                },
            },
        );

        let draftCreated = false;
        try {
            const lp = defaultStoreListPage(page);
            await lp.goto();
            await lp.expectLoaded();
            await lp.newButton.click();
            await expect(page).toHaveURL(/\/orders\/draft\//, { timeout: 10_000 });
            draftCreated = true;

            // Set a customer with a default shipping address first — this
            // enables the eligible-shipping-methods query for the first time
            // (still a zero-line order).
            await page.getByRole('button', { name: /Select customer/i }).click();
            await page.getByPlaceholder('Search customers...').fill(String(customerSuffix));
            const customerOption = page.getByRole('option').filter({ hasText: customerName });
            await expect(customerOption).toBeVisible({ timeout: 5_000 });
            const eligibilityResponse = page.waitForResponse(
                response =>
                    response.url().includes('/admin-api') &&
                    response.status() === 200 &&
                    (response.request().postData() ?? '').includes('DraftOrderEligibleShippingMethods'),
            );
            await customerOption.click();
            await eligibilityResponse;
            await expect(page.getByText('Standard Shipping', { exact: true })).toBeVisible();
            await expect(page.getByText(conditionalMethodName, { exact: true })).toHaveCount(0);

            // Adding a product makes the minimum-order method eligible.
            const addItemButton = page.locator('[role="combobox"]').filter({ hasText: 'Add item to order' });
            await addItemButton.scrollIntoViewIfNeeded();
            await addItemButton.click();
            await page.getByPlaceholder('Add item to order...').fill('laptop');
            await expect(page.getByRole('option').first()).toBeVisible({ timeout: 5_000 });
            await page.getByRole('option').first().click();

            const shippingLabel = page.getByText(conditionalMethodName, { exact: true });
            await expect(shippingLabel).toBeVisible({ timeout: 10_000 });
            await expect(page.getByText('No shipping methods available')).toHaveCount(0);
        } finally {
            try {
                if (draftCreated) {
                    await deleteCurrentDraft(page);
                }
            } finally {
                await client.gql(`mutation ($id: ID!) { deleteShippingMethod(id: $id) { result message } }`, {
                    id: createShippingMethod.id,
                });
            }
        }
    });

    // #2649 — a shipping method whose calculator returns several priced options lets the
    // admin choose one of them on a draft order
    test('should set one of the options of a shipping method on a draft order', async ({ page }) => {
        test.setTimeout(60_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        const suffix = Date.now();
        const methodName = `Carrier Rates ${suffix}`;
        const { createShippingMethod } = await client.gql(
            `mutation ($input: CreateShippingMethodInput!) {
                createShippingMethod(input: $input) { id }
            }`,
            {
                input: {
                    code: `carrier-rates-${suffix}`,
                    fulfillmentHandler: 'manual-fulfillment',
                    checker: {
                        code: 'default-shipping-eligibility-checker',
                        arguments: [{ name: 'orderMinimum', value: '0' }],
                    },
                    calculator: { code: 'e2e-carrier-rates', arguments: [] },
                    translations: [{ languageCode: 'en', name: methodName, description: '' }],
                },
            },
        );
        const orderId = await createDraftOrderWithAddress(client);
        try {
            await page.goto(`/orders/draft/${orderId}`);
            await expect(page.getByText(methodName, { exact: true })).toBeVisible({ timeout: 10_000 });

            const nextDay = page.getByRole('radio', { name: /Next day/ });
            await expect(nextDay).not.toBeChecked();
            const setShippingResponse = page.waitForResponse(
                response =>
                    response.url().includes('/admin-api') &&
                    (response.request().postData() ?? '').includes('SetDraftOrderShippingMethod'),
            );
            await nextDay.click();
            await setShippingResponse;

            await expect(nextDay).toBeChecked();
            await expect(page.getByText(`${methodName}: Next day`)).toBeVisible();

            // Clicking the selected method's card must not reset the option to the cheapest one
            let shippingMutations = 0;
            page.on('request', request => {
                if ((request.postData() ?? '').includes('SetDraftOrderShippingMethod')) {
                    shippingMutations++;
                }
            });
            await page.getByText(methodName, { exact: true }).click();
            await page.waitForLoadState('networkidle');
            expect(shippingMutations).toBe(0);
            await expect(nextDay).toBeChecked();
            const { order } = await client.gql(
                `query ($id: ID!) {
                    order(id: $id) {
                        shippingLines {
                            priceWithTax
                            shippingOptionCode
                            shippingOptionName
                            shippingMethod { id }
                        }
                    }
                }`,
                { id: orderId },
            );
            expect(order.shippingLines).toEqual([
                {
                    priceWithTax: 4000,
                    shippingOptionCode: 'next-day',
                    shippingOptionName: 'Next day',
                    shippingMethod: { id: createShippingMethod.id },
                },
            ]);
        } finally {
            try {
                await client.gql(
                    `mutation ($orderId: ID!) { deleteDraftOrder(orderId: $orderId) { result } }`,
                    { orderId },
                );
            } finally {
                await client.gql(`mutation ($id: ID!) { deleteShippingMethod(id: $id) { result message } }`, {
                    id: createShippingMethod.id,
                });
            }
        }
    });

    test('should show the completed order in the list', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.expectRowCountGreaterThan(0);
    });

    // #4830 — toggling the State column must not crash the order list.
    // The list query only fetches visible columns; re-enabling State refetches,
    // but `placeholderData: keepPreviousData` first renders the previous rows
    // (which no longer carry `state`) into the State column. Pre-fix this threw
    // `Cannot read properties of undefined (reading 'toLowerCase')` in
    // OrderStateCell and tripped the router error boundary.
    test('should not crash when toggling the State column off and on', async ({ page }) => {
        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        await createPaidOrder(client);

        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.expectRowCountGreaterThan(0);

        const stateHeader = lp.dataTable.locator('thead th').filter({ hasText: 'State' });
        const stateToggle = page.getByRole('menuitemcheckbox', { name: /^state$/i });
        await expect(stateHeader).toBeVisible();

        // Hide State → the list refetches without the `state` field.
        await lp.openColumnSettings();
        await stateToggle.click();
        await page.keyboard.press('Escape');
        await expect(stateHeader).toBeHidden();

        // Re-enable State → triggers the stale-placeholder render that used to crash.
        await lp.openColumnSettings();
        await stateToggle.click();
        await page.keyboard.press('Escape');

        // No crash: a crashed boundary unmounts the table, so the header + rows
        // staying visible after the refetch is the real signal. The error-text
        // assertion is belt-and-suspenders.
        await expect(stateHeader).toBeVisible();
        await lp.expectRowCountGreaterThan(0);
        await expect(lp.getRows().first()).toBeVisible();
        await expect(page.getByText(/An error occurred:/i)).toHaveCount(0);
    });

    test('should create and delete a draft order', async ({ page }) => {
        // Create a new draft
        const lp = defaultStoreListPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.newButton.click();
        await expect(page).toHaveURL(/\/orders\/draft\//, { timeout: 10_000 });

        // Delete the draft without configuring it
        await deleteCurrentDraft(page);
        await expect(page.getByTestId('page-heading')).toBeVisible();
    });

    // selecting a customer on a draft order should populate the order's addresses
    // from the customer's default addresses (parity with the Angular admin-ui, see #3196)
    test('should populate default addresses when selecting a customer', async ({ page }) => {
        test.setTimeout(60_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();

        // Create a customer whose address is flagged as default shipping & billing.
        // The seeded e2e customers have addresses without default flags.
        const { createCustomer } = await client.gql(
            `mutation ($input: CreateCustomerInput!) {
                createCustomer(input: $input) {
                    ... on Customer { id }
                    ... on ErrorResult { errorCode message }
                }
            }`,
            {
                input: {
                    firstName: 'Daphne',
                    lastName: 'Defaults',
                    emailAddress: `daphne.defaults.${Date.now()}@test.com`,
                },
            },
        );
        await client.gql(
            `mutation ($customerId: ID!, $input: CreateAddressInput!) {
                createCustomerAddress(customerId: $customerId, input: $input) { id }
            }`,
            {
                customerId: createCustomer.id,
                input: {
                    fullName: 'Daphne Defaults',
                    streetLine1: '42 Default Lane',
                    city: 'Defaultville',
                    postalCode: 'D1 1AA',
                    countryCode: 'GB',
                    defaultShippingAddress: true,
                    defaultBillingAddress: true,
                },
            },
        );

        // Create a draft order and select the customer
        const lp = defaultStoreListPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.newButton.click();
        await expect(page).toHaveURL(/\/orders\/draft\//, { timeout: 10_000 });

        await page.getByRole('button', { name: /Select customer/i }).click();
        await page.getByPlaceholder('Search customers...').fill('daphne');
        // The customer list is debounced, so wait for the matching option
        // rather than clicking the first one (which may be from a stale list)
        const daphneOption = page.getByRole('option').filter({ hasText: 'Daphne Defaults' });
        await expect(daphneOption.first()).toBeVisible({ timeout: 5_000 });
        await daphneOption.first().click();

        // Both the shipping and billing address blocks should be populated
        // from the customer's default address
        await expect(page.getByText('42 Default Lane')).toHaveCount(2, { timeout: 10_000 });

        // Switching to a customer without default addresses should clear them again
        await page.getByRole('button', { name: /Select customer/i }).click();
        await page.getByPlaceholder('Search customers...').fill('hayden');
        const haydenOption = page.getByRole('option').filter({ hasText: /hayden/i });
        await expect(haydenOption.first()).toBeVisible({ timeout: 5_000 });
        await haydenOption.first().click();

        await expect(page.getByText('42 Default Lane')).toHaveCount(0, { timeout: 10_000 });
        // The manual address selectors should be offered again
        await expect(page.getByRole('button', { name: /Select address/i })).toHaveCount(2);
    });

    test('should not overwrite an order custom field which someone else changes on an open draft', async ({
        page,
    }) => {
        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        const lp = defaultStoreListPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.newButton.click();
        await expect(page).toHaveURL(/\/orders\/draft\//, { timeout: 10_000 });
        const orderId = new URL(page.url()).pathname.split('/').pop();
        const dp = new BaseDetailPage(page, {
            newPath: '/orders/draft/new',
            pathPrefix: '/orders/draft/',
            newTitle: 'Draft order',
        });
        await dp.fillInput('Packing Note', 'Use a small box');

        await client.gql(
            `mutation ($orderId: ID!, $input: UpdateOrderInput!) {
                setDraftOrderCustomFields(orderId: $orderId, input: $input) { id }
            }`,
            { orderId, input: { id: orderId, customFields: { invoiceNote: 'Send by post' } } },
        );
        await page.getByRole('button', { name: 'Set custom fields' }).click();
        await expect(page.getByText('Order custom fields updated')).toBeVisible();

        const { order } = await client.gql(
            `query ($id: ID!) { order(id: $id) { customFields { packingNote invoiceNote } } }`,
            { id: orderId },
        );
        expect(order.customFields).toEqual({ packingNote: 'Use a small box', invoiceNote: 'Send by post' });
        await expect(dp.formItem('Invoice Note').getByRole('textbox')).toHaveValue('Send by post');

        // A second save compares against the values that the first save loaded.
        await client.gql(
            `mutation ($orderId: ID!, $input: UpdateOrderInput!) {
                setDraftOrderCustomFields(orderId: $orderId, input: $input) { id }
            }`,
            { orderId, input: { id: orderId, customFields: { invoiceNote: 'Send by courier' } } },
        );
        await dp.fillInput('Packing Note', 'Use a large box');
        await page.getByRole('button', { name: 'Set custom fields' }).click();
        await expect
            .poll(
                async () =>
                    (
                        await client.gql(
                            `query ($id: ID!) { order(id: $id) { customFields { packingNote invoiceNote } } }`,
                            { id: orderId },
                        )
                    ).order.customFields,
            )
            .toEqual({ packingNote: 'Use a large box', invoiceNote: 'Send by courier' });
    });

    // #3439 — the custom fields of the customer's default address must be kept on the draft order
    test('should keep address custom fields when setting draft order addresses', async ({ page }) => {
        test.setTimeout(60_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();

        const { createCustomer } = await client.gql(
            `mutation ($input: CreateCustomerInput!) {
                createCustomer(input: $input) {
                    ... on Customer { id }
                    ... on ErrorResult { errorCode message }
                }
            }`,
            {
                input: {
                    firstName: 'Cora',
                    lastName: 'Customfields',
                    emailAddress: `cora.customfields.${Date.now()}@test.com`,
                },
            },
        );
        await client.gql(
            `mutation ($customerId: ID!, $input: CreateAddressInput!) {
                createCustomerAddress(customerId: $customerId, input: $input) { id }
            }`,
            {
                customerId: createCustomer.id,
                input: {
                    fullName: 'Cora Customfields',
                    streetLine1: '7 Custom Close',
                    city: 'Fieldton',
                    postalCode: 'C7 7CF',
                    countryCode: 'GB',
                    defaultShippingAddress: true,
                    defaultBillingAddress: true,
                    customFields: { deliveryNote: 'Leave at the side door' },
                },
            },
        );

        const lp = defaultStoreListPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.newButton.click();
        await expect(page).toHaveURL(/\/orders\/draft\//, { timeout: 10_000 });
        const orderId = page.url().split('/').pop();

        await page.getByRole('button', { name: /Select customer/i }).click();
        await page.getByPlaceholder('Search customers...').fill('cora');
        const coraOption = page.getByRole('option').filter({ hasText: 'Cora Customfields' });
        await expect(coraOption.first()).toBeVisible({ timeout: 5_000 });
        await coraOption.first().click();
        await expect(page.getByText('7 Custom Close')).toHaveCount(2, { timeout: 10_000 });

        const getOrderAddresses = async () => {
            const { order } = await client.gql(
                `query ($id: ID!) {
                    order(id: $id) {
                        shippingAddress { streetLine1 customFields { deliveryNote } }
                        billingAddress { streetLine1 customFields { deliveryNote } }
                    }
                }`,
                { id: orderId },
            );
            return order;
        };

        // The default addresses are copied with their custom fields
        await expect
            .poll(async () => (await getOrderAddresses()).billingAddress.customFields?.deliveryNote, {
                timeout: 10_000,
            })
            .toBe('Leave at the side door');
        expect((await getOrderAddresses()).shippingAddress.customFields?.deliveryNote).toBe(
            'Leave at the side door',
        );

        // Editing the shipping address keeps the custom field rather than clearing it
        await page
            .getByRole('button', { name: /Select address/i })
            .first()
            .click();
        await page.getByRole('tab', { name: /New address/i }).click();
        await page.getByLabel('Street Address').fill('8 Custom Close');
        await page.getByRole('button', { name: /^Okay$/ }).click();
        await expect
            .poll(async () => (await getOrderAddresses()).shippingAddress.streetLine1, { timeout: 10_000 })
            .toBe('8 Custom Close');
        expect((await getOrderAddresses()).shippingAddress.customFields?.deliveryNote).toBe(
            'Leave at the side door',
        );
    });

    // #4951 — parity with the Angular admin-ui: a draft order should allow creating a
    // new customer inline (not just selecting an existing one).
    test('should create a new customer inline on a draft order', async ({ page }) => {
        test.setTimeout(60_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();

        // Create a draft order
        const lp = defaultStoreListPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.newButton.click();
        await expect(page).toHaveURL(/\/orders\/draft\//, { timeout: 10_000 });

        // Open the customer selector (a tabbed popover) and switch to "Create new customer"
        await page.getByRole('button', { name: /Select customer/i }).click();
        const customerPopover = page.locator('[data-slot="popover-content"]');
        await expect(customerPopover).toBeVisible();
        await customerPopover.getByRole('tab', { name: /Create new customer/i }).click();

        const email = `inline.customer.${Date.now()}@test.com`;
        await customerPopover.getByLabel('First name').fill('Inline');
        await customerPopover.getByLabel('Last name').fill('Customer');
        await customerPopover.getByLabel('Email address').fill(email);
        await customerPopover.getByRole('button', { name: /Create customer/i }).click();

        // The mutation runs and the customer becomes set on the order: its name links to the customer
        await expect(page.getByRole('link', { name: /Inline Customer/i })).toBeVisible({
            timeout: 10_000,
        });
    });

    // #4951 — parity with the Angular admin-ui: a draft order should allow entering a
    // new, ad-hoc address inline (not just selecting from the customer's saved addresses).
    test('should enter a new shipping address inline on a draft order', async ({ page }) => {
        test.setTimeout(60_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();

        // Create a draft order with a customer already set
        const lp = defaultStoreListPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.newButton.click();
        await expect(page).toHaveURL(/\/orders\/draft\//, { timeout: 10_000 });

        await page.getByRole('button', { name: /Select customer/i }).click();
        const customerPopover = page.locator('[data-slot="popover-content"]');
        await customerPopover.getByPlaceholder('Search customers...').fill('hayden');
        const haydenOption = page.getByRole('option').filter({ hasText: /hayden/i });
        await expect(haydenOption.first()).toBeVisible({ timeout: 5_000 });
        await Promise.all([
            page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
            haydenOption.first().click(),
        ]);

        // Open the shipping address selector and switch to the "New address" tab
        await page
            .getByRole('button', { name: /Select address/i })
            .first()
            .click();
        // Scope to the address popover (identified by its "New address" tab) to avoid
        // matching the customer popover that may still be animating closed.
        const popover = page
            .locator('[data-slot="popover-content"]')
            .filter({ has: page.getByRole('tab', { name: /New address/i }) });
        await expect(popover).toBeVisible({ timeout: 5_000 });
        await popover.getByRole('tab', { name: /New address/i }).click();

        // Fill the inline address form
        await popover.getByLabel('Street Address').fill('99 Inline Road');
        await popover.getByLabel('City').fill('Inlineton');
        // Country is a Select — open and pick the first available country
        await popover.getByRole('combobox').click();
        await page.getByRole('option').first().click();
        // The new address is applied to the order
        await Promise.all([
            page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
            popover.getByRole('button', { name: /Okay/i }).click(),
        ]);
        await expect(page.getByText('99 Inline Road')).toBeVisible({ timeout: 10_000 });
    });

    // #3439 — picking one of the customer's saved addresses must keep its custom fields
    test('should keep address custom fields when selecting a saved customer address', async ({ page }) => {
        test.setTimeout(60_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();

        // The address is not a default, so it is only set when picked in the selector
        const { createCustomer } = await client.gql(
            `mutation ($input: CreateCustomerInput!) {
                createCustomer(input: $input) {
                    ... on Customer { id }
                    ... on ErrorResult { errorCode message }
                }
            }`,
            {
                input: {
                    firstName: 'Sasha',
                    lastName: 'Saved',
                    emailAddress: `sasha.saved.${Date.now()}@test.com`,
                },
            },
        );
        await client.gql(
            `mutation ($customerId: ID!, $input: CreateAddressInput!) {
                createCustomerAddress(customerId: $customerId, input: $input) { id }
            }`,
            {
                customerId: createCustomer.id,
                input: {
                    fullName: 'Sasha Saved',
                    streetLine1: '3 Saved Street',
                    city: 'Savedham',
                    postalCode: 'S3 3SS',
                    countryCode: 'GB',
                    customFields: { deliveryNote: 'Ring the bell twice' },
                },
            },
        );

        const lp = defaultStoreListPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.newButton.click();
        await expect(page).toHaveURL(/\/orders\/draft\//, { timeout: 10_000 });
        const orderId = page.url().split('/').pop();

        await page.getByRole('button', { name: /Select customer/i }).click();
        await page.getByPlaceholder('Search customers...').fill('sasha');
        const sashaOption = page.getByRole('option').filter({ hasText: 'Sasha Saved' });
        await expect(sashaOption.first()).toBeVisible({ timeout: 5_000 });
        await sashaOption.first().click();

        await page
            .getByRole('button', { name: /Select address/i })
            .first()
            .click();
        await page.getByText('3 Saved Street').click();

        await expect
            .poll(
                async () => {
                    const { order } = await client.gql(
                        `query ($id: ID!) {
                            order(id: $id) {
                                shippingAddress { streetLine1 customFields { deliveryNote } }
                            }
                        }`,
                        { id: orderId },
                    );
                    return order.shippingAddress;
                },
                { timeout: 10_000 },
            )
            .toEqual({
                streetLine1: '3 Saved Street',
                customFields: { deliveryNote: 'Ring the bell twice' },
            });
    });

    // #4393 — custom order history entry types should be displayed with key-value data
    test('should display custom order history entry types', async ({ page }) => {
        test.setTimeout(60_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        const orderId = await createPaidOrder(client);

        await client.gql(
            `mutation ($orderId: ID!, $message: String!) {
                addCustomOrderHistoryEntry(orderId: $orderId, message: $message) { id }
            }`,
            { orderId, message: 'Hello from a custom plugin' },
        );

        await page.goto(`/orders/${orderId}`);
        // Wait for the order detail page to load
        await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({ timeout: 10_000 });

        // Scroll down to the Order history section (CardTitle is a div, not a heading)
        const historyTitle = page.locator('[data-slot="card-title"]').filter({ hasText: 'Order history' });
        await historyTitle.scrollIntoViewIfNeeded();
        await expect(historyTitle).toBeVisible();

        // The fallback renderer displays the entry type as a humanised title
        // and renders the data as key-value pairs
        await expect(page.getByText('custom type')).toBeVisible({ timeout: 5_000 });
        await expect(page.getByText('message:')).toBeVisible();
        await expect(page.getByText('Hello from a custom plugin')).toBeVisible();
    });

    // #4391 — clicking Edit on address during order modification should not hide the address
    test('should keep address visible when editing during order modification', async ({ page }) => {
        test.setTimeout(60_000);

        const orderId = await createModifyingOrder(page);

        await page.goto(`/orders/${orderId}/modify`);
        await expect(page.getByRole('heading', { name: 'Modify order' })).toBeVisible({ timeout: 10_000 });

        // Verify the shipping address is displayed
        await expect(page.getByText('123 Main St')).toBeVisible();
        await expect(page.getByText('London')).toBeVisible();

        // Click the Edit button for the shipping address. Exact: the order line's
        // "Edit custom fields" button comes first in the page.
        const editButtons = page.getByRole('button', { name: 'Edit', exact: true });
        await editButtons.first().click();

        // The address should still be visible after clicking Edit
        await expect(page.getByText('123 Main St')).toBeVisible();
        await expect(page.getByText('London')).toBeVisible();

        // The address selector popover should auto-open
        await expect(page.locator('[data-slot="popover-content"]')).toBeVisible({ timeout: 5_000 });
        await expect(page.getByRole('tab', { name: 'Existing address' })).toBeVisible();
    });

    // Regression test for the customFields blocker: editing an address on the modify page
    // via the "New address" tab and clicking Preview should not produce a GraphQL variable
    // coercion error (UpdateOrderAddressInput has no customFields field).
    test('should update shipping address on modify page without GraphQL error', async ({ page }) => {
        test.setTimeout(60_000);

        const orderId = await createModifyingOrder(page);

        await page.goto(`/orders/${orderId}/modify`);
        await expect(page.getByRole('heading', { name: 'Modify order' })).toBeVisible({ timeout: 10_000 });

        // Click "Edit" on shipping address. Exact: the order line's "Edit custom fields"
        // button comes first in the page.
        const editButtons = page.getByRole('button', { name: 'Edit', exact: true });
        await editButtons.first().click();

        // The address selector popover opens — switch to the "New address" tab
        const popover = page.locator('[data-slot="popover-content"]');
        await expect(popover).toBeVisible({ timeout: 5_000 });
        await popover.getByRole('tab', { name: /New address/i }).click();

        // Fill in a new address
        await popover.getByLabel('Street Address').fill('456 Modified Ave');
        await popover.getByLabel('City').fill('Modifiedton');
        await popover.getByLabel('Postal Code').fill('99999');
        // Country — open and pick the first available
        await popover.getByRole('combobox').click();
        await page.getByRole('option').first().click();
        await popover.getByRole('button', { name: /Update address/i }).click();

        // The address should appear in the modification summary
        await expect(page.getByText('456 Modified Ave')).toBeVisible({ timeout: 10_000 });

        // Click Preview — this is where the customFields blocker used to cause a GraphQL error
        await page.getByRole('button', { name: /Preview/i }).click();

        // The preview dialog should open without an error toast
        await expect(page.getByRole('dialog')).toBeVisible({ timeout: 10_000 });
    });

    // #4393 — order modify page should show a "Recalculate shipping" checkbox
    test('should show recalculate shipping checkbox on modify page', async ({ page }) => {
        test.setTimeout(60_000);

        const orderId = await createModifyingOrder(page);

        await page.goto(`/orders/${orderId}/modify`);
        await expect(page.getByRole('heading', { name: 'Modify order' })).toBeVisible({ timeout: 10_000 });

        // Checkbox should be visible but disabled when no modifications made.
        // Base UI Checkbox separates the visual span[role="checkbox"] from the hidden
        // input[id], so getByRole('checkbox', { name }) can't resolve the label association.
        // Use the label text to find the containing element, then locate the checkbox within.
        const recalculateCheckbox = page.getByTestId('recalculate-shipping-field').getByRole('checkbox');
        await expect(recalculateCheckbox).toBeVisible({ timeout: 10_000 });
        await expect(recalculateCheckbox).toBeChecked();
        await expect(recalculateCheckbox).toBeDisabled();

        // Make a modification (change quantity) to enable the checkbox
        const quantityInput = page.getByTestId('order-line-quantity').first();
        await quantityInput.fill('2');
        // The quantity is only committed on Enter or blur
        await quantityInput.press('Enter');

        await expect(recalculateCheckbox).toBeEnabled();
        await expect(recalculateCheckbox).toBeChecked();

        // Should be togglable
        await recalculateCheckbox.click();
        await expect(recalculateCheckbox).not.toBeChecked();
        await recalculateCheckbox.click();
        await expect(recalculateCheckbox).toBeChecked();
    });

    // #5696 — a relation custom field must be sent by its input name when previewing a modification
    test('should preview a quantity change on a line with a relation custom field', async ({ page }) => {
        test.setTimeout(60_000);

        const orderId = await createModifyingOrder(page);

        await page.goto(`/orders/${orderId}/modify`);
        await expect(page.getByRole('heading', { name: 'Modify order' })).toBeVisible({ timeout: 10_000 });

        const quantityInput = page.getByTestId('order-line-quantity').first();
        await quantityInput.fill('2');
        await quantityInput.press('Enter');

        const previewResponse = page.waitForResponse(
            resp => resp.request().postData()?.includes('mutation ModifyOrder(') ?? false,
        );
        await page.getByRole('button', { name: /Preview/i }).click();

        const body = await (await previewResponse).json();
        expect(body.errors).toBeUndefined();
        expect(body.data.modifyOrder.__typename).toBe('Order');
    });

    // #5356 — when re-applying the promotions would change the discounts of a paid order, the
    // modification preview asks which discounts to keep
    test('should ask which discounts to keep when a modification would change them', async ({ page }) => {
        test.setTimeout(90_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        const { createPromotion } = await client.gql(`
            mutation {
                createPromotion(input: {
                    enabled: true
                    conditions: [{
                        code: "minimum_order_amount"
                        arguments: [{ name: "amount", value: "1" }, { name: "taxInclusive", value: "true" }]
                    }]
                    actions: [{ code: "order_percentage_discount", arguments: [{ name: "discount", value: "10" }] }]
                    translations: [{ languageCode: en, name: "E2E 10% off paid orders" }]
                }) { ... on Promotion { id } }
            }
        `);
        const promotionId = createPromotion.id as string;
        try {
            const orderId = await createModifyingOrder(page);
            // The Promotion stays enabled, but the modified order no longer meets its condition
            await client.gql(
                `
                mutation ($id: ID!) {
                    updatePromotion(input: {
                        id: $id
                        conditions: [{
                            code: "minimum_order_amount"
                            arguments: [{ name: "amount", value: "100000000" }, { name: "taxInclusive", value: "true" }]
                        }]
                    }) { ... on Promotion { id } }
                }
            `,
                { id: promotionId },
            );

            await page.goto(`/orders/${orderId}/modify`);
            await expect(page.getByRole('heading', { name: 'Modify order' })).toBeVisible({
                timeout: 10_000,
            });
            const quantityInput = page.getByTestId('order-line-quantity').first();
            await quantityInput.fill('2');
            await quantityInput.press('Enter');
            await page.getByRole('button', { name: /Preview/i }).click();

            const dialog = page.getByRole('dialog');
            const choice = dialog.getByTestId('promotion-freeze-choice');
            await expect(choice).toBeVisible({ timeout: 10_000 });
            await expect(choice.getByText('E2E 10% off paid orders')).toBeVisible();
            const confirmButton = dialog.getByRole('button', { name: 'Apply changes' });
            await expect(confirmButton).toBeDisabled();

            await choice.getByText('Keep the discounts the order was paid with').click();
            await expect(confirmButton).toBeEnabled();

            const confirmRequest = page.waitForRequest(
                req =>
                    (req.postData()?.includes('mutation ModifyOrder(') ?? false) &&
                    (req.postData()?.includes('"dryRun":false') ?? false),
            );
            await confirmButton.click();
            const body = JSON.parse((await confirmRequest).postData() ?? '{}');
            expect(body.variables.input.options.freezePromotions).toBe(true);
        } finally {
            await client.gql(`mutation ($id: ID!) { deletePromotion(id: $id) { result } }`, {
                id: promotionId,
            });
        }
    });

    test('should show the error and keep the preview open when confirming a modification fails', async ({
        page,
    }) => {
        test.setTimeout(60_000);

        const orderId = await confirmQuantityChangeAnsweredWith(page, {
            data: null,
            errors: [{ message: 'ERP unavailable' }],
        });

        await expect(page.getByText('Failed to modify order')).toBeVisible({ timeout: 5_000 });
        await expect(page.getByText('ERP unavailable')).toBeVisible();
        await expect(page.getByRole('dialog')).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`/orders/${orderId}/modify`));
    });

    test('should show the error and keep the preview open when confirming a modification returns an error result', async ({
        page,
    }) => {
        test.setTimeout(60_000);

        const orderId = await confirmQuantityChangeAnsweredWith(page, {
            data: {
                modifyOrder: {
                    __typename: 'NoChangesSpecifiedError',
                    errorCode: 'NO_CHANGES_SPECIFIED_ERROR',
                    message: 'No changes were specified',
                },
            },
        });

        await expect(page.getByText('Failed to modify order')).toBeVisible({ timeout: 5_000 });
        await expect(page.getByText('No changes were specified')).toBeVisible();
        await expect(page.getByRole('dialog')).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`/orders/${orderId}/modify`));
    });

    // #3389 — existing tax descriptions should be available when adding a surcharge
    test('should suggest existing tax descriptions when adding a surcharge', async ({ page }) => {
        test.setTimeout(60_000);

        const orderId = await createModifyingOrder(page);

        await page.goto(`/orders/${orderId}/modify`);
        await expect(page.getByRole('heading', { name: 'Modify order' })).toBeVisible({
            timeout: 10_000,
        });

        // The order's only tax line comes from the seeded 20% rate, which
        // e2e/fixtures/initial-data.ts names "Standard Tax" and the populator suffixes with
        // the zone. Hardcoded, so a wrong field mapping in the form can't go unnoticed.
        const seededTaxDescription = 'Standard Tax Europe';

        const surchargeBlock = page
            .locator('[data-slot="card"]')
            .filter({ has: page.getByText('Add surcharge', { exact: true }) });
        const taxDescriptionInput = surchargeBlock.getByRole('combobox', { name: 'Tax description' });
        const taxRateInput = surchargeBlock.getByRole('spinbutton', { name: 'Tax rate' });
        // The popup is portalled, so it sits outside the surcharge block.
        const suggestions = page.getByRole('listbox');
        const suggestion = (name: string) => suggestions.getByRole('option', { name, exact: true });

        const addSurcharge = async (description: string) => {
            await surchargeBlock.getByRole('textbox', { name: 'Description' }).fill(description);
            await surchargeBlock.getByRole('textbox', { name: 'Price' }).fill('10.00');
            await surchargeBlock.getByRole('button', { name: 'Add surcharge' }).click();
            await expect(page.getByText(description)).toBeVisible();
        };

        const addSurchargeButton = surchargeBlock.getByRole('button', { name: 'Add surcharge' });
        await surchargeBlock.getByRole('textbox', { name: 'Description' }).fill('Handling fee');
        await surchargeBlock.getByRole('textbox', { name: 'Price' }).fill('10.00');
        await taxRateInput.fill('101');
        await expect(addSurchargeButton).toBeDisabled();
        await taxDescriptionInput.click();
        await suggestion(seededTaxDescription).click();
        await expect(taxDescriptionInput).toHaveValue(seededTaxDescription);
        // Picking a description adopts the rate it is charged at. The tax summary groups by
        // description and rate, so leaving the form's rate would split the tax line anyway.
        await expect(taxRateInput).toHaveValue('20');
        // Selecting the valid rate must clear an existing validation error immediately.
        await expect(addSurchargeButton).toBeEnabled();

        // Free text wins over the selection: a custom description must survive the popup
        // closing, instead of snapping back to the description that was picked.
        await taxDescriptionInput.fill(' Custom tax description ');
        // Picking a suggestion above already closed the popup, and typing a description that
        // matches no existing one does not reopen it. Pin that, because an open popup here
        // would put a backdrop over the "Add surcharge" button below.
        await expectPopupClosed(taxDescriptionInput);
        await taxDescriptionInput.blur();
        await expect(taxDescriptionInput).toHaveValue(' Custom tax description ');

        await addSurcharge('Handling fee');

        // The custom description is now suggested, which is only possible if it reached
        // modifyOrderInput.surcharges — the duplicate-tax-line case, since the description
        // is not yet on the order. Nothing on the page renders taxDescription directly.
        await taxDescriptionInput.click();
        await expect(suggestion('Custom tax description')).toBeVisible();
        await suggestion('Custom tax description').click();
        // Existing descriptions are exact grouping keys, including significant whitespace.
        await expect(taxDescriptionInput).toHaveValue(' Custom tax description ');

        // Reuse the seeded description on a second surcharge: it must not then be
        // suggested twice, once from the tax summary and once from the pending surcharge.
        await taxDescriptionInput.fill(seededTaxDescription);
        await suggestion(seededTaxDescription).click();
        // A picked description stays browsable: the list is not narrowed to the pick, so
        // the admin can reopen and switch to another description.
        await taxDescriptionInput.click();
        await expect(suggestion('Custom tax description')).toBeVisible();
        // Close the popup, which otherwise covers the fields below.
        await closePopup(taxDescriptionInput);
        await addSurcharge('Gift wrap');
        await taxDescriptionInput.click();
        await expect(suggestion(seededTaxDescription)).toHaveCount(1);

        // Typing narrows the suggestions, and a description matching nothing closes the popup.
        await taxDescriptionInput.fill('Custom');
        await expect(suggestion('Custom tax description')).toBeVisible();
        await expect(suggestion(seededTaxDescription)).toBeHidden();
        await taxDescriptionInput.fill('No such tax');
        await expect(suggestions).toBeHidden();
    });

    // OSS-1837 — the surcharges follow the sub total, with their total, and the timeline entry of
    // the modification shows the old and new totals
    test('should show the surcharge total and the totals of a modification', async ({ page }) => {
        test.setTimeout(60_000);

        const orderId = await createModifyingOrder(page);
        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        const { order: before } = await client.gql(
            `query ($id: ID!) { order(id: $id) { totalWithTax currencyCode } }`,
            { id: orderId },
        );
        const formatMoney = (amount: number) =>
            new Intl.NumberFormat('en', { style: 'currency', currency: before.currencyCode }).format(
                amount / 100,
            );
        const surcharge = (description: string, price: number) => ({
            description,
            sku: description.toLowerCase().replace(/ /g, '-'),
            price,
            priceIncludesTax: false,
            taxRate: 0,
        });
        const { modifyOrder } = await client.gql(
            `mutation ($input: ModifyOrderInput!) {
                modifyOrder(input: $input) {
                    ... on Order { id }
                    ... on ErrorResult { errorCode message }
                }
            }`,
            {
                input: {
                    dryRun: false,
                    orderId,
                    surcharges: [surcharge('Handling fee', 1000), surcharge('Gift wrap', 500)],
                },
            },
        );
        expect(modifyOrder.errorCode).toBeUndefined();
        // The surcharges raised the total, so the order waits for the difference to be paid
        const { transitionOrderToState } = await client.gql(
            `mutation ($id: ID!) {
                transitionOrderToState(id: $id, state: "ArrangingAdditionalPayment") {
                    ... on Order { state }
                    ... on OrderStateTransitionError { errorCode transitionError }
                }
            }`,
            { id: orderId },
        );
        expect(transitionOrderToState.state).toBe('ArrangingAdditionalPayment');

        await page.goto(`/orders/${orderId}`);
        await expect(page.getByText('Surcharge: Handling fee')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByText('Surcharge: Gift wrap')).toBeVisible();
        const surchargeTotal = page.getByTestId('order-surcharge-total');
        await expect(surchargeTotal).toContainText('Surcharges total');
        await expect(surchargeTotal).toContainText('15.00');

        const historyTitle = page.locator('[data-slot="card-title"]').filter({ hasText: 'Order history' });
        await historyTitle.scrollIntoViewIfNeeded();
        // The untaxed surcharges add 15.00 to the total
        await expect(page.getByTestId('order-modified-totals')).toHaveText(
            `Total changed from ${formatMoney(before.totalWithTax)} to ${formatMoney(before.totalWithTax + 1500)}`,
        );
    });

    // OSS-1837 — an imported order has a ShippingLine without a ShippingMethod
    test('should show an order whose shipping line has no shipping method', async ({ page }) => {
        test.setTimeout(60_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        const orderId = await createPaidOrder(client);
        await client.gql(`mutation ($orderId: ID!) { e2eRemoveShippingMethod(orderId: $orderId) }`, {
            orderId,
        });

        await page.goto(`/orders/${orderId}`);
        await expect(page.getByText('No shipping method')).toBeVisible({ timeout: 10_000 });
    });

    // OSS-1837 — an order priced as an estimate warns about it
    test('should warn when the prices of an order are an estimate', async ({ page }) => {
        test.setTimeout(60_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        // The pricing test plugin can't price this variant, so the order is an estimate
        const orderId = await createDraftOrderWithVariant(client, PRICING_TEST_SKUS.estimate, {
            complete: true,
        });
        try {
            await page.goto(`/orders/draft/${orderId}`);
            const status = page.getByTestId('order-pricing-status');
            await expect(status).toContainText('The prices are an estimate', { timeout: 10_000 });
            await expect(status).toContainText('the price service is unavailable');
            // The default order process refuses to move an estimate to payment
            await expect(page.getByText("Order draft isn't ready to be completed")).toBeVisible();
            await expect(
                page.getByText("The order can't be completed while its prices are an estimate"),
            ).toBeVisible();
            await expect(page.getByRole('button', { name: /Complete draft/i })).toBeDisabled();
        } finally {
            await deleteDraftOrder(client, orderId);
        }
    });

    // OSS-1837 — a modification that would make a placed order an estimate lists the problems
    test('should list the pricing problems when a modification would be an estimate', async ({ page }) => {
        test.setTimeout(60_000);

        const orderId = await createModifyingOrder(page);
        await page.goto(`/orders/${orderId}/modify`);
        await expect(page.getByRole('heading', { name: 'Modify order' })).toBeVisible({ timeout: 10_000 });

        // The pricing test plugin prices an order with the Orchid as an estimate
        const addItemButton = page.locator('[role="combobox"]').filter({ hasText: 'Add item to order' });
        await addItemButton.scrollIntoViewIfNeeded();
        await addItemButton.click();
        await page.getByPlaceholder('Add item to order...').fill('orchid');
        await expect(page.getByRole('option').first()).toBeVisible({ timeout: 5_000 });
        await page.getByRole('option').first().click();

        await page.getByRole('button', { name: /Preview/i }).click();
        const error = page.getByRole('dialog').getByTestId('order-modification-error');
        await expect(error).toContainText('could only be priced as an estimate', { timeout: 10_000 });
        // The problems of the estimate, not only the error message
        await expect(error.getByRole('listitem')).toHaveText('The price of this item is on request');
    });

    // OSS-1837 — a line shows the charges the pricing strategy put on it
    test('should show the charges of an order line', async ({ page }) => {
        test.setTimeout(60_000);

        const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
        await client.login();
        // The pricing test plugin adds a 5.00 deposit to this variant's lines
        const orderId = await createDraftOrderWithVariant(client, PRICING_TEST_SKUS.charge);
        try {
            await page.goto(`/orders/draft/${orderId}`);
            await expect(page.getByTestId('order-charges')).toContainText(
                /Charge: Tripod deposit \(.?5\.00\)/,
                {
                    timeout: 10_000,
                },
            );
            await expect(page.getByTestId('order-pricing-status')).toHaveCount(0);
        } finally {
            await deleteDraftOrder(client, orderId);
        }
    });

    test.describe('Kits', () => {
        // A kit is an OrderLineGroup with one OrderLine for each component. The order tables show
        // the kit as a header row with its components below it.
        test('should show a kit as a group and set the number of kits on a draft order', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createDraftOrderWithVariant(client, E2E_KIT.sku);

            await page.goto(`/orders/draft/${orderId}`);
            const kitRow = page.getByTestId('order-kit-row');
            await expect(kitRow).toContainText(E2E_KIT.name, { timeout: 10_000 });
            const kitLines = page.getByTestId('order-kit-line');
            await expect(kitLines).toHaveCount(2);
            await expect(kitLines.filter({ hasText: 'USB Cable' })).toContainText('2 per kit');
            // The components of a kit change only with the kit: the only quantity input is the kit's
            const kitQuantity = page.getByTestId('order-kit-quantity').getByTestId('order-line-quantity');
            await expect(page.getByTestId('order-line-quantity')).toHaveCount(1);
            await expect(kitQuantity).toHaveCount(1);

            const adjustResponse = page.waitForResponse(
                resp => resp.request().postData()?.includes('mutation AdjustDraftOrderLineGroup(') ?? false,
            );
            await kitQuantity.fill('2');
            await kitQuantity.press('Enter');
            const body = await (await adjustResponse).json();
            expect(body.errors).toBeUndefined();
            expect(body.data.adjustDraftOrderLineGroup.__typename).toBe('Order');

            const { order } = await client.gql(
                `query ($id: ID!) {
                    order(id: $id) { lineGroups { quantity } lines { quantity productVariant { sku } } }
                }`,
                { id: orderId },
            );
            expect(order.lineGroups).toEqual([{ quantity: 2 }]);
            const quantityBySku = Object.fromEntries(
                order.lines.map((l: { quantity: number; productVariant: { sku: string } }) => [
                    l.productVariant.sku,
                    l.quantity,
                ]),
            );
            expect(quantityBySku).toEqual(
                Object.fromEntries(E2E_KIT.components.map(c => [c.sku, 2 * c.quantity])),
            );

            await deleteDraftOrder(client, orderId);
        });

        test('should fulfill and cancel a kit by the number of kits', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidKitOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByTestId('order-kit-row')).toContainText(E2E_KIT.name, { timeout: 10_000 });
            // The order table has no SKU column, so the kit row shows the SKU
            await expect(page.getByTestId('order-kit-row')).toContainText(E2E_KIT.sku);
            await expect(page.getByTestId('order-kit-line')).toHaveCount(2);

            // Fulfill: the kit input fills the quantity of each component
            await page.getByRole('button', { name: /Fulfill order/i }).click();
            const fulfillDialog = page.locator('[role="dialog"]');
            await expect(fulfillDialog.getByTestId('fulfill-kit-quantity')).toHaveValue('1');
            await expect(fulfillDialog).toContainText('1 of 1 kits available to fulfill');
            await fulfillDialog.getByRole('button', { name: 'Cancel' }).click();
            await expect(fulfillDialog).toBeHidden();

            // Refund and cancel one kit
            await openRefundDialog(page);
            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });
            await dialog.getByTestId('refund-kit-quantity').fill('1');
            await dialog.getByRole('combobox').click();
            await page.getByRole('option').first().click();
            await dialog
                .getByRole('button', { name: /Refund/i })
                .last()
                .click();
            await expect(dialog).toBeHidden({ timeout: 10_000 });

            const { order } = await client.gql(`query ($id: ID!) { order(id: $id) { lines { quantity } } }`, {
                id: orderId,
            });
            expect(order.lines.map((l: { quantity: number }) => l.quantity)).toEqual([0, 0]);

            // The history names each cancelled component with its kit
            await page.reload();
            const cancelledLines = page.getByTestId('order-cancellation-lines');
            await expect(cancelledLines).toContainText(`USB Cable (${E2E_KIT.name}) × 2`, {
                timeout: 10_000,
            });
            await expect(cancelledLines).toContainText(`Camera Lens (${E2E_KIT.name}) × 1`);
        });
    });

    // Saved views: the user can save changes to an applied view with "Update view".
    // The e2e server does not load the DashboardPlugin, which registers the settings-store
    // fields for saved views and the permission for global views. These tests therefore
    // use an in-memory settings store and add the permission to the current user.
    test.describe('Saved views', () => {
        const viewsTabs = (page: Page) => page.getByTestId('dt-views-tabs');

        async function saveCurrentView(page: Page, name: string, scope: 'user' | 'global' = 'user') {
            await viewsTabs(page).getByRole('button', { name: 'Save', exact: true }).click();
            const dialog = page.getByRole('dialog');
            await dialog.getByLabel('View Name').fill(name);
            if (scope === 'global') {
                await dialog.getByRole('radio', { name: 'Global View (visible to all users)' }).click();
            }
            await dialog.getByRole('button', { name: 'Save View' }).click();
            await expect(viewsTabs(page).getByRole('tab', { name })).toBeVisible();
        }

        async function applyViewFromSheet(page: Page, name: string) {
            await viewsTabs(page).getByRole('button', { name: 'View options' }).click();
            await page.getByRole('menuitem', { name: 'Manage my views' }).click();
            const row = page.getByRole('dialog').locator('div').filter({ hasText: name }).last();
            await row.getByRole('button', { name: 'Apply' }).click();
            await page.keyboard.press('Escape');
        }

        function seededView(
            id: string,
            name: string,
            columnVisibility: Record<string, boolean>,
            overrides: Record<string, unknown> = {},
        ) {
            const now = new Date().toISOString();
            return {
                id,
                name,
                scope: 'user',
                filters: [],
                searchTerm: 'saved-view-a',
                columnConfig: { columnOrder: [], columnVisibility },
                createdAt: now,
                updatedAt: now,
                ...overrides,
            };
        }

        test('should update an applied personal view', async ({ page }) => {
            const store = await mockSettingsStore(page);
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            await lp.searchInput.fill('saved-view-a');
            await saveCurrentView(page, 'Personal view');
            const [savedView] = savedViews(store, 'user');

            // No "Update view" while the state matches the applied view.
            await expect(viewsTabs(page).getByRole('button', { name: 'Update view' })).toHaveCount(0);

            // Apply the view from the "Manage my views" sheet, then change the search term.
            await viewsTabs(page).getByRole('tab', { name: 'All' }).click();
            await applyViewFromSheet(page, 'Personal view');
            await expect(lp.searchInput).toHaveValue('saved-view-a');
            await expect(viewsTabs(page).getByRole('button', { name: 'Update view' })).toHaveCount(0);

            await lp.searchInput.fill('saved-view-b');
            await expect(viewsTabs(page).getByText('Unsaved changes')).toBeVisible();
            await viewsTabs(page).getByRole('button', { name: 'Update view' }).click();
            await lp.expectSuccessToast('View "Personal view" updated');

            // The view keeps its ID and name, and no second view is created.
            await expect(viewsTabs(page).getByRole('button', { name: 'Update view' })).toHaveCount(0);
            const views = savedViews(store, 'user');
            expect(views).toHaveLength(1);
            expect(views[0]).toMatchObject({
                id: savedView.id,
                name: 'Personal view',
                searchTerm: 'saved-view-b',
            });
        });

        // OSS-1955. At 768px with the sidebar open, the views and the search need two lines.
        test('should keep "Update view" and "Save" clear of the search input at 768px', async ({ page }) => {
            await page.setViewportSize({ width: 768, height: 900 });
            const store = await mockSettingsStore(page, {
                userViews: [seededView('narrow-view', 'Narrow view', {})],
            });
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();
            await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute('data-state', 'expanded');

            await viewsTabs(page).getByRole('tab', { name: 'Narrow view' }).click();
            await expect(lp.searchInput).toHaveValue('saved-view-a');
            await lp.searchInput.fill('saved-view-b');
            const update = viewsTabs(page).getByRole('button', { name: 'Update view' });
            const save = viewsTabs(page).getByRole('button', { name: 'Save', exact: true });
            await expect(update).toBeVisible();

            for (const control of [viewsTabs(page).getByRole('tab', { name: 'Narrow view' }), update, save]) {
                await expectNoOverlap(control, lp.searchInput);
            }

            await save.click({ trial: true });
            await update.click();
            await lp.expectSuccessToast('View "Narrow view" updated');
            expect(savedViews(store, 'user')[0]).toMatchObject({ searchTerm: 'saved-view-b' });
        });

        // OSS-1955. At 390px, four views make the tabs wider than the toolbar.
        test('should show the focused view tab when the tabs are wider than the toolbar', async ({
            page,
        }) => {
            await page.setViewportSize({ width: 390, height: 900 });
            await mockSettingsStore(page, {
                userViews: ['Wholesale', 'Subscriptions', 'Marketplace', 'Click and collect'].map(
                    (name, index) => seededView(`view-${index}`, name, {}, { searchTerm: `term-${index}` }),
                ),
            });
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            const lastTab = viewsTabs(page).getByRole('tab', { name: 'Click and collect' });
            await expect(lastTab).not.toBeInViewport({ ratio: 0.5 });
            await viewsTabs(page).getByRole('tab', { name: 'All' }).focus();
            for (let i = 0; i < 4; i++) {
                await page.keyboard.press('ArrowRight');
            }
            await expect(lastTab).toBeFocused();
            await expect(lastTab).toBeInViewport({ ratio: 0.95 });
            await lp.searchInput.click();
            await expect(lp.searchInput).toBeFocused();
        });

        test('should save a column change to an applied view', async ({ page }) => {
            const store = await mockSettingsStore(page);
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            await lp.searchInput.fill('saved-view-a');
            await saveCurrentView(page, 'Column view');
            const customerHeader = lp.dataTable.locator('thead th').filter({ hasText: /^customer$/i });
            await expect(customerHeader).toBeVisible();

            await lp.openColumnSettings();
            await page.getByRole('menuitemcheckbox', { name: /^customer$/i }).click();
            await page.keyboard.press('Escape');
            await expect(customerHeader).toBeHidden();
            await viewsTabs(page).getByRole('button', { name: 'Update view' }).click();
            await lp.expectSuccessToast('View "Column view" updated');
            await expect(viewsTabs(page).getByRole('button', { name: 'Update view' })).toHaveCount(0);

            // Show the column again, then re-apply the view: the column is hidden again.
            await lp.openColumnSettings();
            await page.getByRole('menuitemcheckbox', { name: /^customer$/i }).click();
            await page.keyboard.press('Escape');
            await expect(customerHeader).toBeVisible();
            await viewsTabs(page).getByRole('tab', { name: 'All' }).click();
            await viewsTabs(page).getByRole('tab', { name: 'Column view' }).click();
            await expect(customerHeader).toBeHidden();
            await expect(viewsTabs(page).getByRole('button', { name: 'Update view' })).toHaveCount(0);
            expect(savedViews(store, 'user')).toHaveLength(1);
        });

        // A view saved before a column existed does not store the visibility of that column.
        test('should not offer "Update view" after applying a view that stores only some columns', async ({
            page,
        }) => {
            await mockSettingsStore(page, {
                userViews: [seededView('partial-view', 'Partial view', { id: false, type: false })],
            });
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            await viewsTabs(page).getByRole('tab', { name: 'Partial view' }).click();
            await expect(lp.searchInput).toHaveValue('saved-view-a');
            await expect(viewsTabs(page).getByRole('tab', { name: 'Partial view' })).toHaveAttribute(
                'aria-selected',
                'true',
            );
            await expect(viewsTabs(page).getByRole('button', { name: 'Update view' })).toHaveCount(0);
        });

        // Two views with the same filters: the update goes to the view that the user applied.
        test('should update the view applied from the sheet when another view has the same filters', async ({
            page,
        }) => {
            const store = await mockSettingsStore(page, {
                userViews: [
                    seededView('original-view', 'Original view', {}),
                    seededView('copied-view', 'Copied view', {}),
                ],
            });
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            await applyViewFromSheet(page, 'Copied view');
            await expect(lp.searchInput).toHaveValue('saved-view-a');
            await expect(viewsTabs(page).getByRole('tab', { name: 'Copied view' })).toHaveAttribute(
                'aria-selected',
                'true',
            );

            await lp.searchInput.fill('saved-view-b');
            await viewsTabs(page).getByRole('button', { name: 'Update view' }).click();
            await lp.expectSuccessToast('View "Copied view" updated');

            const views = savedViews(store, 'user');
            expect(views.find(v => v.id === 'original-view')).toMatchObject({ searchTerm: 'saved-view-a' });
            expect(views.find(v => v.id === 'copied-view')).toMatchObject({ searchTerm: 'saved-view-b' });
        });

        // Clearing the search before typing a new term keeps the applied view.
        test('should update the applied view after its search term is cleared and replaced', async ({
            page,
        }) => {
            const store = await mockSettingsStore(page, {
                userViews: [seededView('search-view', 'Search view', {})],
            });
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            await viewsTabs(page).getByRole('tab', { name: 'Search view' }).click();
            await expect(lp.searchInput).toHaveValue('saved-view-a');
            await lp.searchInput.fill('');
            await expect(viewsTabs(page).getByRole('button', { name: 'Update view' })).toHaveCount(0);
            await lp.searchInput.fill('saved-view-b');
            await viewsTabs(page).getByRole('button', { name: 'Update view' }).click();
            await lp.expectSuccessToast('View "Search view" updated');

            expect(savedViews(store, 'user')).toMatchObject([
                { id: 'search-view', searchTerm: 'saved-view-b' },
            ]);
        });

        // "All" clears the applied view also when it is already selected because the search is empty.
        test('should not offer "Update view" after "All" is clicked with an empty search', async ({
            page,
        }) => {
            await mockSettingsStore(page, {
                userViews: [seededView('search-view', 'Search view', {})],
            });
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            await viewsTabs(page).getByRole('tab', { name: 'Search view' }).click();
            await expect(lp.searchInput).toHaveValue('saved-view-a');
            await lp.searchInput.fill('');
            await expect(viewsTabs(page).getByRole('tab', { name: 'All' })).toHaveAttribute(
                'aria-selected',
                'true',
            );
            await viewsTabs(page).getByRole('tab', { name: 'All' }).click();
            await lp.searchInput.fill('saved-view-b');

            await expect(viewsTabs(page).getByText('Unsaved view')).toBeVisible();
            await expect(viewsTabs(page).getByRole('button', { name: 'Update view' })).toHaveCount(0);
        });

        // A view without a search term clears the current search when it is applied from the sheet.
        test('should clear the search when a view without a search term is applied from the sheet', async ({
            page,
        }) => {
            await mockSettingsStore(page, {
                userViews: [
                    seededView(
                        'filter-view',
                        'Filter view',
                        {},
                        {
                            filters: [{ id: 'code', value: { contains: 'saved-view' } }],
                            searchTerm: undefined,
                        },
                    ),
                ],
            });
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            await lp.searchInput.fill('stale search');
            await applyViewFromSheet(page, 'Filter view');
            await expect(lp.searchInput).toHaveValue('');
            await expect(viewsTabs(page).getByRole('tab', { name: 'Filter view' })).toHaveAttribute(
                'aria-selected',
                'true',
            );
            await expect(viewsTabs(page).getByRole('button', { name: 'Update view' })).toHaveCount(0);
        });

        test('should show an error when the server does not save the update', async ({ page }) => {
            const store = await mockSettingsStore(page, {
                userViews: [seededView('failing-view', 'Failing view', {})],
                failSavedViewWrites: true,
            });
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            await viewsTabs(page).getByRole('tab', { name: 'Failing view' }).click();
            await expect(lp.searchInput).toHaveValue('saved-view-a');
            await lp.searchInput.fill('saved-view-b');
            await viewsTabs(page).getByRole('button', { name: 'Update view' }).click();

            await expect(
                page
                    .locator('[data-sonner-toast]')
                    .filter({ hasText: 'Failed to update view "Failing view"' }),
            ).toBeVisible();
            await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'updated' })).toHaveCount(0);
            await expect(viewsTabs(page).getByRole('button', { name: 'Update view' })).toBeVisible();
            expect(savedViews(store, 'user')).toMatchObject([
                { id: 'failing-view', searchTerm: 'saved-view-a' },
            ]);
        });

        test('should update an applied global view with the permission', async ({ page }) => {
            const store = await mockSettingsStore(page, { canManageGlobalViews: true });
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            await lp.searchInput.fill('saved-view-a');
            await saveCurrentView(page, 'Global view', 'global');
            const [savedView] = savedViews(store, 'global');

            await lp.searchInput.fill('saved-view-b');
            await viewsTabs(page).getByRole('button', { name: 'Update view' }).click();
            await lp.expectSuccessToast('View "Global view" updated');

            const views = savedViews(store, 'global');
            expect(views).toHaveLength(1);
            expect(views[0]).toMatchObject({
                id: savedView.id,
                name: 'Global view',
                searchTerm: 'saved-view-b',
            });
            expect(savedViews(store, 'user')).toHaveLength(0);
        });

        test('should not offer "Update view" for a global view without the permission', async ({ page }) => {
            const now = new Date().toISOString();
            await mockSettingsStore(page, {
                globalViews: [
                    {
                        id: 'global-view-1',
                        name: 'Read-only view',
                        scope: 'global',
                        filters: [],
                        searchTerm: 'saved-view-a',
                        columnConfig: { columnOrder: [], columnVisibility: {} },
                        createdAt: now,
                        updatedAt: now,
                    },
                ],
            });
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            await viewsTabs(page).getByRole('tab', { name: 'Read-only view' }).click();
            await expect(lp.searchInput).toHaveValue('saved-view-a');
            await lp.searchInput.fill('saved-view-b');

            // The user can still save the state as a new view.
            await expect(viewsTabs(page).getByText('Unsaved view')).toBeVisible();
            await expect(viewsTabs(page).getByRole('button', { name: 'Save', exact: true })).toBeVisible();
            await expect(viewsTabs(page).getByRole('button', { name: 'Update view' })).toHaveCount(0);
        });
    });

    test.describe('Order lifecycle', () => {
        test('should fulfill an order', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            // Click "Fulfill order" to open the fulfill dialog
            await page.getByRole('button', { name: /Fulfill order/i }).click();

            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible();
            await expect(dialog.getByRole('heading', { name: 'Fulfill order' })).toBeVisible();

            // The dialog should show order line items with quantity inputs
            await expect(dialog.getByTestId('fulfill-quantity').first()).toBeVisible();

            // Submit the fulfillment
            await dialog.getByRole('button', { name: /Fulfill order/i }).click();

            // Wait for the mutation and verify success
            await expect(
                page.locator('[data-sonner-toast]').filter({ hasNotText: /error/i }).first(),
            ).toBeVisible({ timeout: 10_000 });
        });

        test('should transition fulfillment and update order state', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createFulfilledOrder(client);

            await page.goto(`/orders/${orderId}`);

            const fulfillmentStateControl = page.getByTestId('fulfillment-state-control');
            await expect(fulfillmentStateControl).toContainText(/Pending/i, { timeout: 10_000 });

            const dropdownTrigger = fulfillmentStateControl.getByTestId('state-transition-trigger');
            await dropdownTrigger.click();

            const menu = page.locator('[data-slot="dropdown-menu-content"]');
            await expect(menu).toBeVisible();
            await menu.getByRole('menuitem', { name: /Transition to Shipped/i }).click();

            await expect(page.getByText(/Fulfillment state updated successfully/i)).toBeVisible({
                timeout: 10_000,
            });

            await page.reload();
            await expect(page.getByTestId('order-state-control')).toContainText(/Shipped/i, {
                timeout: 10_000,
            });
        });

        // #5027 — Dialog for new payment has Transaction ID set as optional
        test('should transition order state after adding payment', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createNewOrder(client);

            await page.goto(`/orders/${orderId}`);
            await page.getByRole('button', { name: /Add payment/i }).click();

            // The payment dialog should open
            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });
            await expect(dialog.getByText(/Add payment/i).first()).toBeVisible();

            // the payment method options should open
            const selectPaymentMethod = dialog.getByRole('combobox', { name: /Select item/ });
            await expect(selectPaymentMethod).toBeVisible({ timeout: 10_000 });
            await selectPaymentMethod.click();

            // Options are labelled `${name} (${code})`. Match `test-payment` (created by
            // `createNewOrder`) exactly: `payment-methods.spec.ts` creates "E2E Test Payment",
            // and a substring match resolves to both until that spec renames or deletes it.
            // The options list renders in a portal, outside the dialog.
            const standardPayment = page.getByRole('option', {
                name: 'Test Payment (test-payment)',
                exact: true,
            });
            await expect(standardPayment).toBeVisible({ timeout: 10_000 });
            await standardPayment.click();

            const request = page.waitForRequest(req => req.url().includes('/admin-api'));
            await dialog.getByRole('button', { name: /Add payment/ }).click();
            await request;

            // Add fulfillment to the order
            const { order } = await client.gql(`query ($id: ID!) { order(id: $id) { payments { id } } }`, {
                id: orderId,
            });
            expect(order.payments).toHaveLength(1);
        });

        test('should open refund dialog and show order lines', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            // The "Refund order" option is in the page action bar dropdown
            // Open the more actions dropdown (ellipsis in the action bar)
            const actionBarEllipsis = page.getByTestId('action-bar-dropdown-trigger');
            await expect(actionBarEllipsis).toBeVisible({ timeout: 10_000 });
            await actionBarEllipsis.click();

            // Click "Refund order"
            const menu = page.locator('[data-slot="dropdown-menu-content"]');
            await expect(menu).toBeVisible();
            await menu
                .getByText(/Refund/i)
                .first()
                .click();

            // The refund dialog should open
            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });
            await expect(dialog.getByText(/Refund/i).first()).toBeVisible();

            // The dialog should show order line items
            await expect(dialog.getByTestId('refund-quantity').first()).toBeVisible();

            // The dialog should have a reason selector
            await expect(dialog.getByText('Reason', { exact: true })).toBeVisible();

            // Close without submitting
            await dialog.getByRole('button', { name: 'Cancel' }).click();
        });

        // #4728 — refund dialog must reflect line quantities changed during order modification.
        // Increasing a line from 1→2 while Modifying keeps orderPlacedQuantity=1; the dialog
        // previously capped the refundable quantity at orderPlacedQuantity, so only 1 of the
        // 2 paid units could be refunded. It must now offer the full modified quantity.
        test('should reflect a line quantity increased during modification in the refund dialog', async ({
            page,
        }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createOrderWithIncreasedLineQuantity(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            // Open the refund dialog via action bar dropdown
            const actionBarEllipsis = page.getByTestId('action-bar-dropdown-trigger');
            await expect(actionBarEllipsis).toBeVisible({ timeout: 10_000 });
            await actionBarEllipsis.click();

            const menu = page.locator('[data-slot="dropdown-menu-content"]');
            await expect(menu).toBeVisible();
            await menu
                .getByText(/Refund/i)
                .first()
                .click();

            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });

            // The line's refund input must allow the full modified quantity (2).
            // Pre-fix, `max` was orderPlacedQuantity (1) and entering 2 was clamped to 1.
            const quantityInput = dialog.getByTestId('refund-quantity').first();
            await expect(quantityInput).toBeVisible();
            await expect(quantityInput).toHaveAttribute('max', '2');

            await quantityInput.fill('2');
            await expect(quantityInput).toHaveValue('2');

            await dialog.getByRole('button', { name: 'Cancel' }).click();
        });

        // OSS-857 — a refundDestinations response which arrives after the administrator has allocated
        // the refund must not reset the payment selection or the amounts.
        test('should preserve refund allocations when destinations finish loading', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            // The default selection is the first payment, so the test needs a second payment to allocate to.
            const orderId = await createOrderWithIncreasedLineQuantity(client);
            const { order } = await client.gql(
                `query ($id: ID!) { order(id: $id) { payments { id state } } }`,
                { id: orderId },
            );
            const [firstPaymentId, secondPaymentId] = order.payments
                .filter((p: { state: string }) => p.state === 'Settled')
                .map((p: { id: string }) => p.id);

            // Hold back the first refundDestinations response until the test has allocated the refund.
            let releaseDestinations!: () => void;
            const destinationsGate = new Promise<void>(resolve => (releaseDestinations = resolve));
            let destinationsHeld = false;
            await page.route('**/admin-api**', async route => {
                if (!destinationsHeld && route.request().postData()?.includes('RefundDestinations')) {
                    destinationsHeld = true;
                    await destinationsGate;
                }
                await route.fallback();
            });

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });
            await expect.poll(() => destinationsHeld).toBe(true);

            await openRefundDialog(page);
            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });

            await dialog.getByTestId('refund-quantity').first().fill('1');
            await dialog.getByRole('combobox').click();
            await page.getByRole('option').first().click();

            const firstPaymentRow = dialog.getByTestId(`refund-target-payment-${String(firstPaymentId)}`);
            const secondPaymentRow = dialog.getByTestId(`refund-target-payment-${String(secondPaymentId)}`);
            await firstPaymentRow.getByRole('checkbox').uncheck();
            await secondPaymentRow.getByRole('checkbox').check();
            // One unit of the seeded "Laptop 13 inch 8GB" variant costs 1558.80 with tax.
            const allocatedAmount = '1558.8';
            await expect(secondPaymentRow.getByTestId('refund-target-amount')).toHaveValue(allocatedAmount);

            // The refundDestinations response is held, so the store credit row is not rendered yet.
            const storeCreditRow = dialog.getByTestId('refund-target-store-credit');
            await expect(storeCreditRow).toHaveCount(0);

            releaseDestinations();
            await expect(storeCreditRow).toBeVisible({ timeout: 10_000 });

            await expect(firstPaymentRow.getByRole('checkbox')).not.toBeChecked();
            await expect(firstPaymentRow.getByTestId('refund-target-amount')).toHaveValue('');
            await expect(secondPaymentRow.getByRole('checkbox')).toBeChecked();
            await expect(secondPaymentRow.getByTestId('refund-target-amount')).toHaveValue(allocatedAmount);
            await expect(storeCreditRow.getByRole('checkbox')).not.toBeChecked();
            await expect(dialog.getByText(/Allocated refund amounts must equal refund total/i)).toHaveCount(
                0,
            );

            // A successful refund refetches the order. The test waits for that response, so the page does
            // not close while the request is in flight.
            const orderRefetched = page.waitForResponse(isOrderDetailResponse);
            await dialog
                .getByRole('button', { name: /Refund/i })
                .last()
                .click();
            // The test payment handler has no `createRefund`, so the Refund stays in the 'Pending' state.
            await expect(
                page.locator('[data-sonner-toast]').filter({ hasText: 'Refund pending' }),
            ).toBeVisible({
                timeout: 10_000,
            });
            await expect(dialog).toBeHidden();
            await orderRefetched;

            const { order: refunded } = await client.gql(
                `query ($id: ID!) { order(id: $id) { payments { id refunds { total } } } }`,
                { id: orderId },
            );
            const refundedPayments = refunded.payments.filter(
                (p: { refunds: unknown[] }) => p.refunds.length > 0,
            );
            expect(refundedPayments).toEqual([{ id: secondPaymentId, refunds: [{ total: 155880 }] }]);
        });

        // OSS-857 — an order refetch which changes the order's payments must not overwrite the refund
        // amounts the administrator has typed.
        test('should keep typed refund amounts when the order is refetched', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);
            const { order } = await client.gql(
                `query ($id: ID!) { order(id: $id) { lines { proratedUnitPriceWithTax } payments { id amount } } }`,
                { id: orderId },
            );
            const paymentId = String(order.payments[0].id);
            // The refund total is the price of the one unit refunded. The split is half to the payment and
            // the rest to store credit.
            const refundTotal: number = order.lines[0].proratedUnitPriceWithTax;
            const paymentAmount = String(Math.floor(refundTotal / 2) / 100);
            const storeCreditAmount = String((refundTotal - Math.floor(refundTotal / 2)) / 100);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });
            await openRefundDialog(page);
            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });

            await dialog.getByTestId('refund-quantity').first().fill('1');
            await dialog.getByRole('combobox').click();
            await page.getByRole('option').first().click();

            const paymentRow = dialog.getByTestId(`refund-target-payment-${paymentId}`);
            const storeCreditRow = dialog.getByTestId('refund-target-store-credit');
            await paymentRow.getByTestId('refund-target-amount').fill(paymentAmount);
            await storeCreditRow.getByTestId('refund-target-amount').fill(storeCreditAmount);

            // A refund made outside the dialog lowers the payment's refundable amount. React Query refetches
            // the order when the window fires an `online` event after an `offline` event, which gives the
            // dialog new payment data. The order detail page loads the order with `useSuspenseQuery`. React
            // Query treats suspense data less than a second old as fresh and does not refetch it, so the
            // test fires the events until the order is refetched.
            const { refundOrder } = await client.gql(
                `
                mutation ($input: RefundOrderInput!) {
                    refundOrder(input: $input) {
                        ... on Refund { id }
                        ... on ErrorResult { errorCode message }
                    }
                }
            `,
                { input: { paymentId, amount: 100, reason: 'e2e', lines: [] } },
            );
            expect(refundOrder.errorCode).toBeUndefined();
            let orderRefetched = false;
            page.on('response', response => {
                if (isOrderDetailResponse(response)) {
                    orderRefetched = true;
                }
            });
            await expect
                .poll(async () => {
                    await page.evaluate(() => {
                        window.dispatchEvent(new Event('offline'));
                        window.dispatchEvent(new Event('online'));
                    });
                    return orderRefetched;
                })
                .toBe(true);
            // The payment row shows the payment amount less the 1.00 refunded through the API.
            const remainingBalance = new Intl.NumberFormat('en-US', {
                style: 'currency',
                currency: 'USD',
            }).format((order.payments[0].amount - 100) / 100);
            await expect(paymentRow).toContainText(remainingBalance);

            await expect(paymentRow.getByTestId('refund-target-amount')).toHaveValue(paymentAmount);
            await expect(storeCreditRow.getByTestId('refund-target-amount')).toHaveValue(storeCreditAmount);
            await expect(dialog.getByText(/Allocated refund amounts must equal refund total/i)).toHaveCount(
                0,
            );
            await dialog.getByRole('button', { name: 'Cancel' }).click();
        });

        test('should process a refund', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            // Open the refund dialog via action bar dropdown
            const actionBarEllipsis = page.getByTestId('action-bar-dropdown-trigger');
            await expect(actionBarEllipsis).toBeVisible({ timeout: 10_000 });
            await actionBarEllipsis.click();

            const menu = page.locator('[data-slot="dropdown-menu-content"]');
            await menu
                .getByText(/Refund/i)
                .first()
                .click();

            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });

            // Set refund quantity to 1 for the first line item
            const quantityInput = dialog.getByTestId('refund-quantity').first();
            await quantityInput.fill('1');

            // Select a refund reason
            await dialog.getByRole('combobox').click();
            await page.getByRole('option').first().click();

            // Select the first available payment for refund
            const paymentCheckbox = dialog.getByRole('checkbox').first();
            if (await paymentCheckbox.isVisible()) {
                await paymentCheckbox.check();
            }

            // Submit the refund
            const refundButton = dialog.getByRole('button', { name: /Refund/i }).last();
            await refundButton.click();

            // Wait for success
            await expect(
                page.locator('[data-sonner-toast]').filter({ hasNotText: /error/i }).first(),
            ).toBeVisible({ timeout: 10_000 });
        });

        // #4563 — refund to custom destination (store credit)
        test('should process a refund to a custom destination', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            // Open the refund dialog
            const actionBarEllipsis = page.getByTestId('action-bar-dropdown-trigger');
            await expect(actionBarEllipsis).toBeVisible({ timeout: 10_000 });
            await actionBarEllipsis.click();

            const menu = page.locator('[data-slot="dropdown-menu-content"]');
            await menu
                .getByText(/Refund/i)
                .first()
                .click();

            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });

            // Set refund quantity to 1
            const quantityInput = dialog.getByTestId('refund-quantity').first();
            await quantityInput.fill('1');

            // Select a reason
            await dialog.getByRole('combobox').click();
            await page.getByRole('option').first().click();

            const storeCreditRow = dialog.getByTestId('refund-target-store-credit');
            await expect(storeCreditRow).toBeVisible();

            // Uncheck the original payment so the whole refund goes to store credit
            const paymentRow = dialog.getByTestId(/^refund-target-payment-/);
            await paymentRow.getByRole('checkbox').first().uncheck();

            // Selecting store credit moves the whole outstanding total onto it, which the
            // dialog requires before it will submit.
            await storeCreditRow.getByRole('checkbox').first().check();
            await expect(storeCreditRow.getByTestId('refund-target-amount')).not.toHaveValue('');

            // Submit
            const refundButton = dialog.getByRole('button', { name: /Refund/i }).last();
            await refundButton.click();

            // Wait for success
            await expect(
                page.locator('[data-sonner-toast]').filter({ hasNotText: /error/i }).first(),
            ).toBeVisible({ timeout: 10_000 });
        });

        // #4563 — refund dialog should show store credit destination
        test('should display custom refund destinations in dialog', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            await openRefundDialog(page);

            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });

            // The destinations are fetched asynchronously once the dialog opens, so allow for the
            // query to resolve before asserting on the section.
            await expect(dialog.getByText('Other refund destinations')).toBeVisible({ timeout: 10_000 });

            // Store credit destination should appear
            const storeCreditRow = dialog.getByTestId('refund-target-store-credit');
            await expect(storeCreditRow).toBeVisible();

            // Store credit should be unchecked by default
            await expect(storeCreditRow.getByRole('checkbox').first()).not.toBeChecked();
        });

        // #4563 — the refundDestinations dashboard extension point supplies the label, icon and
        // optional configuration component for a destination defined by a backend strategy.
        test('should render the registered dashboard extension for a refund destination', async ({
            page,
        }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            await openRefundDialog(page);

            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });

            const storeCreditRow = dialog.getByTestId('refund-target-store-credit');
            await expect(storeCreditRow).toBeVisible();

            // The extension's `label` takes precedence over the backend strategy's description.
            await expect(storeCreditRow.getByText('Store credit (plugin label)')).toBeVisible();

            // The configuration component is only rendered once the destination is selected.
            await expect(dialog.getByTestId('store-credit-expiry-input')).toBeHidden();

            const quantityInput = dialog.getByTestId('refund-quantity').first();
            await quantityInput.fill('1');
            await dialog.getByRole('combobox').click();
            await page.getByRole('option').first().click();

            await dialog
                .getByTestId(/^refund-target-payment-/)
                .getByRole('checkbox')
                .first()
                .uncheck();
            await storeCreditRow.getByRole('checkbox').first().check();

            const expiryInput = dialog.getByTestId('store-credit-expiry-input');
            await expect(expiryInput).toBeVisible();
            await expiryInput.fill('90');
            await expect(expiryInput).toHaveValue('90');

            const refundButton = dialog.getByRole('button', { name: /Refund/i }).last();
            await refundButton.click();

            await expect(
                page.locator('[data-sonner-toast]').filter({ hasNotText: /error/i }).first(),
            ).toBeVisible({ timeout: 10_000 });
        });

        // #4563 — refund dialog should validate allocated amounts match total
        test('should show validation error when allocation does not match total', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            await openRefundDialog(page);

            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });

            // Set refund quantity to 1 — this auto-allocates to the first payment
            const quantityInput = dialog.getByTestId('refund-quantity').first();
            await quantityInput.fill('1');

            // Select a reason
            await dialog.getByRole('combobox').click();
            await page.getByRole('option').first().click();

            // Uncheck the original payment to create an allocation mismatch
            const paymentRow = dialog.getByTestId(/^refund-target-payment-/);
            await paymentRow.getByRole('checkbox').first().uncheck();

            // Validation error should appear about allocation mismatch
            await expect(dialog.getByText(/Allocated refund amounts must equal refund total/i)).toBeVisible();

            // Submit button should be disabled
            const refundButton = dialog.getByRole('button', { name: /Refund/i }).last();
            await expect(refundButton).toBeDisabled();
        });

        // #4563 — split refund between original payment and store credit
        test('should process a split refund across payment and destination', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            await openRefundDialog(page);

            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });

            // Set refund quantity to 1
            const quantityInput = dialog.getByTestId('refund-quantity').first();
            await quantityInput.fill('1');

            // Select a reason
            await dialog.getByRole('combobox').click();
            await page.getByRole('option').first().click();

            // Read the auto-calculated total from the payment row
            const paymentRow = dialog.getByTestId(/^refund-target-payment-/);
            const fullAmount = Number.parseFloat(await readRefundAmount(paymentRow));

            // Split: half to original payment, half to store credit
            const halfAmount = (Math.floor((fullAmount * 100) / 2) / 100).toFixed(2);
            const remainingAmount = (fullAmount - Number.parseFloat(halfAmount)).toFixed(2);

            // Set the payment amount to half
            await paymentRow.getByTestId('refund-target-amount').fill(halfAmount);

            // Enter remaining amount into store credit
            const storeCreditRow = dialog.getByTestId('refund-target-store-credit');
            await storeCreditRow.getByTestId('refund-target-amount').fill(remainingAmount);

            // Submit the split refund
            const refundButton = dialog.getByRole('button', { name: /Refund/i }).last();
            await refundButton.click();

            // Wait for success
            await expect(
                page.locator('[data-sonner-toast]').filter({ hasNotText: /error/i }).first(),
            ).toBeVisible({ timeout: 10_000 });
        });

        // #4563 — when a later target fails after an earlier one was refunded, the dialog must report
        // the partial refund and close, rather than leave the stale allocation to be resubmitted.
        test('should report a partially completed split refund', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            await openRefundDialog(page);

            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });

            await dialog.getByTestId('refund-quantity').first().fill('1');
            await dialog.getByRole('combobox').click();
            await page.getByRole('option').first().click();

            const paymentRow = dialog.getByTestId(/^refund-target-payment-/);
            const fullAmount = Number.parseFloat(await readRefundAmount(paymentRow));
            const halfAmount = (Math.floor((fullAmount * 100) / 2) / 100).toFixed(2);
            const remainingAmount = (fullAmount - Number.parseFloat(halfAmount)).toFixed(2);

            // The original payment is refunded first and succeeds; the failing voucher is second.
            await paymentRow.getByTestId('refund-target-amount').fill(halfAmount);
            await dialog
                .getByTestId('refund-target-failing-voucher')
                .getByTestId('refund-target-amount')
                .fill(remainingAmount);

            await dialog
                .getByRole('button', { name: /Refund/i })
                .last()
                .click();

            const toast = page
                .locator('[data-sonner-toast]')
                .filter({ hasText: 'Refund only partially completed' });
            await expect(toast).toBeVisible({ timeout: 10_000 });
            await expect(toast).toContainText('Voucher service unavailable');
            await expect(dialog).toBeHidden();

            // The refund for the first target was kept.
            const { order } = await client.gql(
                `query ($id: ID!) { order(id: $id) { payments { refunds { total destination } } } }`,
                { id: orderId },
            );
            const refunds = order.payments.flatMap((p: { refunds: unknown[] }) => p.refunds);
            expect(refunds).toHaveLength(1);
            expect(refunds[0].destination).toBeNull();
        });

        // #5803 — A refund must not cancel the order items when the refund fails
        test('should not cancel the order items when the refund fails', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);
            const linesBefore = await getOrderLineQuantities(client, orderId);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            const dialog = await allocateWholeRefundToDestination(page, 'failing-voucher');
            await dialog
                .getByRole('button', { name: /Refund/i })
                .last()
                .click();

            await expect(
                page.locator('[data-sonner-toast]').filter({ hasText: 'Voucher service unavailable' }),
            ).toBeVisible({ timeout: 10_000 });

            expect(await getOrderLineQuantities(client, orderId)).toEqual(linesBefore);
        });

        // #5803 — a refund declined by the payment provider is not a success, and cancels nothing
        test('should report a declined refund and not cancel the order items', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);
            const linesBefore = await getOrderLineQuantities(client, orderId);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            const dialog = await allocateWholeRefundToDestination(page, 'declining-voucher');
            await dialog
                .getByRole('button', { name: /Refund/i })
                .last()
                .click();

            await expect(
                page.locator('[data-sonner-toast]').filter({ hasText: 'Voucher refund declined' }),
            ).toBeVisible({ timeout: 10_000 });
            await expect(
                page.locator('[data-sonner-toast]').filter({ hasText: 'Refund processed successfully' }),
            ).toHaveCount(0);

            expect(await getOrderLineQuantities(client, orderId)).toEqual(linesBefore);
        });

        // #4563 — refund with manual total override
        test('should allow manual refund total override', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            await openRefundDialog(page);

            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible({ timeout: 5_000 });

            // Check the "Override" checkbox to enable manual total
            const overrideCheckbox = dialog.getByText('Override').locator('..').getByRole('checkbox');
            await overrideCheckbox.check();

            // Enter a manual refund total
            const totalInput = dialog.locator('input[type="number"]').first();
            await totalInput.fill('5.00');

            // Select a reason
            await dialog.getByRole('combobox').click();
            await page.getByRole('option').first().click();

            // Submit
            const refundButton = dialog.getByRole('button', { name: /Refund/i }).last();
            await refundButton.click();

            await expect(
                page.locator('[data-sonner-toast]').filter({ hasNotText: /error/i }).first(),
            ).toBeVisible({ timeout: 10_000 });
        });

        test('should show order history entries for lifecycle events', async ({ page }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByRole('button', { name: /Fulfill order/i })).toBeVisible({
                timeout: 10_000,
            });

            // Scroll to the Order history section
            const historyTitle = page
                .locator('[data-slot="card-title"]')
                .filter({ hasText: 'Order history' });
            await historyTitle.scrollIntoViewIfNeeded();
            await expect(historyTitle).toBeVisible();

            const history = page.locator('[data-slot="card"]').filter({ has: historyTitle });
            await expect(history.getByText('Payment settled')).toBeVisible();
        });

        test('should cancel an order whose only payment is authorized', async ({ page }) => {
            test.setTimeout(90_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createAuthorizedOrder(page, client);

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByTestId('order-state-control')).toContainText(/Payment authorized/i, {
                timeout: 10_000,
            });

            await cancelOrderFromActionBar(page);

            await expect(page.getByTestId('order-state-control')).toContainText(/Cancelled/i, {
                timeout: 10_000,
            });
            const { order } = await client.gql(
                `query ($id: ID!) { order(id: $id) { state totalWithTax payments { state } } }`,
                { id: orderId },
            );
            expect(order.state).toBe('Cancelled');
            expect(order.totalWithTax).toBe(0);
            expect(order.payments.map((p: { state: string }) => p.state)).toEqual(['Authorized']);
            // The action bar no longer offers to cancel the order. Its menu still holds the entity info.
            await page.getByTestId('action-bar-dropdown-trigger').click();
            const menu = page.locator('[data-slot="dropdown-menu-content"]');
            await expect(menu.getByTestId('entity-info')).toBeVisible();
            await expect(menu.getByRole('menuitem', { name: /^Cancel order$/i })).toHaveCount(0);
        });

        test('should cancel an order awaiting an additional payment when only an authorized payment exists', async ({
            page,
        }) => {
            test.setTimeout(90_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createAuthorizedOrder(page, client, { awaitAdditionalPayment: true });

            await page.goto(`/orders/${orderId}`);
            await expect(page.getByTestId('order-state-control')).toContainText(
                /Arranging additional payment/i,
                { timeout: 10_000 },
            );

            await cancelOrderFromActionBar(page);

            await expect(page.getByTestId('order-state-control')).toContainText(/Cancelled/i, {
                timeout: 10_000,
            });
            const { order } = await client.gql(`query ($id: ID!) { order(id: $id) { state } }`, {
                id: orderId,
            });
            expect(order.state).toBe('Cancelled');
        });

        test('should cancel an order with an authorized payment on a mobile viewport', async ({ page }) => {
            test.setTimeout(90_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createAuthorizedOrder(page, client);

            await page.setViewportSize({ width: 600, height: 900 });
            await page.goto(`/orders/${orderId}`);
            await expect(page.getByTestId('order-state-control')).toContainText(/Payment authorized/i, {
                timeout: 10_000,
            });

            await cancelOrderFromActionBar(page);

            await expect(page.getByTestId('order-state-control')).toContainText(/Cancelled/i, {
                timeout: 10_000,
            });
        });

        // #6037 — "Refund order" must open the refund dialog on a mobile viewport
        test('should open the refund dialog from the action bar menu on a mobile viewport', async ({
            page,
        }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.setViewportSize({ width: 390, height: 844 });
            await page.goto(`/orders/${orderId}`);
            await openRefundDialog(page);

            const dialog = page.getByRole('dialog');
            await expect(dialog).toBeVisible({ timeout: 5_000 });
            await expect(dialog.getByTestId('refund-quantity').first()).toBeVisible();
        });

        test('should offer refund and cancel rather than cancel when a payment is settled', async ({
            page,
        }) => {
            test.setTimeout(60_000);

            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            const orderId = await createPaidOrder(client);

            await page.goto(`/orders/${orderId}`);
            const actionBarEllipsis = page.getByTestId('action-bar-dropdown-trigger');
            await expect(actionBarEllipsis).toBeVisible({ timeout: 10_000 });
            await actionBarEllipsis.click();

            const menu = page.locator('[data-slot="dropdown-menu-content"]');
            await expect(menu.getByRole('menuitem', { name: /Refund/i })).toBeVisible();
            await expect(menu.getByRole('menuitem', { name: /^Cancel order$/i })).toHaveCount(0);
        });
    });

    // OSS-2005 — the order list shows the orders of every Store or of the Store in its filter, and a
    // draft order is created in the Store chosen
    test.describe('Stores', () => {
        // The page ends in the Store, which is deleted afterwards, so it runs in a session of its own
        test('lists the orders of the Store in the filter, and creates a draft order in the Store chosen', async ({
            browser,
        }) => {
            await withOwnSession(browser, async page => {
                test.setTimeout(60_000);
                const fixtures = await ScopeFixtures.open(browser);
                const storeCode = 'e2e-order-list-store';
                const drafts: Array<{ id: string; token: string }> = [];
                const createDraft = async (token: string) => {
                    const { createDraftOrder } = await fixtures.gql(
                        `mutation { createDraftOrder { id code } }`,
                        undefined,
                        token,
                    );
                    drafts.push({ id: createDraftOrder.id, token });
                    return createDraftOrder as { id: string; code: string };
                };
                try {
                    const storeId = await fixtures.createStore(storeCode);
                    const storeOrder = await createDraft(storeCode);
                    const defaultStoreOrder = await createDraft(DEFAULT_STORE_SALES_CHANNEL_TOKEN);
                    const lp = listPage(page);
                    const storeRow = lp.getRows().filter({ hasText: storeOrder.code });
                    const defaultStoreRow = lp.getRows().filter({ hasText: defaultStoreOrder.code });

                    await test.step('Without the filter it lists the orders of every Store, with their Store', async () => {
                        await startInAllStores(page);
                        await lp.goto();
                        await lp.expectLoaded();
                        await expect(storeFilterChip(page)).toHaveCount(0);
                        await expect(storeRow).toContainText(storeCode, { timeout: 15_000 });
                        await expect(defaultStoreRow).toBeVisible();
                    });

                    await test.step('The Store filter lists the orders of a Store, and is in the URL', async () => {
                        await addStoreFilter(page, storeCode);
                        await expect(page).toHaveURL(new RegExp(`[?&]store=${storeId}\\b`));
                        await expect(storeRow).toBeVisible({ timeout: 15_000 });
                        await expect(defaultStoreRow).toBeHidden();
                        // An order opens in its own Store
                        await expect(
                            storeRow.getByRole('link', { name: `Order ${storeOrder.code}` }),
                        ).toHaveAttribute('href', new RegExp(`/orders/${storeOrder.id}\\?store=${storeId}$`));
                    });

                    await test.step('A new draft order in All Stores asks for its Store', async () => {
                        await removeStoreFilter(page);
                        await expect(page).not.toHaveURL(/[?&]store=/);
                        await expect(defaultStoreRow).toBeVisible({ timeout: 15_000 });
                        await lp.newButton.click();
                        const dialog = page.getByTestId('store-picker-dialog');
                        await expect(dialog).toBeVisible();
                        await expect(page.getByTestId('store-picker-confirm')).toBeDisabled();
                        await page.getByTestId(`store-picker-option-${storeCode}`).click();
                        await page.getByTestId('store-picker-confirm').click();
                        await expect(page).toHaveURL(new RegExp(`/orders/draft/[^/?]+\\?store=${storeId}$`), {
                            timeout: 15_000,
                        });
                        await deleteCurrentDraft(page);
                    });
                } finally {
                    for (const draft of drafts) {
                        await fixtures.gql(
                            `mutation ($id: ID!) { deleteDraftOrder(orderId: $id) { result } }`,
                            { id: draft.id },
                            draft.token,
                        );
                    }
                    await fixtures.cleanUp();
                }
            });
        });

        test('offers no "All Stores" to an administrator of several Stores', async ({ browser }) => {
            const fixtures = await ScopeFixtures.open(browser);
            try {
                const firstStoreId = await fixtures.createStore('e2e-order-list-first');
                const secondStoreId = await fixtures.createStore('e2e-order-list-second');
                const roleId = await fixtures.createRole({
                    code: 'e2e-order-list-role',
                    description: 'Order list',
                    permissions: ['ReadOrder', 'CreateOrder'],
                });
                await fixtures.createAdministrator('e2e-order-list-admin', [
                    { roleId, scope: { kind: 'STORE', storeId: firstStoreId } },
                    { roleId, scope: { kind: 'STORE', storeId: secondStoreId } },
                ]);
                const { page, close } = await fixtures.signIn(browser, 'e2e-order-list-admin@test.com');
                try {
                    await page.goto('/orders');
                    await openNewStoreFilter(page);
                    // The Dashboard works in one of the two Stores, so the filter offers the other one
                    await expect(page.getByRole('option', { name: /^e2e-order-list-/ })).toHaveCount(1);
                    await expect(page.getByRole('option', { name: 'All Stores' })).toHaveCount(0);
                } finally {
                    await close();
                }
            } finally {
                await fixtures.cleanUp();
            }
        });
    });

    test.describe('Seller orders', () => {
        test('a two-seller order shows two seller orders named by Seller, opens the seller order page, and filters by Seller on the order list', async ({
            browser,
            page,
        }) => {
            const fixtures = await ScopeFixtures.open(browser);
            const client = new VendureAdminClient(page, {
                salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            });
            await client.login();
            try {
                const acmeSellerId = await fixtures.createSeller('Acme Goods');
                const boltSellerId = await fixtures.createSeller('Bolt Supplies');

                const aggregateOrderId = await createPaidOrder(client);
                const acmeOrderId = await createPaidOrder(client);
                const boltOrderId = await createPaidOrder(client);

                for (const [orderId, sellerId] of [
                    [acmeOrderId, acmeSellerId],
                    [boltOrderId, boltSellerId],
                ] as const) {
                    await client.gql(
                        `mutation ($orderId: ID!, $aggregateOrderId: ID!, $sellerId: ID!) {
                            e2eLinkSellerOrder(
                                orderId: $orderId
                                aggregateOrderId: $aggregateOrderId
                                sellerId: $sellerId
                            ) { id }
                        }`,
                        { orderId, aggregateOrderId, sellerId },
                    );
                }

                const { order: acmeOrder } = await client.gql(
                    `query ($id: ID!) { order(id: $id) { code } }`,
                    {
                        id: acmeOrderId,
                    },
                );
                const { order: boltOrder } = await client.gql(
                    `query ($id: ID!) { order(id: $id) { code } }`,
                    {
                        id: boltOrderId,
                    },
                );

                await test.step('Aggregate order detail shows both seller orders named by Seller', async () => {
                    await page.goto(`/orders/${aggregateOrderId}`);
                    await expect(page.getByText('Seller orders')).toBeVisible({ timeout: 15_000 });
                    await expect(page.getByText('Acme Goods')).toBeVisible();
                    await expect(page.getByText('Bolt Supplies')).toBeVisible();
                    await expect(page.getByRole('link', { name: acmeOrder.code })).toBeVisible();
                    await expect(page.getByRole('link', { name: boltOrder.code })).toBeVisible();

                    await saveScreenshot(page, 'b3-seller-orders-card');
                });

                await test.step('Seller order page opens and names its Seller', async () => {
                    await page.getByRole('link', { name: acmeOrder.code }).click();
                    await expect(page).toHaveURL(
                        new RegExp(`/orders/${aggregateOrderId}/seller-orders/${acmeOrderId}`),
                        { timeout: 15_000 },
                    );
                    // The page title is for screen readers: it names the seller order and its Seller
                    const title = page.getByRole('heading', { level: 1 });
                    await expect(title).toContainText('Seller order', { timeout: 15_000 });
                    await expect(title).toContainText('Acme Goods');
                });

                await test.step('Orders list shows the Seller column and filters by Seller', async () => {
                    const lp = new BaseListPage(page, {
                        path: '/orders',
                        title: 'Orders',
                        newButtonLabel: 'Draft order',
                        newButtonRole: 'button',
                    });
                    await lp.goto();
                    await lp.expectLoaded();

                    await expect(
                        lp.dataTable.locator('thead th').filter({ hasText: /^Seller$/ }),
                    ).toBeVisible();
                    const acmeRow = lp.getRows().filter({ hasText: acmeOrder.code });
                    const boltRow = lp.getRows().filter({ hasText: boltOrder.code });
                    await expect(acmeRow).toContainText('Acme Goods');
                    await expect(boltRow).toContainText('Bolt Supplies');

                    await saveScreenshot(page, 'b3-order-list-seller-column');

                    await lp.openAddFilterMenu();
                    await page.getByRole('menuitem', { name: /^Seller$/i }).click();
                    await page.getByRole('option', { name: 'Acme Goods' }).click();
                    await page.keyboard.press('Escape');

                    await expect(acmeRow).toBeVisible({ timeout: 15_000 });
                    await expect(boltRow).toBeHidden({ timeout: 15_000 });
                });
            } finally {
                await fixtures.cleanUp();
            }
        });
    });

    // OSS-2005 — the customer of an order opens in the order's Store, which reads the customer in
    // the customer pool of that Store
    test.describe('Customer pools', () => {
        test("opens the customer of an order in the order's Store", async ({ browser }) => {
            test.setTimeout(60_000);
            const fixtures = await ScopeFixtures.open(browser);
            const suffix = Date.now().toString(36);
            const storeCode = `e2e-pool-orders-${suffix}`;
            const customerName = `Pool Customer${suffix}`;
            let draftId: string | undefined;
            let customerId: string | undefined;
            try {
                const poolId = await fixtures.createCustomerPool(`e2e-pool-orders-${suffix}`);
                const storeId = await fixtures.createStore(storeCode, { poolId });
                const defaultStoreId = await fixtures.defaultStoreId();
                const { createDraftOrder } = await fixtures.gql(
                    `mutation { createDraftOrder { id } }`,
                    undefined,
                    storeCode,
                );
                draftId = createDraftOrder.id as string;
                const { setCustomerForDraftOrder } = await fixtures.gql(
                    `mutation ($orderId: ID!, $input: CreateCustomerInput!) {
                        setCustomerForDraftOrder(orderId: $orderId, input: $input) {
                            ... on Order { customer { id } }
                            ... on ErrorResult { message }
                        }
                    }`,
                    {
                        orderId: draftId,
                        input: {
                            firstName: 'Pool',
                            lastName: `Customer${suffix}`,
                            emailAddress: `pool-orders-${suffix}@test.com`,
                        },
                    },
                    storeCode,
                );
                customerId = setCustomerForDraftOrder.customer.id as string;
                // An administrator of both Stores works in the default Store, whose pool is another
                const roleId = await fixtures.createRole({
                    code: `e2e-pool-orders-${suffix}`,
                    description: 'Orders and customers',
                    permissions: ['ReadOrder', 'UpdateOrder', 'ReadCustomer'],
                });
                await fixtures.createAdministrator(`e2e-pool-orders-${suffix}`, [
                    { roleId, scope: { kind: 'STORE', storeId: defaultStoreId } },
                    { roleId, scope: { kind: 'STORE', storeId } },
                ]);
                const { page, close } = await fixtures.signIn(browser, `e2e-pool-orders-${suffix}@test.com`);
                try {
                    await page.goto(`/orders/draft/${draftId}?store=${storeId}`);
                    await page.getByRole('link', { name: customerName }).click();

                    await expect(page).toHaveURL(new RegExp(`/customers/${customerId}\\?store=`));
                    await expect(page.getByRole('heading', { name: customerName })).toBeVisible();
                } finally {
                    await close();
                }
            } finally {
                if (draftId) {
                    await fixtures.gql(
                        `mutation ($orderId: ID!) { deleteDraftOrder(orderId: $orderId) { result } }`,
                        { orderId: draftId },
                        storeCode,
                    );
                }
                if (customerId) {
                    await fixtures.gql(
                        `mutation ($id: ID!) { deleteCustomer(id: $id) { result } }`,
                        { id: customerId },
                        storeCode,
                    );
                }
                await fixtures.cleanUp();
            }
        });
    });
});

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Creates a paid order and adds a fulfillment, returning the order ID
 * in "Fulfilled" state.
 */
async function createFulfilledOrder(client: VendureAdminClient): Promise<string> {
    const orderId = await createPaidOrder(client);

    // Add fulfillment to the order
    const { order } = await client.gql(`query ($id: ID!) { order(id: $id) { lines { id } } }`, {
        id: orderId,
    });

    const { fulfillmentHandlers } = await client.gql(`query { fulfillmentHandlers { code } }`);

    await client.gql(
        `
        mutation ($input: FulfillOrderInput!) {
            addFulfillmentToOrder(input: $input) {
                ... on Fulfillment { id state }
                ... on ErrorResult { errorCode message }
            }
        }
    `,
        {
            input: {
                lines: order.lines.map((line: { id: string }) => ({
                    orderLineId: line.id,
                    quantity: 1,
                })),
                handler: {
                    code: fulfillmentHandlers[0].code,
                    arguments: [
                        { name: 'method', value: 'test-method' },
                        { name: 'trackingCode', value: '' },
                    ],
                },
            },
        },
    );

    return orderId;
}

/**
 * Deletes the draft order currently open in the page. A test may leave a popover or
 * combobox open over the page, so dismiss that first or the delete button is not clickable.
 */
async function deleteCurrentDraft(page: Page) {
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /Delete draft/i }).click();
    await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Delete draft' }).click();
    await expect(page).not.toHaveURL(/\/draft\//, { timeout: 15_000 });
}

/**
 * Creates a draft order with a customer, one line and a shipping address, but no
 * shipping method, and returns its ID.
 */
async function createDraftOrderWithAddress(client: VendureAdminClient): Promise<string> {
    const { createDraftOrder } = await client.gql(`mutation { createDraftOrder { id } }`);
    const orderId: string = createDraftOrder.id;
    const { customers } = await client.gql(`query { customers(options: { take: 1 }) { items { id } } }`);
    await client.gql(
        `mutation ($orderId: ID!, $customerId: ID!) {
            setCustomerForDraftOrder(orderId: $orderId, customerId: $customerId) {
                ... on Order { id } ... on ErrorResult { errorCode message }
            }
        }`,
        { orderId, customerId: customers.items[0].id },
    );
    const { productVariants } = await client.gql(
        `query { productVariants(options: { take: 1 }) { items { id } } }`,
    );
    await client.gql(
        `mutation ($orderId: ID!, $variantId: ID!) {
            addItemToDraftOrder(orderId: $orderId, input: { productVariantId: $variantId, quantity: 1 }) {
                ... on Order { id } ... on ErrorResult { errorCode message }
            }
        }`,
        { orderId, variantId: productVariants.items[0].id },
    );
    await client.gql(
        `mutation ($orderId: ID!) {
            setDraftOrderShippingAddress(orderId: $orderId, input: {
                fullName: "Test User", streetLine1: "123 Main St", city: "London", countryCode: "GB"
            }) { id }
        }`,
        { orderId },
    );
    return orderId;
}

/**
 * Creates a draft order with one unit of the variant with the given SKU. With `complete`, it also
 * sets a customer, a shipping address and a shipping method, so only the prices can stop it from
 * being completed.
 */
async function createDraftOrderWithVariant(
    client: VendureAdminClient,
    sku: string,
    options: { complete?: boolean } = {},
): Promise<string> {
    const { createDraftOrder } = await client.gql(`mutation { createDraftOrder { id } }`);
    const orderId: string = createDraftOrder.id;
    const { productVariants } = await client.gql(
        `query ($sku: String!) { productVariants(options: { filter: { sku: { eq: $sku } } }) { items { id } } }`,
        { sku },
    );
    await client.gql(
        `mutation ($orderId: ID!, $variantId: ID!) {
            addItemToDraftOrder(orderId: $orderId, input: { productVariantId: $variantId, quantity: 1 }) {
                ... on Order { id } ... on ErrorResult { errorCode message }
            }
        }`,
        { orderId, variantId: productVariants.items[0].id },
    );
    if (options.complete) {
        const { customers } = await client.gql(`query { customers(options: { take: 1 }) { items { id } } }`);
        await client.gql(
            `mutation ($orderId: ID!, $customerId: ID!) {
                setCustomerForDraftOrder(orderId: $orderId, customerId: $customerId) {
                    ... on Order { id } ... on ErrorResult { errorCode message }
                }
            }`,
            { orderId, customerId: customers.items[0].id },
        );
        await client.gql(
            `mutation ($orderId: ID!) {
                setDraftOrderShippingAddress(orderId: $orderId, input: {
                    fullName: "Test User", streetLine1: "123 Main St", city: "London", countryCode: "GB"
                }) { id }
            }`,
            { orderId },
        );
        const { eligibleShippingMethodsForDraftOrder: methods } = await client.gql(
            `query ($orderId: ID!) { eligibleShippingMethodsForDraftOrder(orderId: $orderId) { id } }`,
            { orderId },
        );
        await client.gql(
            `mutation ($orderId: ID!, $methodId: ID!) {
                setDraftOrderShippingMethod(orderId: $orderId, shippingMethods: [{ shippingMethodId: $methodId }]) {
                    ... on Order { id } ... on ErrorResult { errorCode message }
                }
            }`,
            { orderId, methodId: methods[0].id },
        );
    }
    return orderId;
}

/**
 * Creates a paid order with one `E2E_KIT` and returns its id.
 */
async function createPaidKitOrder(client: VendureAdminClient): Promise<string> {
    await ensureTestPaymentMethod(client);
    const orderId = await createDraftOrderWithVariant(client, E2E_KIT.sku, { complete: true });
    await client.gql(
        `mutation ($orderId: ID!) {
            transitionOrderToState(id: $orderId, state: "ArrangingPayment") {
                ... on Order { id } ... on OrderStateTransitionError { errorCode message transitionError }
            }
        }`,
        { orderId },
    );
    await client.gql(
        `mutation ($orderId: ID!) {
            addManualPaymentToOrder(input: {
                orderId: $orderId, method: "test-payment", transactionId: "e2e-kit-tx-${orderId}", metadata: {}
            }) { ... on Order { id } ... on ErrorResult { errorCode message } }
        }`,
        { orderId },
    );
    return orderId;
}

async function deleteDraftOrder(client: VendureAdminClient, orderId: string) {
    await client.gql(`mutation ($orderId: ID!) { deleteDraftOrder(orderId: $orderId) { result } }`, {
        orderId,
    });
}

async function ensureTestPaymentMethod(client: VendureAdminClient) {
    // Ensure `test-payment` exists. Filter by code rather than checking for an empty
    // list: `payment-methods.spec.ts` creates its own method, and specs run in parallel,
    // so an unfiltered list can be non-empty without `test-payment` in it.
    const { paymentMethods } = await client.gql(
        `query { paymentMethods(options: { filter: { code: { eq: "test-payment" } } }) { items { id } } }`,
    );
    if (paymentMethods.items.length === 0) {
        await client.gql(`
            mutation {
                createPaymentMethod(input: {
                    code: "test-payment"
                    enabled: true
                    handler: {
                        code: "dummy-payment-handler",
                        arguments: [{ name: "automaticSettle", value: "true" }]
                    }
                    translations: [{ languageCode: en, name: "Test Payment", description: "" }]
                }) { id }
            }
        `);
    }
}

/**
 * Creates a payment method (idempotent), builds an order via the
 * Admin API, and returns the order ID.
 */
async function createNewOrder(client: VendureAdminClient) {
    await ensureTestPaymentMethod(client);

    // Ensure `test-shipping` exists, for the same reason: `shipping-methods.spec.ts` creates
    // and deletes methods in parallel, so the seeded methods are not reliable here.
    const { shippingMethods } = await client.gql(
        `query { shippingMethods(options: { filter: { code: { eq: "test-shipping" } } }) { items { id } } }`,
    );
    let shippingMethodId: string | undefined = shippingMethods.items[0]?.id;
    if (!shippingMethodId) {
        const { createShippingMethod } = await client.gql(`
            mutation {
                createShippingMethod(input: {
                    code: "test-shipping"
                    fulfillmentHandler: "manual-fulfillment"
                    checker: {
                        code: "default-shipping-eligibility-checker",
                        arguments: [{ name: "orderMinimum", value: "0" }]
                    }
                    calculator: {
                        code: "default-shipping-calculator",
                        arguments: [
                            { name: "rate", value: "500" }
                            { name: "taxRate", value: "0" }
                            { name: "includesTax", value: "auto" }
                        ]
                    }
                    translations: [{ languageCode: en, name: "Order Spec Shipping", description: "" }]
                }) { id }
            }
        `);
        shippingMethodId = createShippingMethod.id;
    }

    const { createDraftOrder } = await client.gql(`mutation { createDraftOrder { id } }`);
    const orderId: string = createDraftOrder.id;

    const { customers } = await client.gql(`query { customers(options: { take: 1 }) { items { id } } }`);
    await client.gql(
        `
        mutation ($orderId: ID!, $customerId: ID!) {
            setCustomerForDraftOrder(orderId: $orderId, customerId: $customerId) {
                ... on Order { id } ... on ErrorResult { errorCode message }
            }
        }
    `,
        { orderId, customerId: customers.items[0].id },
    );

    const { productVariants } = await client.gql(
        `query { productVariants(options: { take: 1 }) { items { id } } }`,
    );
    await client.gql(
        `
        mutation ($orderId: ID!, $variantId: ID!) {
            addItemToDraftOrder(orderId: $orderId, input: {
                productVariantId: $variantId, quantity: 1
            }) { ... on Order { id } ... on ErrorResult { errorCode message } }
        }
    `,
        { orderId, variantId: productVariants.items[0].id },
    );

    await client.gql(
        `
        mutation ($orderId: ID!) {
            setDraftOrderShippingAddress(orderId: $orderId, input: {
                fullName: "Test User", streetLine1: "123 Main St",
                city: "London", countryCode: "GB"
            }) { id }
        }
    `,
        { orderId },
    );

    const { eligibleShippingMethodsForDraftOrder: methods } = await client.gql(
        `
        query ($orderId: ID!) {
            eligibleShippingMethodsForDraftOrder(orderId: $orderId) { id }
        }
    `,
        { orderId },
    );
    if (!methods.some((method: { id: string }) => method.id === shippingMethodId)) {
        throw new Error(
            `The test-shipping method (${shippingMethodId}) is not eligible for draft order ${orderId}.`,
        );
    }
    await client.gql(
        `
        mutation ($orderId: ID!, $methodId: ID!) {
            setDraftOrderShippingMethod(orderId: $orderId, shippingMethods: [{ shippingMethodId: $methodId }]) {
                ... on Order { id } ... on ErrorResult { errorCode message }
            }
        }
    `,
        { orderId, methodId: shippingMethodId },
    );

    await client.gql(
        `
        mutation ($id: ID!) {
            transitionOrderToState(id: $id, state: "ArrangingPayment") {
                ... on Order { id state }
                ... on OrderStateTransitionError { errorCode message transitionError }
            }
        }
    `,
        { id: orderId },
    );

    return orderId;
}

/**
 * Creates a payment method (idempotent), builds a fully-paid order via the
 * Admin API, and returns the order ID in "PaymentSettled" state.
 */
async function createPaidOrder(client: VendureAdminClient): Promise<string> {
    const orderId = await createNewOrder(client);

    await client.gql(
        `
        mutation ($orderId: ID!) {
            addManualPaymentToOrder(input: {
                orderId: $orderId, method: "test-payment",
                transactionId: "e2e-test-tx-${orderId}", metadata: {}
            }) { ... on Order { id state } ... on ErrorResult { errorCode message } }
        }
    `,
        { orderId },
    );

    return orderId;
}

/**
 * Creates a paid order, then (while in "Modifying") increases its single line's
 * quantity from 1 to 2 and settles the additional payment. Returns the order ID in
 * "PaymentSettled" state with orderPlacedQuantity=1 and current quantity=2.
 */
async function createOrderWithIncreasedLineQuantity(client: VendureAdminClient): Promise<string> {
    const orderId = await createPaidOrder(client);

    // Transition helper that fails loudly at the real boundary, so a broken flow
    // surfaces here rather than as a confusing later assertion failure.
    const transition = async (state: string) => {
        const { transitionOrderToState } = await client.gql(
            `
            mutation ($id: ID!, $state: String!) {
                transitionOrderToState(id: $id, state: $state) {
                    ... on Order { id state }
                    ... on OrderStateTransitionError { errorCode message transitionError }
                }
            }
        `,
            { id: orderId, state },
        );
        if (transitionOrderToState?.errorCode) {
            throw new Error(
                `transition to ${state} failed: ${String(transitionOrderToState.errorCode)} ${String(transitionOrderToState.message)}`,
            );
        }
    };

    await transition('Modifying');

    const { order } = await client.gql(`query ($id: ID!) { order(id: $id) { lines { id } } }`, {
        id: orderId,
    });

    const { modifyOrder } = await client.gql(
        `
        mutation ($input: ModifyOrderInput!) {
            modifyOrder(input: $input) {
                ... on Order { id }
                ... on ErrorResult { errorCode message }
            }
        }
    `,
        {
            input: {
                dryRun: false,
                orderId,
                adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 2 }],
            },
        },
    );
    if (modifyOrder.errorCode) {
        throw new Error(
            `modifyOrder failed: ${String(modifyOrder.errorCode)} ${String(modifyOrder.message)}`,
        );
    }

    await transition('ArrangingAdditionalPayment');

    const { addManualPaymentToOrder } = await client.gql(
        `
        mutation ($orderId: ID!) {
            addManualPaymentToOrder(input: {
                orderId: $orderId, method: "test-payment",
                transactionId: "e2e-additional-tx-${orderId}", metadata: {}
            }) { ... on Order { id state } ... on ErrorResult { errorCode message } }
        }
    `,
        { orderId },
    );
    if (addManualPaymentToOrder.errorCode) {
        throw new Error(
            `addManualPaymentToOrder failed: ${String(addManualPaymentToOrder.errorCode)} ${String(addManualPaymentToOrder.message)}`,
        );
    }

    await transition('PaymentSettled');

    return orderId;
}

/**
 * Creates a fully-paid order and transitions it to the "Modifying" state.
 */
async function createModifyingOrder(page: Page): Promise<string> {
    const client = new VendureAdminClient(page, { salesChannelToken: DEFAULT_STORE_SALES_CHANNEL_TOKEN });
    await client.login();
    const orderId = await createPaidOrder(client);

    await client.gql(
        `
        mutation ($id: ID!) {
            transitionOrderToState(id: $id, state: "Modifying") {
                ... on Order { id state }
                ... on OrderStateTransitionError { errorCode message transitionError }
            }
        }
    `,
        { id: orderId },
    );

    return orderId;
}

async function confirmQuantityChangeAnsweredWith(page: Page, confirmResponse: object): Promise<string> {
    const orderId = await createModifyingOrder(page);

    await page.route('**/admin-api**', async route => {
        const postData = route.request().postData() ?? '';
        if (postData.includes('mutation ModifyOrder(') && postData.includes('"dryRun":false')) {
            await route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify(confirmResponse),
            });
            return;
        }
        await route.fallback();
    });

    await page.goto(`/orders/${orderId}/modify`);
    await expect(page.getByRole('heading', { name: 'Modify order' })).toBeVisible({ timeout: 10_000 });

    const quantityInput = page.getByTestId('order-line-quantity').first();
    await quantityInput.fill('2');
    await quantityInput.press('Enter');
    await page.getByRole('button', { name: /Preview/i }).click();

    const confirmButton = page.getByRole('dialog').getByRole('button', { name: 'Apply changes' });
    await expect(confirmButton).toBeEnabled({ timeout: 10_000 });
    await confirmButton.click();

    return orderId;
}

async function createAuthorizedOrder(
    page: Page,
    client: VendureAdminClient,
    options: { awaitAdditionalPayment?: boolean } = {},
): Promise<string> {
    const methodCode = 'test-authorize-payment';
    const { paymentMethods } = await client.gql(
        `query ($code: String!) { paymentMethods(options: { filter: { code: { eq: $code } } }) { items { id } } }`,
        { code: methodCode },
    );
    if (paymentMethods.items.length === 0) {
        await client.gql(
            `
            mutation ($code: String!) {
                createPaymentMethod(input: {
                    code: $code
                    enabled: true
                    handler: {
                        code: "dummy-payment-handler",
                        arguments: [{ name: "automaticSettle", value: "false" }]
                    }
                    translations: [{ languageCode: en, name: "Test Authorize Payment", description: "" }]
                }) { id }
            }
        `,
            { code: methodCode },
        );
    }

    const { productVariants } = await client.gql(
        `query { productVariants(options: { take: 1, filter: { enabled: { eq: true } } }) { items { id } } }`,
    );

    let shopToken: string | null = null;
    const shopGql = async (query: string, variables?: Record<string, unknown>) => {
        const response = await page.request.post(`http://localhost:${VENDURE_PORT}/shop-api`, {
            // Other tests add Stores, so the request names the default SalesChannel (the default
            // Channel token of the e2e config)
            headers: {
                'vendure-sales-channel-token': DEFAULT_STORE_SALES_CHANNEL_TOKEN,
                ...(shopToken ? { Authorization: `Bearer ${shopToken}` } : {}),
            },
            data: { query, variables },
        });
        shopToken = response.headers()['vendure-auth-token'] ?? shopToken;
        const json = await response.json();
        if (json.errors?.length) {
            throw new Error(`Shop API error: ${String(json.errors[0].message)}`);
        }
        const failure = Object.values<{ errorCode?: string; message?: string }>(json.data).find(
            result => result?.errorCode,
        );
        if (failure) {
            throw new Error(`Shop API ${String(failure.errorCode)}: ${String(failure.message)}`);
        }
        return json.data;
    };

    await shopGql(
        `mutation ($id: ID!) {
            addItemToOrder(productVariantId: $id, quantity: 1) {
                ... on Order { id } ... on ErrorResult { errorCode message }
            }
        }`,
        { id: productVariants.items[0].id },
    );
    await shopGql(
        `mutation {
            setCustomerForOrder(input: {
                emailAddress: "authorized-order@example.com", firstName: "Authorized", lastName: "Order"
            }) { ... on Order { id } ... on ErrorResult { errorCode message } }
        }`,
    );
    await shopGql(
        `mutation {
            setOrderShippingAddress(input: {
                fullName: "Test User", streetLine1: "123 Main St", city: "London", countryCode: "GB"
            }) { ... on Order { id } ... on ErrorResult { errorCode message } }
        }`,
    );
    const { eligibleShippingMethods } = await shopGql(`query { eligibleShippingMethods { id } }`);
    await shopGql(
        `mutation ($shippingMethods: [ShippingMethodSelectionInput!]!) {
            setOrderShippingMethod(shippingMethods: $shippingMethods) {
                ... on Order { id } ... on ErrorResult { errorCode message }
            }
        }`,
        { shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }] },
    );
    await shopGql(
        `mutation {
            transitionOrderToState(state: "ArrangingPayment") {
                ... on Order { id } ... on ErrorResult { errorCode message }
            }
        }`,
    );
    const { addPaymentToOrder } = await shopGql(
        `mutation ($method: String!) {
            addPaymentToOrder(input: { method: $method, metadata: {} }) {
                ... on Order { id state } ... on ErrorResult { errorCode message }
            }
        }`,
        { method: methodCode },
    );
    const orderId: string = addPaymentToOrder.id;

    if (options.awaitAdditionalPayment) {
        const transition = async (state: string) => {
            const { transitionOrderToState } = await client.gql(
                `
                mutation ($id: ID!, $state: String!) {
                    transitionOrderToState(id: $id, state: $state) {
                        ... on Order { id state }
                        ... on OrderStateTransitionError { errorCode message transitionError }
                    }
                }
            `,
                { id: orderId, state },
            );
            if (transitionOrderToState?.errorCode) {
                throw new Error(
                    `transition to ${state} failed: ${String(transitionOrderToState.errorCode)} ${String(transitionOrderToState.message)}`,
                );
            }
        };
        await transition('Modifying');
        const { order } = await client.gql(`query ($id: ID!) { order(id: $id) { lines { id } } }`, {
            id: orderId,
        });
        const { modifyOrder } = await client.gql(
            `
            mutation ($input: ModifyOrderInput!) {
                modifyOrder(input: $input) {
                    ... on Order { id }
                    ... on ErrorResult { errorCode message }
                }
            }
        `,
            {
                input: {
                    dryRun: false,
                    orderId,
                    adjustOrderLines: [{ orderLineId: order.lines[0].id, quantity: 2 }],
                },
            },
        );
        if (modifyOrder.errorCode) {
            throw new Error(
                `modifyOrder failed: ${String(modifyOrder.errorCode)} ${String(modifyOrder.message)}`,
            );
        }
        await transition('ArrangingAdditionalPayment');
    }

    return orderId;
}

async function cancelOrderFromActionBar(page: Page) {
    const actionBarEllipsis = page.getByTestId('action-bar-dropdown-trigger');
    await expect(actionBarEllipsis).toBeVisible({ timeout: 10_000 });
    await actionBarEllipsis.click();

    const menu = page.locator('[data-slot="dropdown-menu-content"]');
    await expect(menu.getByRole('menuitem', { name: /Refund/i })).toHaveCount(0);
    await menu.getByRole('menuitem', { name: /^Cancel order$/i }).click();

    const dialog = page.locator('[role="alertdialog"]');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: /^Cancel order$/i }).click();
}

/**
 * Matches the response to the order detail page's `GetOrder` query.
 */
function isOrderDetailResponse(response: Response) {
    return response.request().postData()?.includes('query GetOrder(') ?? false;
}

async function getOrderLineQuantities(client: VendureAdminClient, orderId: string) {
    const { order } = await client.gql(`query ($id: ID!) { order(id: $id) { lines { id quantity } } }`, {
        id: orderId,
    });
    return order.lines as Array<{ id: string; quantity: number }>;
}

/** Reads the refund amount of a payment, which stays empty until the server has calculated the total. */
async function readRefundAmount(paymentRow: Locator) {
    const amount = paymentRow.getByTestId('refund-target-amount');
    await expect(amount).not.toHaveValue('');
    return amount.inputValue();
}

/**
 * Opens the refund dialog, refunds one unit of the first line with "cancel" left checked, and moves
 * the whole refund from the original payment to the given destination.
 */
async function allocateWholeRefundToDestination(page: Page, destinationCode: string) {
    await openRefundDialog(page);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible({ timeout: 5_000 });

    await dialog.getByTestId('refund-quantity').first().fill('1');
    await dialog.getByRole('combobox').click();
    await page.getByRole('option').first().click();

    const paymentRow = dialog.getByTestId(/^refund-target-payment-/);
    const fullAmount = await readRefundAmount(paymentRow);
    await paymentRow.getByRole('checkbox').uncheck();
    await dialog
        .getByTestId(`refund-target-${destinationCode}`)
        .getByTestId('refund-target-amount')
        .fill(fullAmount);
    await expect(dialog.getByText(/Allocated refund amounts must equal refund total/i)).toHaveCount(0);
    return dialog;
}

/**
 * Opens the refund dialog from the order detail page via the action bar dropdown.
 */
async function openRefundDialog(page: Page) {
    const actionBarEllipsis = page.getByTestId('action-bar-dropdown-trigger');
    await expect(actionBarEllipsis).toBeVisible({ timeout: 10_000 });
    await actionBarEllipsis.click();

    const menu = page.locator('[data-slot="dropdown-menu-content"]');
    await menu
        .getByText(/Refund/i)
        .first()
        .click();
}

const SAVED_VIEWS_KEYS = {
    user: 'vendure.dashboard.userSavedViews',
    global: 'vendure.dashboard.globalSavedViews',
};

/**
 * Serves the settings-store queries from an in-memory store. With `canManageGlobalViews`,
 * the current user also gets the permission to manage global views. With
 * `failSavedViewWrites`, writes of saved views fail as the server reports them.
 */
async function mockSettingsStore(
    page: Page,
    options: {
        userViews?: unknown[];
        globalViews?: unknown[];
        canManageGlobalViews?: boolean;
        failSavedViewWrites?: boolean;
    } = {},
): Promise<SettingsStore> {
    const store: SettingsStore = {};
    if (options.userViews) {
        store[SAVED_VIEWS_KEYS.user] = { 'order-list': { 'list-table': options.userViews } };
    }
    if (options.globalViews) {
        store[SAVED_VIEWS_KEYS.global] = { 'order-list': { 'list-table': options.globalViews } };
    }
    await serveSettingsStore(page, store, {
        rejectWrite: key => !!options.failSavedViewWrites && Object.values(SAVED_VIEWS_KEYS).includes(key),
    });
    if (!options.canManageGlobalViews) {
        return store;
    }
    await page.route('**/admin-api**', async route => {
        const request = route.request();
        const body = request.method() === 'POST' ? request.postDataJSON() : undefined;
        const query: string = body?.query ?? '';
        if (query.includes('CurrentUserInformation')) {
            const response = await route.fetch();
            const json = await response.json();
            const scopes = json.data?.me?.scopes;
            if (Array.isArray(scopes?.global)) {
                scopes.global.push('WriteDashboardGlobalViews');
            }
            for (const storeScope of scopes?.stores ?? []) {
                storeScope.permissions.push('WriteDashboardGlobalViews');
            }
            return route.fulfill({ response, json });
        }
        return route.fallback();
    });
    return store;
}

function savedViews(store: SettingsStore, scope: 'user' | 'global'): Array<Record<string, unknown>> {
    const views = store[SAVED_VIEWS_KEYS[scope]] as
        | Record<string, Record<string, Array<Record<string, unknown>>>>
        | undefined;
    return views?.['order-list']?.['list-table'] ?? [];
}

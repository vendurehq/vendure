import { type Page, expect, test } from '@playwright/test';

import { DEFAULT_STORE_ID, DEFAULT_STORE_SALES_CHANNEL_TOKEN, VENDURE_PORT } from '../../constants.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { createBackToListSuite, deleteCustomer } from '../../utils/back-to-list-suite.js';
import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

createCrudTestSuite({
    entityName: 'customer',
    entityNamePlural: 'customers',
    listPath: '/customers',
    // The "new" page creates the customer in this Store. The list shows the customers of every Store.
    search: () => `?store=${DEFAULT_STORE_ID}`,
    listTitle: 'Customers',
    newButtonLabel: 'New Customer',
    newPageTitle: 'New customer',
    createFields: [
        { label: 'First name', value: 'E2E' },
        { label: 'Last name', value: 'TestCustomer' },
        { label: 'Email address', value: 'e2e-test-customer@example.com' },
    ],
    searchTerm: 'TestCustomer',
    updateFields: [{ label: 'Last name', value: 'TestCustomerUpdated' }],
});

createBackToListSuite({
    title: 'Customers',
    path: '/customers',
    searchPlaceholder: 'Search customers...',
    query: 'GetCustomerList',
    search: {
        sort: 'emailAddress',
        filters: JSON.stringify([{ id: 'emailAddress', value: { contains: '@example.com' } }]),
    },
    detailPath: /\/customers\/[^/]+$/,
    permissions: ['ReadCustomer'],
    create: async (_, customerId) => customerId,
    remove: deleteCustomer,
});

// #5080 - a whitespace-only first name must be rejected by the form instead of being saved
test('should block creating a customer with a blank first name', async ({ page }) => {
    await page.goto('/customers/new');
    const field = page
        .getByRole('main')
        .locator('[data-slot="field"]')
        .filter({ has: page.locator('[data-slot="field-label"]').getByText('First name', { exact: true }) });
    await field.getByRole('textbox').fill('   ');

    await expect(field.getByText('This field cannot be blank')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeDisabled();
});

/** Registers a customer in the storefront with only an email address. */
async function registerWithoutName(client: VendureAdminClient, page: Page, emailAddress: string) {
    const registration = await page.request.post(`http://localhost:${VENDURE_PORT}/shop-api`, {
        // Other tests add Stores, so the request names the default SalesChannel
        headers: { 'vendure-sales-channel-token': DEFAULT_STORE_SALES_CHANNEL_TOKEN },
        data: {
            query: `mutation ($input: RegisterCustomerInput!) {
                registerCustomerAccount(input: $input) {
                    __typename
                    ... on ErrorResult { message }
                }
            }`,
            variables: { input: { emailAddress, password: 'test-password' } },
        },
    });
    expect((await registration.json()).data.registerCustomerAccount.__typename).toBe('Success');

    const { customers } = await client.gql(
        `query ($email: String!) {
            customers(options: { filter: { emailAddress: { eq: $email } } }) {
                items { id firstName lastName }
            }
        }`,
        { email: emailAddress },
    );
    return customers.items[0];
}

// #5080 - a customer who registered without a name stores blank names, and must stay editable
test('should save a phone-only edit of a customer registered without a name', async ({ page }) => {
    const client = new VendureAdminClient(page);
    await client.login();
    const customer = await registerWithoutName(client, page, `registered-no-name-${Date.now()}@example.com`);
    expect(customer).toMatchObject({ firstName: '', lastName: '' });

    await page.goto(`/customers/${String(customer.id)}`);
    await page.getByLabel('Phone number').fill('+43 123 456');
    await page.getByRole('button', { name: 'Update' }).click();
    await expect(page.getByText('Successfully updated customer')).toBeVisible();

    const { customer: updated } = await client.gql(`query ($id: ID!) { customer(id: $id) { phoneNumber } }`, {
        id: customer.id,
    });
    expect(updated.phoneNumber).toBe('+43 123 456');
});

// OSS-2110 — the link and the page title of a customer without a name were blank
test('should show the email address of a customer without a name', async ({ page }) => {
    const emailAddress = `no-name-${Date.now()}@example.com`;
    const client = new VendureAdminClient(page);
    await client.login();
    const customer = await registerWithoutName(client, page, emailAddress);
    const { createCustomerGroup } = await client.gql(
        `mutation ($input: CreateCustomerGroupInput!) { createCustomerGroup(input: $input) { id } }`,
        { input: { name: emailAddress, customerIds: [customer.id] } },
        DEFAULT_STORE_SALES_CHANNEL_TOKEN,
    );
    try {
        await page.goto(`/customer-groups/${String(createCustomerGroup.id)}`);
        await expect(page.getByRole('table').getByRole('link', { name: emailAddress })).toBeVisible();

        const list = new BaseListPage(page, {
            path: '/customers',
            title: 'Customers',
            newButtonLabel: 'New Customer',
        });
        await list.goto();
        await list.expectLoaded();
        await list.search(emailAddress);
        await page.getByRole('table').getByRole('link', { name: emailAddress }).click();
        await expect(page.getByTestId('page-heading')).toHaveText(emailAddress);
    } finally {
        await client.gql(`mutation ($id: ID!) { deleteCustomerGroup(id: $id) { result } }`, {
            id: createCustomerGroup.id,
        });
        await client.gql(`mutation ($id: ID!) { deleteCustomer(id: $id) { result } }`, {
            id: customer.id,
        });
    }
});

// #4997 — the history timeline must refresh after updating the customer,
// without requiring a full page reload
test('should show new history entries after updating the customer', async ({ page }) => {
    const client = new VendureAdminClient(page);
    await client.login();
    const result = await client.gql(
        `mutation CreateCustomerForHistoryTest($input: CreateCustomerInput!) {
            createCustomer(input: $input) {
                ... on Customer { id }
                ... on ErrorResult { errorCode message }
            }
        }`,
        {
            input: {
                firstName: 'History',
                lastName: 'RefreshTest',
                emailAddress: `history-refresh-test-${Date.now()}@example.com`,
            },
        },
        // With a second customer pool, only the Store tells which pool to use
        DEFAULT_STORE_SALES_CHANNEL_TOKEN,
    );
    const customerId = result.createCustomer.id;
    expect(customerId).toBeTruthy();

    await page.goto(`/customers/${customerId}`);
    await expect(page.getByRole('heading', { name: 'History RefreshTest' })).toBeVisible();
    await expect(page.getByText('Customer details updated')).toHaveCount(0);

    await page.getByLabel('Last name').fill('RefreshTestUpdated');
    await page.getByRole('button', { name: 'Update' }).click();
    await expect(page.getByText('Successfully updated customer')).toBeVisible();

    await expect(page.getByText('Customer details updated').first()).toBeVisible();
});

// discussions/4756 — an admin-created customer has no password, so the verify dialog has to say
// so rather than silently verifying an account nobody can log into
test('should report a missing password inline, then verify the account', async ({ page }) => {
    const client = new VendureAdminClient(page);
    await client.login();
    const result = await client.gql(
        `mutation CreateCustomerForVerifyTest($input: CreateCustomerInput!) {
            createCustomer(input: $input) {
                __typename
                ... on Customer { id }
                ... on ErrorResult { errorCode message }
            }
        }`,
        {
            input: {
                firstName: 'Verify',
                lastName: 'DialogTest',
                emailAddress: `verify-dialog-test-${Date.now()}@example.com`,
            },
        },
        // With a second customer pool, only the Store tells which pool to use
        DEFAULT_STORE_SALES_CHANNEL_TOKEN,
    );
    expect(result.createCustomer.__typename).toBe('Customer');
    const customerId = result.createCustomer.id;

    await page.goto(`/customers/${customerId}`);
    await page.getByRole('button', { name: 'Verify account' }).click();

    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Verify', exact: true }).click();
    await expect(page.getByTestId('verify-account-error')).toContainText('password must be provided');

    await dialog.getByLabel('Password').fill('test-password');
    await dialog.getByRole('button', { name: 'Verify', exact: true }).click();

    await expect(page.getByText('Customer account verified')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Verify account' })).toHaveCount(0);
});

// discussions/4756 — the create form's password field goes to the `createCustomer(password:)`
// argument rather than into CreateCustomerInput, and verifies the account on the way
test('should create a customer with a password, verified on creation', async ({ page }) => {
    const client = new VendureAdminClient(page);
    await client.login();
    const emailAddress = `create-with-password-${Date.now()}@example.com`;

    await page.goto(`/customers/new?store=${DEFAULT_STORE_ID}`);
    await page.getByLabel('First name').fill('Password');
    await page.getByLabel('Last name').fill('OnCreate');
    await page.getByLabel('Email address').fill(emailAddress);
    await page.getByLabel('Password', { exact: true }).fill('test-password');
    await page.getByRole('button', { name: 'Create' }).click();

    await expect(page.getByText('Successfully created customer')).toBeVisible();
    // Wait for the detail page of the new customer before reading its status, so the assertions
    // below cannot pass against a page which has not rendered yet.
    await expect(page.getByRole('heading', { name: 'Password OnCreate' })).toBeVisible();
    await expect(page.getByText('Verified', { exact: true })).toBeVisible();
    // Verified already, so the action for verifying it is not offered.
    await expect(page.getByRole('button', { name: 'Verify account' })).toHaveCount(0);
});

// discussions/4756 — a password the server's validation strategy rejects must say why, rather
// than failing silently now that createCustomer returns PasswordValidationError
test('should report a rejected password when creating a customer', async ({ page }) => {
    const client = new VendureAdminClient(page);
    await client.login();

    await page.goto(`/customers/new?store=${DEFAULT_STORE_ID}`);
    await page.getByLabel('First name').fill('Weak');
    await page.getByLabel('Last name').fill('Password');
    await page.getByLabel('Email address').fill(`weak-password-${Date.now()}@example.com`);
    await page.getByLabel('Password', { exact: true }).fill('ab');
    await page.getByRole('button', { name: 'Create' }).click();

    await expect(page.getByText('Failed to create customer')).toBeVisible();
    // The description, not just the title, so the test fails if the server's reason stops being
    // surfaced. The default PasswordValidationStrategy reports no policy of its own, so this is
    // the generic message; a strategy which returns a string puts that in `validationErrorMessage`.
    await expect(page.getByText('Password is invalid')).toBeVisible();
});

test.describe('Address form', () => {
    let customerId = '';
    let addressId = '';
    let countryId = '';

    async function createCustomerWithUsAddress(client: VendureAdminClient, name: string) {
        const suffix = Date.now();
        const customerResult = await client.gql(
            `mutation CreateCustomer($input: CreateCustomerInput!) {
                createCustomer(input: $input) {
                    ... on Customer { id }
                    ... on ErrorResult { errorCode message }
                }
            }`,
            {
                input: {
                    firstName: 'Country',
                    lastName: name,
                    emailAddress: `country-${name.toLowerCase()}-${suffix}@example.com`,
                },
            },
            // With a second customer pool, only the Store tells which pool to use
            DEFAULT_STORE_SALES_CHANNEL_TOKEN,
        );
        if (!('id' in customerResult.createCustomer)) {
            throw new Error(customerResult.createCustomer.message);
        }
        customerId = customerResult.createCustomer.id;

        const { createCustomerAddress } = await client.gql(
            `mutation CreateCustomerAddress($customerId: ID!, $input: CreateAddressInput!) {
                createCustomerAddress(customerId: $customerId, input: $input) { id }
            }`,
            {
                customerId,
                input: {
                    fullName: `Country ${name}`,
                    streetLine1: '123 Main Street',
                    city: 'New York',
                    countryCode: 'US',
                },
            },
        );
        addressId = createCustomerAddress.id;
    }

    async function openAddressCountrySelect(page: Page) {
        await page.goto(`/customers/${customerId}`);
        await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
        return page.getByRole('dialog', { name: 'Edit Address' }).getByRole('combobox', { name: 'Country' });
    }

    test.afterEach(async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        if (customerId) {
            await client.gql(`mutation DeleteCustomer($id: ID!) { deleteCustomer(id: $id) { result } }`, {
                id: customerId,
            });
            customerId = '';
        }
        if (countryId) {
            await client.gql(`mutation DeleteCountry($id: ID!) { deleteCountry(id: $id) { result } }`, {
                id: countryId,
            });
            countryId = '';
        }
    });

    // #5191 — saved address countries must display in the customer address form
    test('should pre-select an existing address country when editing', async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        await createCustomerWithUsAddress(client, 'Preselection');

        const countrySelect = await openAddressCountrySelect(page);

        await expect(countrySelect).toContainText('United States of America');
    });

    test('should not overwrite a custom field which someone else changes while the form is open', async ({
        page,
    }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        await createCustomerWithUsAddress(client, 'Concurrent');
        await openAddressCountrySelect(page);

        const customFields = { deliveryNote: 'Ring twice' };
        await client.gql(
            `mutation ($input: UpdateAddressInput!) { updateCustomerAddress(input: $input) { id } }`,
            { input: { id: addressId, customFields } },
        );
        const dialog = page.getByRole('dialog', { name: 'Edit Address' });
        await dialog.getByLabel('Street Address').fill('124 Main Street');
        await dialog.getByRole('button', { name: 'Save Address' }).click();
        await expect(page.getByText('Address updated successfully')).toBeVisible();

        const { customer } = await client.gql(
            `query ($id: ID!) { customer(id: $id) { addresses { streetLine1 customFields { deliveryNote } } } }`,
            { id: customerId },
        );
        expect(customer.addresses).toEqual([{ streetLine1: '124 Main Street', customFields }]);
    });

    // #5191 — the dropdown must list countries by name, so a country created after
    // the others is still found where someone scanning the list expects it
    test('should list countries in name order, including a newly created one', async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        // "Belgium" sorts between the seeded "Austria" and "Canada", so name order
        // puts it third while insertion order puts it last.
        const created = await client.gql(
            `mutation CreateCountry($input: CreateCountryInput!) {
                createCountry(input: $input) { id }
            }`,
            {
                input: {
                    code: 'BE',
                    enabled: true,
                    translations: [{ languageCode: 'en', name: 'Belgium' }],
                },
            },
        );
        countryId = created.createCountry.id;
        await createCustomerWithUsAddress(client, 'Ordering');

        const countrySelect = await openAddressCountrySelect(page);
        await countrySelect.click();

        // allInnerTexts() snapshots immediately rather than auto-waiting, so wait
        // for the popup to render before reading the option order out of it.
        await expect(page.getByRole('option', { name: 'Belgium' })).toBeVisible();

        const optionNames = await page.getByRole('option').allInnerTexts();
        expect(optionNames).toEqual([...optionNames].sort((a, b) => a.localeCompare(b)));
    });
});

// #6018 — opening or restoring a list page must not push a history entry. The extra entry made
// "back" land on the same list, which pushed again and deleted the "forward" entry.
test('should not add history entries when the customer list mounts', async ({ page }) => {
    const listPage = new BaseListPage(page, {
        path: '/customers',
        title: 'Customers',
        newButtonLabel: 'New Customer',
    });
    await page.goto('/');
    await expect(page.getByTestId('page-heading')).toBeVisible();
    const homeUrl = page.url();

    await listPage.goto();
    await listPage.expectRowsLoaded();
    const listUrl = page.url();

    await listPage.getRows().first().locator('a[href*="/customers/"]').first().click();
    await expect(page).toHaveURL(/\/customers\/[^/?]+$/);
    const detailUrl = page.url();

    await page.goBack();
    await expect(page).toHaveURL(listUrl);
    await listPage.expectRowsLoaded();

    await page.goForward();
    await expect(page).toHaveURL(detailUrl);

    await page.goBack();
    await expect(page).toHaveURL(listUrl);
    await listPage.expectRowsLoaded();

    // One "back" leaves the list, because opening it added a single entry.
    await page.goBack();
    await expect(page).toHaveURL(homeUrl);
});

// OSS-2005 — a global administrator picks the Store of a new customer on its page, not in the sidebar
test('should create a new customer in the Store picked on its page', async ({ browser }) => {
    const stamp = Date.now();
    const storeCode = `e2e-new-customer-store-${stamp}`;
    const emailAddress = `new-customer-store-${stamp}@example.com`;
    const fixtures = await ScopeFixtures.open(browser);
    try {
        // A pool of its own, so a customer created anywhere else lands in another pool
        const poolCode = `e2e-new-customer-pool-${stamp}`;
        const poolId = await fixtures.createCustomerPool(poolCode);
        const storeId = await fixtures.createStore(storeCode, { poolId });
        // The page ends in the Store, which is deleted afterwards, so it runs in a session of its own
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto('/customers/new');
            await page.getByLabel('First name').fill('Store');
            await page.getByLabel('Last name').fill('Picked');
            await page.getByLabel('Email address').fill(emailAddress);
            // With several Stores, Create waits for one
            await expect(page.getByTestId('new-entity-owner-note')).toHaveText(
                'Pick a Store to create this in.',
            );
            await expect(page.getByRole('button', { name: 'Create' })).toBeDisabled();

            await page.getByRole('combobox', { name: 'Select Stores' }).click();
            await page.getByRole('option', { name: storeCode, exact: true }).click();
            await expect(page.getByTestId('role-owner-picked')).toHaveText(storeCode);
            await expect(page.getByRole('option', { name: storeCode, exact: true })).toBeHidden();
            await saveScreenshot(page, 'oss-2005-3c-new-customer-store-picked');

            await page.getByRole('button', { name: 'Create' }).click();
            await expect(page.getByText('Successfully created customer')).toBeVisible();
            await expect(page.getByRole('heading', { name: 'Store Picked' })).toBeVisible();
            await expect(page).toHaveURL(new RegExp(`[?&]store=(%22)?${storeId}(%22)?(&|$)`));
        });
        // The customer is in the pool of the Store picked
        const { customers } = await fixtures.gql(
            `query ($email: String!) { customers(options: { filter: { emailAddress: { eq: $email } } }) { items { id pool { code } } } }`,
            { email: emailAddress },
            storeCode,
        );
        expect(customers.items).toHaveLength(1);
        expect(customers.items[0].pool.code).toBe(poolCode);
        await fixtures.gql(
            `mutation ($id: ID!) { deleteCustomer(id: $id) { result } }`,
            { id: customers.items[0].id },
            storeCode,
        );
    } finally {
        await fixtures.cleanUp();
    }
});

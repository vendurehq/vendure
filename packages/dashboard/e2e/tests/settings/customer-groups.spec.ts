import { expect, test } from '@playwright/test';

import { DEFAULT_STORE_ID } from '../../constants.js';
import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

test.describe('Customer Groups', () => {
    test.describe.configure({ mode: 'serial' });

    createCrudTestSuite({
        entityName: 'customer group',
        entityNamePlural: 'customer groups',
        listPath: '/customer-groups',
        // With several customer pools, a new group needs a Store
        search: () => `?store=${DEFAULT_STORE_ID}`,
        listTitle: 'Customer Groups',
        newButtonLabel: 'New Customer Group',
        newPageTitle: 'New customer group',
        createFields: [{ label: 'Name', value: 'E2E Test Group' }],
        updateFields: [{ label: 'Name', value: 'E2E Test Group Updated' }],
        hasBulkDelete: true,
    });
});

// OSS-2005 — with several customer pools, a global administrator picks the Store of a new group
test('creates a customer group in the customer pool of the Store picked', async ({ browser }) => {
    const stamp = Date.now();
    const storeCode = `e2e-group-store-${stamp}`;
    const groupName = `E2E Store Group ${stamp}`;
    const fixtures = await ScopeFixtures.open(browser);
    const created: { groupId?: string; customerId?: string } = {};
    try {
        const poolId = await fixtures.createCustomerPool(`e2e-group-pool-${stamp}`);
        const storeId = await fixtures.createStore(storeCode, { poolId });
        const { createCustomer } = await fixtures.gql(
            `mutation ($input: CreateCustomerInput!) { createCustomer(input: $input) { ... on Customer { id } } }`,
            {
                input: {
                    firstName: 'Group',
                    lastName: `Member ${stamp}`,
                    emailAddress: `group-member-${stamp}@example.com`,
                },
            },
            storeCode,
        );
        created.customerId = createCustomer.id;
        // The page ends in the Store, which is deleted afterwards, so it runs in a session of its own
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto('/customer-groups/new');
            await page.getByLabel('Name').fill(groupName);
            const create = page.getByRole('button', { name: 'Create', exact: true });
            await expect(page.getByTestId('new-entity-owner-note')).toHaveText(
                'Pick a Store to create this in.',
            );
            await expect(create).toBeDisabled();

            await page.getByRole('combobox', { name: 'Select Stores' }).click();
            await page.getByRole('option', { name: storeCode, exact: true }).click();
            // The picker fades out before it leaves the page
            await expect(page.getByPlaceholder('Search Stores...')).toHaveCount(0);
            await expect(page.getByText('joins the customer pool of this Store')).toBeVisible();
            await saveScreenshot(page, 'oss-2005-9d-new-group-store-picked');
            await create.click();
            // Before the checks, so that a failed check still deletes the group
            await page.waitForURL(/\/customer-groups\/(?!new\b)[^/]+$/);
            created.groupId = new URL(page.url()).pathname.split('/').pop();

            await expect(page.getByText('Successfully created customer group')).toBeVisible();
            await expect(page.getByRole('heading', { name: groupName })).toBeVisible();
            await expect(page).toHaveURL(new RegExp(`[?&]store=(%22)?${storeId}(%22)?(&|$)`));

            // The page works in the Store, so only customers of its pool are offered
            await page.getByRole('combobox', { name: 'Add customer' }).click();
            const options = page.getByRole('option');
            await expect(options).toHaveCount(1);
            await options.filter({ hasText: `Member ${stamp}` }).click();
            await expect(page.getByText('Customer added to group')).toBeVisible();
            await expect(
                page
                    .getByRole('table')
                    .last()
                    .getByRole('link', { name: `Group Member ${stamp}` }),
            ).toHaveAttribute('href', new RegExp(`/customers/${created.customerId}\\?store=`));
        });
        const { customerGroup } = await fixtures.gql(
            `query ($id: ID!) { customerGroup(id: $id) { pool { id } } }`,
            { id: created.groupId },
        );
        expect(customerGroup.pool.id).toBe(poolId);
    } finally {
        if (created.groupId) {
            await fixtures.gql(`mutation ($id: ID!) { deleteCustomerGroup(id: $id) { result } }`, {
                id: created.groupId,
            });
        }
        if (created.customerId) {
            await fixtures.gql(`mutation ($id: ID!) { deleteCustomer(id: $id) { result } }`, {
                id: created.customerId,
            });
        }
        await fixtures.cleanUp();
    }
});

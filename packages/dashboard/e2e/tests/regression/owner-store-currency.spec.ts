import { expect, type Page, test } from '@playwright/test';

import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

const translations = (name: string) => [{ languageCode: 'en', name, description: '' }];

// A record of each kind that has money arguments, and the text its page shows for one of them
const RECORDS = [
    {
        path: 'promotions',
        type: 'Promotion',
        input: (name: string) => ({
            enabled: true,
            conditions: [
                {
                    code: 'minimum_order_amount',
                    arguments: [
                        { name: 'amount', value: '5000' },
                        { name: 'taxInclusive', value: 'false' },
                    ],
                },
            ],
            actions: [{ code: 'free_shipping', arguments: [] }],
            translations: translations(name),
        }),
        label: 'If order total is greater than',
    },
    {
        path: 'shipping-methods',
        type: 'ShippingMethod',
        input: (name: string) => ({
            code: name,
            fulfillmentHandler: 'manual-fulfillment',
            checker: {
                code: 'default-shipping-eligibility-checker',
                arguments: [{ name: 'orderMinimum', value: '0' }],
            },
            calculator: {
                code: 'default-shipping-calculator',
                arguments: [
                    { name: 'rate', value: '5000' },
                    { name: 'taxRate', value: '0' },
                    { name: 'includesTax', value: 'auto' },
                ],
            },
            translations: translations(name),
        }),
        label: 'Shipping price',
    },
    {
        path: 'payment-methods',
        type: 'PaymentMethod',
        input: (name: string) => ({
            code: name,
            enabled: true,
            checker: { code: 'e2e-order-minimum', arguments: [{ name: 'orderMinimum', value: '5000' }] },
            handler: {
                code: 'dummy-payment-handler',
                arguments: [{ name: 'automaticSettle', value: 'false' }],
            },
            translations: translations(name),
        }),
        label: 'Order minimum',
    },
];

// Money arguments show the currency of the owner Store's default Market when the page works in
// All Stores
test.describe('The money arguments of a record which a Store owns', () => {
    const storeCode = `owner-currency-${Date.now()}`;
    const records: Array<{ type: string; id: string }> = [];
    let fixtures: ScopeFixtures;
    let storeId: string;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        storeId = await fixtures.createStore(storeCode, { currencyCode: 'EUR' });
    });

    test.afterAll(async () => {
        // Emptied, as a worker which runs this hook again keeps the list
        for (const { type, id } of records.splice(0)) {
            await fixtures.gql(
                `mutation ($id: ID!) { delete${type}(id: $id) { result } }`,
                { id },
                storeCode,
            );
        }
        await fixtures?.cleanUp();
    });

    /** Created with the Store's token, the Store owns the record. */
    async function createRecord({ path, type, input }: (typeof RECORDS)[number]) {
        const created = await fixtures.gql(
            `mutation ($input: Create${type}Input!) {
                create${type}(input: $input) { ... on ${type} { id } }
            }`,
            { input: input(`${storeCode}-${path}`) },
            storeCode,
        );
        const id = created[`create${type}`].id as string;
        records.push({ type, id });
        return id;
    }

    const blockOf = (page: Page, text: string) =>
        page.locator('[data-slot="card"]').filter({ hasText: text }).first();

    for (const record of RECORDS) {
        test(`show the currency of the Store in All Stores: ${record.path}`, async ({ browser }) => {
            const id = await createRecord(record);
            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                await page.goto(`/${record.path}/${id}`);
                await expect(blockOf(page, record.label)).toContainText('€50.00', { timeout: 15_000 });
                await saveScreenshot(page, `oss-2005-9e-${record.path}`);
            });
        });
    }

    test('are in a block whose pickers read in the Store', async ({ browser }) => {
        const productName = `Owner Currency Lamp ${storeCode}`;
        await fixtures.createProduct(productName, { salesChannelToken: storeCode });
        const id = await createRecord(RECORDS[0]);
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto(`/promotions/${id}`);
            await expect(blockOf(page, RECORDS[0].label)).toBeVisible({ timeout: 15_000 });
            await page.getByRole('button', { name: 'Add condition' }).click();
            await page.getByRole('menuitem', { name: /Buy at least.*of the specified products/i }).click();

            const searchRequest = page.waitForRequest(
                request =>
                    request.url().includes('/admin-api') &&
                    (request.postData() ?? '').includes(productName) &&
                    request.headers()['vendure-store'] === storeId,
            );
            await page.getByRole('combobox', { name: 'Select product variants' }).click();
            await page.getByPlaceholder('Search product variants...').fill(productName);
            await searchRequest;
            await expect(page.getByRole('option', { name: productName }).first()).toBeVisible();
        });
    });

    test('show the currency of the Store which a new record is created in', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto(`/promotions/new?store=${storeId}`);
            await page.getByRole('button', { name: 'Add condition' }).click();
            await page.getByRole('menuitem', { name: /order total is greater than/ }).click();
            await expect(blockOf(page, RECORDS[0].label)).toContainText('€1.00');
        });
    });
});

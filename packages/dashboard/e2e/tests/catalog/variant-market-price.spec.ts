import { type Browser, type BrowserContextOptions, expect, type Page, test } from '@playwright/test';

import { LoginPage } from '../../page-objects/login-page.js';
import { chooseOption } from '../../utils/base-ui-popups.js';
import { ScopeFixtures, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

/**
 * OSS-2001: set one Market's price of a variant from the variant page, and see what buyers pay.
 *
 * A global product has a shared EUR price of €100 in a global list at priority 5. The suite's Store
 * sells it in a German and an Austrian Market, each with its own tax rate, and a second Store
 * sells it in one Market for both countries. The suite signs in with its own session, because
 * deleting its Stores at the end deletes the sessions that were active in them.
 */
test.describe('Market price of a variant', () => {
    test.describe.configure({ mode: 'serial' });

    const suffix = Date.now();
    const storeCode = `e2e-market-price-${suffix}`;
    const sharedStoreCode = `e2e-market-shared-${suffix}`;
    let fixtures: ScopeFixtures;
    let ownSession: NonNullable<BrowserContextOptions['storageState']>;
    let storeId: string;
    let sharedStoreId: string;
    let markets: { de: string; at: string; gb: string; dach: string };
    let variantId: string;
    let raceVariantId: string;
    let sharedListId: string;
    const created: { countryId?: string; zoneId?: string; taxRateId?: string } = {};
    // Every request body the Dashboard sends during the suite
    const requests: string[] = [];

    test.use({ storageState: async ({}, use) => use(ownSession) });

    const marketListCode = (marketId: string) => `market-price-${marketId}-eur-incl-tax`;

    async function marketList(marketId: string) {
        const { priceLists } = await fixtures.gql(
            `query ($code: String!) {
                priceLists(options: { filter: { code: { eq: $code } } }) {
                    items { id code priority enabled marketIds pricesIncludeTax validFrom validUntil
                        percentageAdjustment owner { kind storeId } targets { type targetId } }
                }
            }`,
            { code: marketListCode(marketId) },
        );
        return priceLists.items as Array<Record<string, unknown> & { id: string }>;
    }

    async function entryOf(priceListId: string, productVariantId: string) {
        const { priceListEntries } = await fixtures.gql(
            `query ($id: ID!, $variant: String!) {
                priceListEntries(priceListId: $id, options: { filter: { productVariantId: { eq: $variant } } }) {
                    items { id price minQuantity }
                }
            }`,
            { id: priceListId, variant: productVariantId },
        );
        return priceListEntries.items[0] as { id: string; price: number } | undefined;
    }

    async function setSharedPrice(price: number) {
        await fixtures.upsertPriceListEntries(
            sharedListId,
            [variantId, raceVariantId].map(id => ({ productVariantId: id, type: 'FIXED_PRICE', price })),
        );
    }

    async function storeList(code: string, input: Record<string, unknown>, price: number) {
        const { createPriceList } = await fixtures.gql(
            `mutation ($input: CreatePriceListInput!) { createPriceList(input: $input) { id } }`,
            {
                input: {
                    name: code,
                    code,
                    owner: { kind: 'STORE', storeId },
                    currencyCode: 'EUR',
                    pricesIncludeTax: true,
                    ...input,
                },
            },
        );
        await fixtures.upsertPriceListEntries(createPriceList.id, [
            { productVariantId: variantId, type: 'FIXED_PRICE', price },
        ]);
        return createPriceList.id as string;
    }

    async function openDialog(page: Page, id = variantId) {
        await page.goto(`/product-variants/${id}?store=${storeId}`);
        await page
            .getByTestId('variant-price-lists')
            .getByRole('button', { name: 'Set Market price' })
            .click();
        const dialog = page.getByTestId('market-price-dialog');
        await expect(dialog).toBeVisible();
        return dialog;
    }

    async function chooseMarket(page: Page, marketCode: string, store = storeCode) {
        const dialog = page.getByTestId('market-price-dialog');
        const storeSelect = dialog.getByLabel('Store', { exact: true });
        if (await storeSelect.isVisible()) {
            await chooseOption(storeSelect, store);
        }
        await chooseOption(dialog.getByLabel('Market', { exact: true }), new RegExp(`^${marketCode} · `));
    }

    const destination = (page: Page, name: string) =>
        page.getByTestId('market-price-destination').filter({ hasText: name });

    async function inSecondPage(browser: Browser, run: (page: Page) => Promise<void>) {
        const context = await browser.newContext({ storageState: ownSession });
        try {
            const page = await context.newPage();
            await startInAllStores(page);
            await run(page);
        } finally {
            await context.close();
        }
    }

    test.beforeAll(async ({ browser }) => {
        const loginContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
        const loginPage = await loginContext.newPage();
        const login = new LoginPage(loginPage);
        await login.goto();
        await login.login('superadmin', 'superadmin');
        await expect(loginPage).not.toHaveURL(/\/login/, { timeout: 15_000 });
        ownSession = await loginContext.storageState();
        await loginContext.close();

        fixtures = await ScopeFixtures.open(browser);
        // Germany, with its own tax rate of 19%. Austria keeps the Europe rate of 20%.
        const { countries, zones, taxCategories } = await fixtures.gql(
            `query {
                countries(options: { take: 100 }) { items { id code } }
                zones(options: { filter: { name: { eq: "Europe" } } }) { items { id } }
                taxCategories { items { id name } }
            }`,
        );
        const country = (code: string) => countries.items.find((c: any) => c.code === code)?.id as string;
        const europe = zones.items[0].id as string;
        let de = country('DE');
        if (!de) {
            const { createCountry } = await fixtures.gql(
                `mutation ($input: CreateCountryInput!) { createCountry(input: $input) { id } }`,
                {
                    input: {
                        code: 'DE',
                        enabled: true,
                        translations: [{ languageCode: 'en', name: 'Germany' }],
                    },
                },
            );
            de = created.countryId = createCountry.id;
        }
        const { createZone } = await fixtures.gql(
            `mutation ($input: CreateZoneInput!) { createZone(input: $input) { id } }`,
            { input: { name: `E2E Germany ${suffix}`, memberIds: [de] } },
        );
        created.zoneId = createZone.id;
        const standard = taxCategories.items.find((c: any) => c.name === 'Standard Tax').id;
        const { createTaxRate } = await fixtures.gql(
            `mutation ($input: CreateTaxRateInput!) { createTaxRate(input: $input) { id } }`,
            {
                input: {
                    name: `E2E Germany ${suffix}`,
                    enabled: true,
                    value: 19,
                    categoryId: standard,
                    zoneId: createZone.id,
                },
            },
        );
        created.taxRateId = createTaxRate.id;

        storeId = await fixtures.createStore(storeCode);
        sharedStoreId = await fixtures.createStore(sharedStoreCode);
        const market = async (
            store: string,
            code: string,
            countryIds: string[],
            taxZone: string,
            tax: string,
        ) => {
            const { createMarket } = await fixtures.gql(
                `mutation ($input: CreateMarketInput!) { createMarket(input: $input) { id } }`,
                {
                    input: {
                        code,
                        currencyCode: 'EUR',
                        defaultLanguageCode: 'en',
                        pricesIncludeTax: true,
                        countryIds,
                        taxCountryCode: tax,
                        defaultTaxZoneId: taxZone,
                        defaultShippingZoneId: europe,
                    },
                },
                store,
            );
            return createMarket.id as string;
        };
        markets = {
            de: await market(storeCode, `${storeCode}-de`, [de], createZone.id, 'DE'),
            at: await market(storeCode, `${storeCode}-at`, [country('AT')], europe, 'AT'),
            gb: await market(storeCode, `${storeCode}-gb`, [country('GB')], europe, 'GB'),
            dach: await market(sharedStoreCode, `${sharedStoreCode}-dach`, [de, country('AT')], europe, 'AT'),
        };

        const lamp = await fixtures.createProduct(`E2E market price lamp ${suffix}`);
        const chair = await fixtures.createProduct(`E2E market price chair ${suffix}`);
        variantId = lamp.variantId;
        raceVariantId = chair.variantId;
        await fixtures.gql(
            `mutation ($input: SetProductsStoreListingInput!) { setProductsStoreListing(input: $input) { storeId } }`,
            {
                input: {
                    storeIds: [storeId, sharedStoreId],
                    productIds: [lamp.productId, chair.productId],
                    status: 'LISTED',
                },
            },
        );
        // The shared price: a global list above priority 0, which a Market price must still beat.
        const { createPriceList } = await fixtures.gql(
            `mutation ($input: CreatePriceListInput!) { createPriceList(input: $input) { id } }`,
            {
                input: {
                    name: `E2E shared EUR ${suffix}`,
                    code: `e2e-shared-eur-${suffix}`,
                    owner: { kind: 'GLOBAL' },
                    currencyCode: 'EUR',
                    pricesIncludeTax: true,
                    priority: 5,
                },
            },
        );
        sharedListId = createPriceList.id;
        await setSharedPrice(10000);
    });

    test.afterAll(async ({ browser }) => {
        await fixtures.gql(`mutation ($id: ID!) { deletePriceList(id: $id) { result } }`, {
            id: sharedListId,
        });
        const { priceLists } = await fixtures.gql(
            `query { priceLists(options: { filter: { isBase: { eq: false } }, take: 100 }) { items { id owner { storeId } } } }`,
        );
        const ids = priceLists.items.filter((l: any) => l.owner?.storeId === storeId).map((l: any) => l.id);
        if (ids.length) {
            await fixtures.gql(`mutation ($ids: [ID!]!) { deletePriceLists(ids: $ids) { result } }`, { ids });
        }
        // Deleting the Stores deletes their Markets, which use the German zone and country.
        await fixtures.cleanUp();
        const global = await ScopeFixtures.open(browser);
        await global.gql(`mutation ($id: ID!) { deleteTaxRate(id: $id) { result } }`, {
            id: created.taxRateId,
        });
        await global.gql(`mutation ($id: ID!) { deleteZone(id: $id) { result } }`, { id: created.zoneId });
        if (created.countryId) {
            await global.gql(`mutation ($id: ID!) { deleteCountry(id: $id) { result } }`, {
                id: created.countryId,
            });
        }
        await global.cleanUp();
    });

    test.beforeEach(async ({ page }) => {
        await startInAllStores(page);
        page.on('request', request => {
            if (request.url().includes('/admin-api') && request.method() === 'POST') {
                requests.push(request.postData() ?? '');
            }
        });
    });

    test('sets an Austrian price and keeps Germany on the shared price', async ({ page }) => {
        const dialog = await openDialog(page);
        await chooseMarket(page, `${storeCode}-at`);
        await expect(dialog.getByTestId('market-price-reach')).toContainText(
            'Only buyers in Austria pay this price',
        );
        await dialog.getByLabel(/^Price in /).fill('109');

        const austria = destination(page, 'Austria');
        const germany = destination(page, `${storeCode}-de`);
        await expect(austria).toHaveAttribute('data-target', 'true');
        await expect(austria.getByTestId('buyer-price').first()).toContainText('€100.00');
        await expect(austria.getByTestId('buyer-price').first()).toContainText('incl. 20% tax (AT)');
        await expect(austria.getByTestId('buyer-price').nth(1)).toContainText('€109.00');
        await expect(austria.getByTestId('buyer-price').nth(1)).toContainText('New Market price');
        await expect(germany).toContainText('Other Market, not changed');
        await expect(germany.getByTestId('buyer-price').nth(1)).toContainText('€100.00');
        await expect(germany.getByTestId('buyer-price').nth(1)).toContainText('incl. 19% tax (DE)');
        // The estimate names what it assumes, and that it does not check storefront routing.
        await expect(dialog.getByTestId('market-price-assumptions')).toContainText(
            'Estimate for a guest buyer, quantity 1',
        );
        await expect(dialog.getByTestId('market-price-assumptions')).toContainText(
            'It does not check which Market a storefront sends buyers to',
        );
        // The amount is read as the other price inputs read it: a decimal comma, and thousands
        // separators in either style
        for (const [typed, estimate] of [
            ['12,50', '€12.50'],
            ['1,234.50', '€1,234.50'],
            ['1.234,50', '€1,234.50'],
        ]) {
            await dialog.getByLabel(/^Price in /).fill(typed);
            await expect(austria.getByTestId('buyer-price').nth(1)).toContainText(estimate);
        }
        await dialog.getByLabel(/^Price in /).fill('109');
        await expect(austria.getByTestId('buyer-price').nth(1)).toContainText('€109.00');
        await saveScreenshot(page, 'oss-2001-market-price-before-save', { fullPage: false });

        await dialog.getByRole('button', { name: 'Save Market price' }).click();
        await expect(page.getByText('Market price saved')).toBeVisible();
        await expect(dialog).toBeHidden();

        const [list] = await marketList(markets.at);
        expect(list).toMatchObject({
            priority: 1,
            enabled: true,
            marketIds: [markets.at],
            pricesIncludeTax: true,
            validFrom: null,
            validUntil: null,
            percentageAdjustment: null,
            owner: { kind: 'STORE', storeId },
            targets: [{ type: 'public', targetId: null }],
        });
        expect((await entryOf(list.id, variantId))?.price).toBe(10900);
        // The list shows among the variant's prices.
        await expect(
            page.getByTestId('variant-price-list').filter({ hasText: `Market price · ${storeCode}-at` }),
        ).toBeVisible();
    });

    test('keeps the Austrian price when the shared price goes up', async ({ page }) => {
        await setSharedPrice(12000);
        const dialog = await openDialog(page);
        await chooseMarket(page, `${storeCode}-at`);
        await expect(dialog.getByLabel(/^Price in /)).toHaveValue('109.00');
        const austria = destination(page, 'Austria').getByTestId('buyer-price').first();
        await expect(austria).toContainText('€109.00');
        await expect(austria).toContainText('incl. 20% tax (AT)');
        await expect(austria).toContainText(`Market price · ${storeCode}-at`);
        const germany = destination(page, `${storeCode}-de`).getByTestId('buyer-price').first();
        await expect(germany).toContainText('€120.00');
        await expect(germany).toContainText('incl. 19% tax (DE)');
        await saveScreenshot(page, 'oss-2001-market-price-after-shared-change', { fullPage: false });
    });

    test('links to separate Market setup when the Market sells to several countries', async ({ page }) => {
        const dialog = await openDialog(page);
        await chooseMarket(page, `${sharedStoreCode}-dach`, sharedStoreCode);
        const shared = dialog.getByTestId('market-price-shared-market');
        await expect(shared).toContainText('A price for this Market applies in all of them');
        await expect(shared.getByRole('link', { name: 'Add a Market' })).toHaveAttribute(
            'href',
            new RegExp(`/markets/new\\?store=${sharedStoreId}&variantId=${variantId}`),
        );
        await expect(shared.getByRole('link', { name: `Markets of ${sharedStoreCode}` })).toHaveAttribute(
            'href',
            new RegExp(`/stores/${sharedStoreId}\\?variantId=${variantId}`),
        );
        await expect(destination(page, 'Austria')).toBeVisible();
        await expect(destination(page, 'Germany')).toBeVisible();
        await saveScreenshot(page, 'oss-2001-market-price-shared-market', { fullPage: false });
    });

    test('shows the wholesale list and the promotion that beat the Market price, and leaves them alone', async ({
        page,
    }) => {
        const group = await fixtures.gql(
            `mutation ($input: CreateCustomerGroupInput!) { createCustomerGroup(input: $input) { id } }`,
            { input: { name: `E2E wholesale ${suffix}` } },
        );
        const validFrom = new Date(Date.now() + 7 * 86_400_000).toISOString();
        const validUntil = new Date(Date.now() + 37 * 86_400_000).toISOString();
        const wholesale = await storeList(
            `e2e-wholesale-${suffix}`,
            { priority: 10, targets: [{ type: 'customerGroup', targetId: group.createCustomerGroup.id }] },
            9000,
        );
        const promotion = await storeList(
            `e2e-winter-sale-${suffix}`,
            { priority: 5, validFrom, validUntil },
            9500,
        );
        try {
            const dialog = await openDialog(page);
            await chooseMarket(page, `${storeCode}-at`);
            const conflicts = dialog.getByTestId('market-price-conflict');
            await expect(conflicts).toHaveCount(2);
            await expect(conflicts.nth(0)).toContainText(`e2e-wholesale-${suffix}`);
            await expect(conflicts.nth(0)).toContainText('Priority 10');
            await expect(conflicts.nth(0)).toContainText(`Customer group · E2E wholesale ${suffix}`);
            await expect(conflicts.nth(1)).toContainText(`e2e-winter-sale-${suffix}`);
            await expect(conflicts.nth(1)).toContainText('Starts');
            await expect(conflicts.nth(1)).toContainText('Ends');
            await saveScreenshot(page, 'oss-2001-market-price-conflicts', { fullPage: false });

            const before = await fixtures.gql(
                `query ($ids: [String!]) { priceLists(options: { filter: { id: { in: $ids } } }) {
                    items { id priority validFrom validUntil updatedAt } } }`,
                { ids: [wholesale, promotion] },
            );
            await dialog.getByLabel(/^Price in /).fill('108');
            await dialog.getByRole('button', { name: 'Save Market price' }).click();
            await expect(page.getByText('Market price saved')).toBeVisible();
            const after = await fixtures.gql(
                `query ($ids: [String!]) { priceLists(options: { filter: { id: { in: $ids } } }) {
                    items { id priority validFrom validUntil updatedAt } } }`,
                { ids: [wholesale, promotion] },
            );
            expect(after).toEqual(before);
            expect((await entryOf(promotion, variantId))?.price).toBe(9500);
            expect((await marketList(markets.at))[0].priority).toBe(1);
        } finally {
            await fixtures.gql(`mutation ($ids: [ID!]!) { deletePriceLists(ids: $ids) { result } }`, {
                ids: [wholesale, promotion],
            });
            await fixtures.gql(`mutation ($id: ID!) { deleteCustomerGroup(id: $id) { result } }`, {
                id: group.createCustomerGroup.id,
            });
        }
    });

    test('asks for a check and a second save when another first save got there first', async ({
        page,
        browser,
    }) => {
        // Germany has no Market price yet: both saves create its list, and only one keeps the price.
        const dialog = await openDialog(page, raceVariantId);
        await chooseMarket(page, `${storeCode}-de`);
        await dialog.getByLabel(/^Price in /).fill('98');
        await expect(dialog.getByRole('button', { name: 'Save Market price' })).toBeEnabled();

        await inSecondPage(browser, async other => {
            const otherDialog = await openDialog(other, raceVariantId);
            await chooseMarket(other, `${storeCode}-de`);
            await otherDialog.getByLabel(/^Price in /).fill('99');
            await otherDialog.getByRole('button', { name: 'Save Market price' }).click();
            await expect(other.getByText('Market price saved')).toBeVisible();
        });

        await dialog.getByRole('button', { name: 'Save Market price' }).click();
        await expect(dialog.getByTestId('market-price-failure')).toContainText(
            'Someone else changed this Market price while you were editing',
        );
        const lists = await marketList(markets.de);
        expect(lists).toHaveLength(1);
        expect((await entryOf(lists[0].id, raceVariantId))?.price).toBe(9900);
        // The dialog now shows the saved price as the current one.
        await expect(destination(page, 'Germany').getByTestId('buyer-price').first()).toContainText('€99.00');
        await saveScreenshot(page, 'oss-2001-market-price-retry', { fullPage: false });

        await dialog.getByRole('button', { name: 'Save Market price' }).click();
        await expect(page.getByText('Market price saved')).toBeVisible();
        expect((await entryOf(lists[0].id, raceVariantId))?.price).toBe(9800);
    });

    test('shows the fallback before the Austrian price is removed', async ({ page }) => {
        const dialog = await openDialog(page);
        await chooseMarket(page, `${storeCode}-at`);
        await dialog.getByRole('button', { name: 'Remove Market price' }).click();
        await expect(dialog.getByTestId('market-price-removal')).toBeVisible();
        const austria = destination(page, 'Austria').getByTestId('buyer-price');
        await expect(austria.first()).toContainText('€108.00');
        await expect(austria.nth(1)).toContainText('€120.00');
        await expect(austria.nth(1)).toContainText(`E2E shared EUR ${suffix}`);
        await saveScreenshot(page, 'oss-2001-market-price-removal', { fullPage: false });
        await dialog.getByRole('button', { name: 'Remove Market price' }).click();
        await expect(page.getByText('Market price removed')).toBeVisible();
        const [list] = await marketList(markets.at);
        expect(list).toBeDefined();
        expect(await entryOf(list.id, variantId)).toBeUndefined();
    });

    test('tells a role that cannot create price lists whom to ask', async ({ browser }) => {
        const email = await fixtures.createAdministratorWithRole(
            `e2e-market-price-${suffix}`,
            ['ReadCatalog', 'ReadProduct', 'ReadPriceList', 'UpdatePriceList', 'ReadSettings'],
            { kind: 'STORE', storeId },
        );
        const { page, close } = await fixtures.signIn(browser, email);
        try {
            const dialog = await openDialog(page);
            await chooseMarket(page, `${storeCode}-gb`);
            await expect(dialog).toContainText('Your role cannot create price lists');
            await expect(dialog).toContainText(`Ask an administrator who manages prices in ${storeCode}`);
            await dialog.getByLabel(/^Price in /).fill('95');
            await expect(dialog.getByRole('button', { name: 'Save Market price' })).toBeDisabled();
            await saveScreenshot(page, 'oss-2001-market-price-no-create', { fullPage: false });
        } finally {
            await close();
        }
    });

    test('never changes Markets, sales channels or Stores', () => {
        const settings = requests.filter(body =>
            /\b(createMarket|updateMarket|deleteMarket|updateSalesChannel|createSalesChannel|updateStore)\b/.test(
                body,
            ),
        );
        expect(settings).toEqual([]);
        expect(requests.some(body => body.includes('savePriceListEntryChanges'))).toBe(true);
    });
});

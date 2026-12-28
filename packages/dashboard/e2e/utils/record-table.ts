import { expect, type Page } from '@playwright/test';

interface ParentRecord {
    /** The name in the list, which links to the detail page. */
    name: string;
    /** The name of a row in the table of the detail page. */
    row: string;
}

/**
 * Opens a record from its list, goes back, and opens another one without a page load. The table on
 * the second detail page has to draw loading rows, then its own rows, and never a row of the first.
 */
export async function expectOwnRowsOfEachRecord(
    page: Page,
    { listPath, query, records }: { listPath: string; query: string; records: [ParentRecord, ParentRecord] },
) {
    const [first, second] = records;
    const openFromList = async ({ name }: ParentRecord) => {
        await page
            .getByRole('textbox', { name: /^Search/ })
            .first()
            .fill(name);
        await page.getByRole('link', { name, exact: true }).click();
        await expect(page.getByTestId('page-heading')).toHaveText(name);
    };
    const row = ({ row: name }: ParentRecord) => page.getByRole('link', { name, exact: true });

    await page.goto(listPath);
    await openFromList(first);
    await expect(row(first)).toBeVisible();
    await page.goBack();

    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    await page.route('**/admin-api**', async route => {
        if ((route.request().postData() ?? '').includes(`query ${query}`)) await held;
        await route.continue();
    });
    await openFromList(second);
    await expect(page.locator('tbody[aria-busy="true"]')).toBeVisible();
    await expect(row(first)).toHaveCount(0);
    release();
    await expect(row(second)).toBeVisible();
    await expect(row(first)).toHaveCount(0);
}

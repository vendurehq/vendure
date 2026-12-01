import { type Locator, type Page, expect, test } from '@playwright/test';

import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

async function insertTable(editor: Locator) {
    await editor.evaluate((element: any) =>
        element.editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    );
}

/** How far each table control is from its place beside the table, in whole pixels. */
function controlOffsets(cell: Locator) {
    return cell.evaluate(element => {
        const cellRect = element.getBoundingClientRect();
        const table = element.closest('table')!.getBoundingClientRect();
        const places = {
            'Column options': [cellRect.left + cellRect.width / 2 - 12, table.top - 30],
            'Row options': [table.left - 30, cellRect.top + cellRect.height / 2 - 12],
            'Delete table': [table.right - 30, table.bottom - 30],
        };
        return Object.fromEntries(
            Object.entries(places).map(([label, [left, top]]) => {
                const control = document.querySelector(`button[aria-label="${label}"]`)!;
                const rect = control.parentElement!.getBoundingClientRect();
                const offset = [rect.left - left, rect.top - top];
                return [label, offset.map(value => (Math.abs(value) < 1 ? 0 : Math.round(value)))];
            }),
        );
    });
}

async function expectControlsBesideTable(cell: Locator) {
    await expect
        .poll(() => controlOffsets(cell))
        .toEqual({ 'Column options': [0, 0], 'Row options': [0, 0], 'Delete table': [0, 0] });
}

async function scrollBy(scroller: Locator, distance: number) {
    const scrolled = await scroller.evaluate((element, top) => {
        const before = element.scrollTop;
        element.scrollBy(0, top);
        return element.scrollTop - before;
    }, distance);
    expect(scrolled).not.toBe(0);
}

async function openAddressDialog(page: Page) {
    const client = new VendureAdminClient(page);
    await client.login();
    const { customers } = await client.gql(`query { customers(options: { take: 1 }) { items { id } } }`);
    await page.goto(`/customers/${customers.items[0].id}`);
    await page.getByRole('button', { name: 'Add new address' }).click();
    return page.getByRole('dialog', { name: 'Add new address' });
}

// OSS-1740 — a dialog is the containing block of its fixed children, so the table
// controls of a rich text field in a dialog were drawn away from the table
test.describe('Rich text table controls', () => {
    // Low enough for the address dialog to scroll
    test.use({ viewport: { width: 1440, height: 700 } });

    test('stay beside the table in a dialog, also after a scroll', async ({ page }) => {
        const dialog = await openAddressDialog(page);
        const editor = dialog.locator('.ProseMirror');
        await insertTable(editor);
        const cell = editor.locator('td').first();
        await cell.click();

        await expectControlsBesideTable(cell);
        await scrollBy(dialog, -40);
        await expectControlsBesideTable(cell);

        await dialog.getByRole('button', { name: 'Row options' }).click();
        await expect(page.getByRole('menu')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menu')).toBeHidden();
        await expect(dialog).toBeVisible();

        await dialog.getByRole('button', { name: 'Column options' }).click();
        await page.getByRole('menuitem', { name: 'Add column after' }).click();
        await expect(editor.locator('tr').first().locator('th')).toHaveCount(4);

        await dialog.getByRole('button', { name: 'Delete table' }).click();
        await expect(editor.locator('table')).toHaveCount(0);
        await expect(dialog).toBeVisible();
    });

    test('follow the table when a page scrolls', async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const { products } = await client.gql(`query { products(options: { take: 1 }) { items { id } } }`);
        await page.goto(`/products/${products.items[0].id}`);
        const editor = page.getByTestId('rich-text-editor').first().locator('.ProseMirror');
        await insertTable(editor);
        const cell = editor.locator('td').first();
        await cell.click();

        await expectControlsBesideTable(cell);
        await scrollBy(page.locator('[data-slot="app-shell-main"]'), 60);
        await expectControlsBesideTable(cell);
    });
});

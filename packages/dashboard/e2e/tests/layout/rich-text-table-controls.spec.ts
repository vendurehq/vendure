import { type Locator, type Page, expect, test } from '@playwright/test';

import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

/** Opens a product and inserts a table into its description, which is not saved. */
async function insertTable(page: Page) {
    const client = new VendureAdminClient(page);
    await client.login();
    const { products } = await client.gql(`query { products(options: { take: 1 }) { items { id } } }`);
    await page.goto(`/products/${products.items[0].id}`);
    const editor = page.getByTestId('rich-text-editor').first().locator('.ProseMirror');
    // Out of the undo history, which otherwise joins the insert and the next quick edit into one step
    await editor.evaluate((element: any) =>
        element.editor
            .chain()
            .focus()
            .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
            .setMeta('addToHistory', false)
            .run(),
    );
    return editor;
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

async function scrollPage(page: Page, distance: number) {
    const scrolled = await page.locator('[data-slot="app-shell-main"]').evaluate((element, top) => {
        const before = element.scrollTop;
        element.scrollBy(0, top);
        return element.scrollTop - before;
    }, distance);
    expect(scrolled).not.toBe(0);
}

// OSS-1740 — the table controls are fixed elements, so they have to follow their containing
// block and every scroll
test.describe('Rich text table controls', () => {
    test('follow the table when the page scrolls', async ({ page }) => {
        const editor = await insertTable(page);
        const cell = editor.locator('td').first();
        await cell.click();

        await expectControlsBesideTable(cell);
        await scrollPage(page, 60);
        await expectControlsBesideTable(cell);
    });

    // A dialog popup is a scroll container with a `translate`, which makes it the containing
    // block of its fixed descendants. No seeded dialog has a rich text field, so the page's
    // scroll container takes that role here.
    test('stay beside the table in a translated scroll container, as in a dialog', async ({ page }) => {
        const editor = await insertTable(page);
        await page.locator('[data-slot="app-shell-main"]').evaluate(element => {
            element.style.translate = '0px';
        });
        const cell = editor.locator('td').first();
        await cell.click();

        await expectControlsBesideTable(cell);
        await scrollPage(page, 60);
        await expectControlsBesideTable(cell);

        await page.getByRole('button', { name: 'Column options' }).click();
        await page.getByRole('menuitem', { name: 'Add column after' }).click();
        await expect(editor.locator('tr').first().locator('th')).toHaveCount(4);

        await page.getByRole('button', { name: 'Delete table' }).click();
        await expect(editor.locator('table')).toHaveCount(0);
    });

    // OSS-1533 — the red of these items was set by hand, and they lost it while they had focus
    for (const { menu, label, selector } of [
        { menu: 'Column options', label: 'Delete column', selector: 'tr:first-child > *' },
        { menu: 'Row options', label: 'Delete row', selector: 'tr' },
    ]) {
        test(`${label} stays red on focus, deletes once and can be undone`, async ({ page }) => {
            const editor = await insertTable(page);
            await editor.locator('td').first().click();
            await page.getByRole('button', { name: menu }).click();

            const item = page.getByRole('menuitem', { name: label });
            await expect(item).toHaveAttribute('data-variant', 'destructive');
            const red = await item.evaluate(element => getComputedStyle(element).color);
            await item.hover();
            await expect(item).toBeFocused();
            await expect(item).toHaveCSS('color', red);
            await item.click();
            await expect(editor.locator(selector)).toHaveCount(2);

            await editor.press('ControlOrMeta+z');
            await expect(editor.locator(selector)).toHaveCount(3);
        });
    }
});

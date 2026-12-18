import { expect, test } from '@playwright/test';

import { createCrudTestSuite } from '../../utils/crud-test-factory.js';

test.describe('Zones', () => {
    test.describe.configure({ mode: 'serial' });

    createCrudTestSuite({
        entityName: 'zone',
        entityNamePlural: 'zones',
        listPath: '/zones',
        listTitle: 'Zones',
        newButtonLabel: 'New Zone',
        newPageTitle: 'New zone',
        createFields: [{ label: 'Name', value: 'E2E Test Zone' }],
        updateFields: [{ label: 'Name', value: 'E2E Test Zone Updated' }],
        hasSearch: false,
        hasBulkDelete: true,
    });

    // OSS-1674 — the countries sheet has no column settings, and selecting a row still
    // offers the bulk action
    test('should offer the bulk action but no column settings in the countries sheet', async ({ page }) => {
        await page.goto('/zones');
        await page
            .getByRole('row', { name: /Europe/ })
            .getByRole('button', { name: 'Edit members' })
            .click();
        const sheet = page.getByRole('dialog');
        const country = sheet.getByRole('row', { name: /Austria/ });
        await expect(country).toBeVisible();
        await expect(sheet.getByTestId('dt-column-settings-trigger')).toHaveCount(0);

        await country.getByRole('checkbox').click();
        await sheet
            .getByRole('toolbar', { name: 'Bulk actions' })
            .getByRole('button', { name: 'Actions' })
            .click();
        await expect(page.getByRole('menuitem', { name: 'Remove from zone' })).toBeVisible();
    });
});

import { type Page, expect, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';

// Regression: https://github.com/vendurehq/vendure/issues/4173
// Fix PR: https://github.com/vendurehq/vendure/pull/4198
//
// Creating a Store with missing required fields showed a raw GraphQL error toast, and the
// offending fields were not highlighted. Required `ID!` relations (the default zones) were seeded
// with '' and passed the generated `z.string()`. The Store form, which replaces the old Channel form,
// must flag them in place.

test.describe('Issue #4173: Store form validation', () => {
    const detailPage = (page: Page) =>
        new BaseDetailPage(page, { newPath: '/stores/new', pathPrefix: '/stores/', newTitle: 'New store' });

    test('should show inline errors instead of a raw GraphQL toast when required fields are missing', async ({
        page,
    }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        // Fill only the code, which also makes the form dirty, so the Create button is enabled
        await dp.fillInput('Code', 'e2e-incomplete-store');
        await dp.clickCreate();

        for (const label of ['Token', 'Currency', 'Default tax zone', 'Default shipping zone']) {
            await expect(dp.formItem(label).getByText('This field is required')).toBeVisible();
        }
        // The mutation never leaves the client, so there is no raw GraphQL error toast
        await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
        await expect(page).toHaveURL(/\/stores\/new$/);
    });

    test('should clear the error once a required field is filled', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('Code', 'e2e-incomplete-store');
        await dp.clickCreate();
        await expect(dp.formItem('Token').getByText('This field is required')).toBeVisible();

        await dp.fillInput('Token', 'e2e-some-token');
        await expect(dp.formItem('Token').getByText('This field is required')).not.toBeVisible();
    });
});

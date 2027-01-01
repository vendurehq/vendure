import { expect, test } from '@playwright/test';

test.describe('Dashboard Insights', () => {
    test('should display the insights page', async ({ page }) => {
        await page.goto('/');

        await expect(page.getByTestId('page-heading')).toBeVisible();
    });

    test('should display the date range picker', async ({ page }) => {
        await page.goto('/');
        await expect(page.getByTestId('page-heading')).toBeVisible();

        const dateRangePicker = page.locator('[data-slot="date-range-picker"]').getByRole('button');
        await expect(dateRangePicker).toBeVisible();
    });

    test('should toggle edit layout mode', async ({ page }) => {
        await page.goto('/');
        await expect(page.getByTestId('page-heading')).toBeVisible();

        // Click the icon-only "Edit layout" button
        const editButton = page.getByRole('button', { name: 'Edit layout' });
        await expect(editButton).toBeVisible();
        await editButton.click();

        // Button should change to "Save Layout"
        await expect(page.getByRole('button', { name: 'Save Layout' })).toBeVisible();

        // Click "Save Layout" to exit edit mode
        await page.getByRole('button', { name: 'Save Layout' }).click();

        // Button should return to the "Edit layout" icon button
        await expect(page.getByRole('button', { name: 'Edit layout' })).toBeVisible();
    });
});

// #6215 - both widgets must request the browser timezone even with a UTC server.
test.describe('Insights timezone', () => {
    test.use({ timezoneId: 'America/Santiago' });
    test('sends browser timezone for chart and summary metrics', async ({ page }) => {
        const requests: { query: string; variables: Record<string, unknown> }[] = [];
        page.on('request', request => {
            if (request.method() !== 'POST') return;
            try {
                const body = request.postDataJSON();
                if (body.query?.includes('dashboardMetricSummary')) requests.push(body);
            } catch {
                /* Other requests need not contain JSON. */
            }
        });
        await page.goto('/');
        await expect(page.getByTestId('page-heading')).toBeVisible();
        await expect
            .poll(() => requests.filter(request => request.query.includes('GetOrderChartData')).length)
            .toBeGreaterThan(0);
        await expect
            .poll(() => requests.filter(request => request.query.includes('GetOrderSummaryMetrics')).length)
            .toBeGreaterThan(0);
        expect(requests.every(request => request.variables.timeZone === 'America/Santiago')).toBe(true);
        await expect(page.getByText('Metrics', { exact: true }).first()).toBeVisible();
        await expect(page.getByText('Orders Summary', { exact: true }).first()).toBeVisible();
    });
});

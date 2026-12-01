import { Browser, expect, Locator, test } from '@playwright/test';

import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

// OSS-1757 — with many channels, only the channel list of the switcher scrolls
test.describe('Channel switcher with a scrolling channel list', () => {
    test.describe.configure({ mode: 'serial' });
    // Short enough that the list scrolls
    test.use({ viewport: { width: 1440, height: 600 } });

    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const channelCodes = Array.from(
        { length: 12 },
        (_, i) => `scroll-${suffix}-${String(i + 1).padStart(2, '0')}`,
    );
    const channelIds: string[] = [];

    async function adminClient(browser: Browser) {
        const context = await browser.newContext();
        const client = new VendureAdminClient(await context.newPage());
        await client.login();
        return { client, context };
    }

    test.beforeAll(async ({ browser }) => {
        const { client, context } = await adminClient(browser);
        for (const code of channelCodes) {
            const { id } = await client.createChannel(code);
            channelIds.push(id);
        }
        await context.close();
    });

    test.afterAll(async ({ browser }) => {
        const { client, context } = await adminClient(browser);
        for (const id of channelIds) {
            await client.deleteChannel(id);
        }
        await context.close();
    });

    const top = async (locator: Locator) => (await locator.boundingBox())!.y;
    const bottom = async (locator: Locator) => {
        const box = (await locator.boundingBox())!;
        return box.y + box.height;
    };

    test('keeps the header and the filter field above the scrolling list', async ({ page }) => {
        await page.goto('/');
        await page.locator('[data-slot="sidebar"]').getByRole('button').first().click();
        const menu = page.locator('[data-slot="dropdown-menu-content"]');
        const label = menu.getByText('Channels', { exact: true });
        const filter = menu.getByRole('textbox', { name: 'Filter channels' });
        await expect(filter).toBeFocused();
        // The popup scales in, so positions read before the animation ends are off
        await menu.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));

        const labelTop = await top(label);
        const filterTop = await top(filter);
        const addChannel = menu.getByRole('menuitem', { name: 'Add channel' });
        await expect(addChannel).not.toBeInViewport();
        // The list does not scroll sideways
        const viewport = menu.locator('[data-slot="scroll-area-viewport"]');
        expect(await viewport.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);

        await menu.getByRole('menuitem', { name: channelCodes[2] }).hover();
        await page.mouse.wheel(0, 100_000);

        await expect(addChannel).toBeInViewport({ ratio: 1 });
        expect(await top(label)).toBe(labelTop);
        expect(await top(filter)).toBe(filterTop);
    });

    test('scrolls an item focused by keyboard into view below the filter field', async ({ page }) => {
        await page.goto('/');
        const trigger = page.locator('[data-slot="sidebar"]').getByRole('button').first();
        await trigger.focus();
        await page.keyboard.press('Enter');
        const menu = page.locator('[data-slot="dropdown-menu-content"]');
        const filter = menu.getByRole('textbox', { name: 'Filter channels' });
        const first = menu.getByRole('menuitem', { name: channelCodes[0] });
        const addChannel = menu.getByRole('menuitem', { name: 'Add channel' });
        await expect(menu.getByRole('menuitem').first()).toBeFocused();

        // Down to the end of the list, then back up
        await page.keyboard.press('End');
        await expect(addChannel).toBeFocused();
        await expect(addChannel).toBeInViewport({ ratio: 1 });
        await expect(first).not.toBeInViewport({ ratio: 1 });

        const itemCount = await menu.getByRole('menuitem').count();
        const arrowUpTo = async (item: Locator) => {
            for (let i = 0; i < itemCount; i++) {
                if (await item.evaluate(el => el === document.activeElement)) break;
                await page.keyboard.press('ArrowUp');
            }
            await expect(item).toBeFocused();
        };

        // A row in the middle of the list stops below the 4px gap, not under it
        const middle = menu.getByRole('menuitem', { name: channelCodes[3] });
        await arrowUpTo(middle);
        const viewport = menu.locator('[data-slot="scroll-area-viewport"]');
        await expect.poll(async () => (await top(middle)) - (await top(viewport))).toBeGreaterThan(3.5);

        await arrowUpTo(first);
        await expect(first).toBeInViewport({ ratio: 1 });
        await expect(filter).toBeInViewport({ ratio: 1 });
        expect(await top(first)).toBeGreaterThanOrEqual(await bottom(filter));
    });
});

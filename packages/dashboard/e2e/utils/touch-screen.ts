import { type Page } from '@playwright/test';

/** Makes the page match `@media (hover: none)`, as on a touch screen. */
export async function emulateTouchScreen(page: Page) {
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
}

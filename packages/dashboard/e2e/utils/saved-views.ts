import { type Locator, type Page, expect } from '@playwright/test';

export type SettingsStore = Record<string, unknown>;

/**
 * Serves the settings-store queries from `store`, because the e2e server has no Dashboard settings
 * store and the saved views need one. A write fails, as the server reports it, when `rejectWrite`
 * returns true for its key. Other requests go on to the server.
 */
export async function serveSettingsStore(
    page: Page,
    store: SettingsStore = {},
    options: { rejectWrite?: (key: string) => boolean } = {},
): Promise<SettingsStore> {
    await page.route('**/admin-api**', async route => {
        const request = route.request();
        const body = request.method() === 'POST' ? request.postDataJSON() : undefined;
        const query: string = body?.query ?? '';
        if (query.includes('GetSettingsStoreValue')) {
            return route.fulfill({
                json: { data: { getSettingsStoreValue: store[body.variables.key] ?? null } },
            });
        }
        if (query.includes('SetSettingsStoreValue')) {
            const { key, value } = body.variables.input;
            if (options.rejectWrite?.(key)) {
                return route.fulfill({
                    json: { data: { setSettingsStoreValue: { key, result: false, error: 'Write failed' } } },
                });
            }
            store[key] = value;
            return route.fulfill({
                json: { data: { setSettingsStoreValue: { key, result: true, error: null } } },
            });
        }
        return route.fallback();
    });
    return store;
}

/** Assert that the boxes of `control` and `other` do not intersect. */
export async function expectNoOverlap(control: Locator, other: Locator) {
    const a = await control.boundingBox();
    const b = await other.boundingBox();
    expect(a, 'the control has a box').not.toBeNull();
    expect(b, 'the other element has a box').not.toBeNull();
    const overlaps =
        a!.x < b!.x + b!.width &&
        b!.x < a!.x + a!.width &&
        a!.y < b!.y + b!.height &&
        b!.y < a!.y + a!.height;
    expect(overlaps, `"${await control.innerText()}" overlaps ${other}`).toBe(false);
}

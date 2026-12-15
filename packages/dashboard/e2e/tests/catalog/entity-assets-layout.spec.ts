import { expect, type Locator, type Page, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import path from 'path';

import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

type Box = { x: number; y: number; width: number; height: number };

async function box(locator: Locator): Promise<Box> {
    const result = await locator.boundingBox();
    if (!result) throw new Error('The element has no box');
    return result;
}

function expectInside(inner: Box, outer: Box, name: string) {
    expect(inner.x, `${name}: left edge`).toBeGreaterThanOrEqual(outer.x - 0.5);
    expect(inner.x + inner.width, `${name}: right edge`).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
}

async function openAssets(page: Page, productId: string, count: number) {
    await page.goto(`/products/${productId}`);
    const featured = page.getByTestId('entity-assets-featured');
    await expect(featured).toBeVisible();
    const field = featured.locator('xpath=ancestor::fieldset[1]');
    const tiles = field.getByRole('button', { name: /^Reorder / });
    await expect(tiles).toHaveCount(count);
    const add = field.getByRole('button', { name: 'Add asset' });
    await expect(add).toBeVisible();
    const card = featured.locator('xpath=ancestor::*[@data-slot="card"][1]');
    return { featured, field, tiles, add, card };
}

type Assets = Awaited<ReturnType<typeof openAssets>>;

/**
 * The assets field against its own grid: the full grid, or its first column, which is half of the
 * grid without the gap between the columns.
 */
async function expectFieldSpan(field: Locator, span: 'full' | 'first half') {
    const fieldBox = await box(field);
    const grid = field.locator('xpath=..');
    const gridBox = await box(grid);
    const columnGap = await grid.evaluate(el => parseFloat(getComputedStyle(el).columnGap));
    const width = span === 'full' ? gridBox.width : (gridBox.width - columnGap) / 2;
    expect(fieldBox.x, 'assets field: start').toBeCloseTo(gridBox.x, 0);
    expect(fieldBox.width, `assets field: ${span} of its grid`).toBeCloseTo(width, 0);
}

/**
 * The featured asset, every thumbnail and Add asset inside the assets field, and the Actions
 * button furthest to the right inside the card: it sits on the corner of its thumbnail, over the
 * card padding.
 */
async function expectAssetsInsideField({ featured, field, tiles, add, card }: Assets, count: number) {
    const fieldBox = await box(field);
    expectInside(await box(featured), fieldBox, 'featured asset');
    for (let i = 0; i < count; i++) {
        expectInside(await box(tiles.nth(i)), fieldBox, `thumbnail ${i + 1}`);
    }
    expectInside(await box(add), fieldBox, 'Add asset');

    const actions = field.getByRole('button', { name: /^Actions for / });
    await expect(actions).toHaveCount(count);
    const actionBoxes = await Promise.all(Array.from({ length: count }, (_, i) => box(actions.nth(i))));
    const rightmost = actionBoxes.reduce((a, b) => (b.x + b.width > a.x + a.width ? b : a));
    expectInside(rightmost, await box(card), 'rightmost Actions button');
}

test.describe('Product assets row', () => {
    let client: VendureAdminClient;
    let productId: string | undefined;

    /** A product of its own with the first `count` seeded assets, the first one featured. */
    async function createProduct(count: number) {
        const { assets } = await client.gql(
            `query ($take: Int) { assets(options: { take: $take, sort: { id: ASC } }) { items { id } } }`,
            { take: count },
        );
        const assetIds = (assets.items as Array<{ id: string }>).map(asset => asset.id);
        if (assetIds.length < count) {
            throw new Error(`${count} seeded assets are needed, found ${assetIds.length}`);
        }
        const { createProduct: created } = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    featuredAssetId: assetIds[0],
                    assetIds,
                    translations: [
                        {
                            languageCode: 'en',
                            name: `E2E Asset Row ${count}`,
                            slug: `e2e-asset-row-${count}-${randomUUID()}`,
                            description: '',
                        },
                    ],
                },
            },
        );
        productId = created.id as string;
        return productId;
    }

    test.beforeEach(async ({ page }) => {
        client = new VendureAdminClient(page);
        await client.login();
        // The seeded asset URLs do not resolve, and an image that fails to load is replaced by the
        // placeholder (OSS-1622). Serve a real image instead.
        await page.route('http://test-asset.local/**', route =>
            route.fulfill({
                contentType: 'image/jpeg',
                path: path.resolve('../core/e2e/fixtures/assets/derick-david-409858-unsplash.jpg'),
            }),
        );
    });

    test.afterEach(async () => {
        if (productId) {
            await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: productId });
            productId = undefined;
        }
    });

    // OSS-1957 — at 390px there was no room for three thumbnails beside the featured asset: the
    // card cut off Add asset with two assets, and the third thumbnail with four.
    for (const count of [2, 4]) {
        test(`fits ${count} assets and Add asset inside the field at 390px`, async ({ page }) => {
            await page.setViewportSize({ width: 390, height: 844 });
            const assets = await openAssets(page, await createProduct(count), count);
            await expectAssetsInsideField(assets, count);
        });
    }

    // OSS-1957 — at 500px the card was just wide enough to split the form in two, and the assets
    // field was a 204px half column. It now takes the full width of its grid.
    test('fits 4 assets inside the field at 500px', async ({ page }) => {
        await page.setViewportSize({ width: 500, height: 900 });
        const assets = await openAssets(page, await createProduct(4), 4);
        await expectFieldSpan(assets.field, 'full');
        await expectAssetsInsideField(assets, 4);
    });

    // OSS-1957 — with room for them, the assets field takes the first column of its grid, and the
    // thumbnails stay in rows of three beside the featured asset.
    test('keeps rows of three thumbnails beside the featured asset at 1440px', async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        const { featured, field, tiles, add } = await openAssets(page, await createProduct(4), 4);
        await expectFieldSpan(field, 'first half');
        const featuredBox = await box(featured);
        const boxes = await Promise.all([0, 1, 2, 3].map(i => box(tiles.nth(i))));
        const addBox = await box(add);
        const tile = boxes[0];
        const step = boxes[1].x - tile.x;
        const gap = step - tile.width;

        // The tiles keep their size: nothing in the row shrinks them to fit.
        expect(featuredBox.width, 'featured asset width').toBeCloseTo(136, 0);
        expect(tile.width, 'thumbnail width').toBeCloseTo(64, 0);
        expect(gap, 'gap between thumbnails').toBeCloseTo(8, 0);

        expect(tile.x).toBeCloseTo(featuredBox.x + featuredBox.width + gap, 0);
        expect(tile.y).toBeCloseTo(featuredBox.y, 0);
        for (const next of boxes.slice(1, 3)) {
            expect(next.y).toBeCloseTo(tile.y, 0);
        }
        expect(boxes[2].x).toBeCloseTo(tile.x + 2 * step, 0);
        expect(boxes[3].x).toBeCloseTo(tile.x, 0);
        expect(boxes[3].y).toBeCloseTo(tile.y + tile.height + gap, 0);
        expect(addBox.x).toBeCloseTo(boxes[1].x, 0);
        expect(addBox.y).toBeCloseTo(boxes[3].y, 0);
    });
});

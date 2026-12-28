import { type Browser, expect, type Page, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { VendureAdminClient } from '../utils/vendure-admin-client.js';

import { percentile } from './harness/navigation-metrics.js';

/**
 * Measures the table of the "Manage variants" page, which draws each variant of a product on one
 * page. It is a measurement, not a gate, and runs only with VARIANT_TABLE_SAMPLES=<n> (see
 * playwright.config.ts). See ./VARIANT_TABLE_BASELINE.md.
 */

const COLOURS = 10;
const SIZES = 10;
/** The number of lengths of each fixture. A product has 100 variants for each length. */
const LENGTHS = [1, 5, 10];
/** How much slower than the machine the page runs. */
const CPU_SLOWDOWNS = [1, 4];
const TAB_PRESSES = 30;
/** How the page draws its rows, for the output. Change it together with the page. */
const RENDERING = 'current';

interface Fixture {
    variants: number;
    productId: string;
    groupIds: string[];
    variantIds: string[];
}

type Metrics = Record<string, number>;

/** Creates a product with a variant for each colour, size and length, and a colour that none has. */
async function createFixture(client: VendureAdminClient, prefix: string, lengths: number): Promise<Fixture> {
    const en = (name: string) => [{ languageCode: 'en', name }];
    const productName = `${prefix} ${lengths}`;
    const { createProduct } = await client.gql(
        `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
        {
            input: {
                translations: [
                    {
                        languageCode: 'en',
                        name: productName,
                        slug: productName.toLowerCase().replace(/ /g, '-'),
                        description: '',
                    },
                ],
            },
        },
    );
    const groups: Array<{ id: string; options: Array<{ id: string; name: string }> }> = [];
    for (const [name, count] of [
        ['Colour', COLOURS + 1],
        ['Size', SIZES],
        ['Length', lengths],
    ] as const) {
        const { createProductOptionGroup } = await client.gql(
            `mutation ($input: CreateProductOptionGroupInput!) {
                createProductOptionGroup(input: $input) { id options { id name } }
            }`,
            {
                input: {
                    code: `${productName}-${name}`,
                    translations: en(name),
                    options: Array.from({ length: count }, (_, i) => ({
                        code: `${productName}-${name}-${i}`,
                        translations: en(`${name} ${i}`),
                    })),
                },
            },
        );
        const byNumber = (o: { name: string }) => Number(o.name.split(' ')[1]);
        createProductOptionGroup.options.sort(
            (a: { name: string }, b: { name: string }) => byNumber(a) - byNumber(b),
        );
        groups.push(createProductOptionGroup);
        await client.gql(
            `mutation ($productId: ID!, $optionGroupId: ID!) {
                addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) { id }
            }`,
            { productId: createProduct.id, optionGroupId: createProductOptionGroup.id },
        );
    }
    const [colours, sizes, lengthOptions] = groups.map(group => group.options);
    const inputs = colours.slice(0, COLOURS).flatMap(colour =>
        sizes.flatMap(size =>
            lengthOptions.map((length, l) => ({
                productId: createProduct.id,
                sku: `${productName}-${colour.id}-${size.id}-${length.id}`,
                // The names differ in length, as real ones do, so the widest name is on one row only
                translations: en(
                    `${productName} ${colour.name} ${size.name} ${length.name}${' extra'.repeat(l % 4)}`,
                ),
                optionIds: [colour.id, size.id, length.id],
                prices: [{ currencyCode: 'USD', price: 1000 }],
            })),
        ),
    );
    for (let i = 0; i < inputs.length; i += 50) {
        await client.gql(
            `mutation ($input: [CreateProductVariantInput!]!) { createProductVariants(input: $input) { id } }`,
            { input: inputs.slice(i, i + 50) },
        );
    }
    // In the order of the table
    const { product } = await client.gql(`query ($id: ID!) { product(id: $id) { variants { id } } }`, {
        id: createProduct.id,
    });
    return {
        variants: inputs.length,
        productId: createProduct.id,
        groupIds: groups.map(group => group.id),
        variantIds: product.variants.map((v: { id: string }) => v.id),
    };
}

const optionTestId = (fixture: Fixture, row: number, group: number) =>
    `variant-option-select-${fixture.variantIds[row]}-${fixture.groupIds[group]}`;

/**
 * The time from the next event of a type to the first frame in which an element matches `selector`.
 * The listener is there before `act` runs, so that it cannot miss the event.
 */
async function timeUntil(page: Page, event: string, selector: string, act: () => Promise<unknown>) {
    const timer = await page.evaluateHandle(
        args => {
            const time = new Promise<number>((resolve, reject) => {
                setTimeout(() => reject(new Error(`${args.selector} is not there`)), 30_000);
                const onEvent = (e: Event) => {
                    const frame = () =>
                        requestAnimationFrame(() => {
                            // The task after the frame, so that its layout and paint count too
                            const channel = new MessageChannel();
                            channel.port1.onmessage = () =>
                                document.querySelector(args.selector)
                                    ? resolve(performance.now() - e.timeStamp)
                                    : frame();
                            channel.port2.postMessage(0);
                        });
                    frame();
                };
                window.addEventListener(args.event, onEvent, { capture: true, once: true });
            });
            return { time };
        },
        { event, selector },
    );
    await act();
    return timer.evaluate(({ time }) => time);
}

const rowSelector = 'tbody tr:has([data-testid^="variant-option-select-"])';

/**
 * Opens the page with cached data, so that the time holds no request. The row that must be there is
 * the first one: a table can choose not to draw the rest.
 */
async function measureOpen(page: Page, fixture: Fixture): Promise<Metrics> {
    await page.goto(`/products/${fixture.productId}/variants`);
    await expect(page.getByTestId(optionTestId(fixture, 0, 0))).toBeVisible({ timeout: 60_000 });
    await page.locator(`a[href^="/products/${fixture.productId}"]`).first().click();
    const link = page.getByRole('link', { name: /Manage variants/i });
    await expect(link).toBeVisible();
    await page.waitForLoadState('networkidle');
    const first = `[data-testid="${optionTestId(fixture, 0, 0)}"]`;
    const openMs = await timeUntil(page, 'click', first, () => link.click());
    await page.waitForLoadState('networkidle');
    return {
        openMs,
        ...(await page.evaluate(selector => {
            const table = document.querySelector(selector)!.closest('table')!;
            return {
                rows: table.querySelectorAll(selector).length,
                nodes: table.querySelectorAll('*').length,
            };
        }, rowSelector)),
    };
}

/** Sets `window.tableScroller` to the element that scrolls the table up and down. */
async function findScroller(page: Page) {
    await page.evaluate(selector => {
        let element = document.querySelector(selector)!.closest('table')!.parentElement;
        while (
            element &&
            !(
                element.scrollHeight > element.clientHeight + 1 &&
                /auto|scroll/.test(getComputedStyle(element).overflowY) &&
                element.getAttribute('data-slot') !== 'table-container'
            )
        ) {
            element = element.parentElement;
        }
        (window as any).tableScroller = element ?? document.documentElement;
    }, rowSelector);
}

/** Scrolls from the top to the end, 400 px in each frame. */
async function measureScroll(page: Page): Promise<Metrics> {
    await findScroller(page);
    return page.evaluate(async selector => {
        const nextFrame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
        const table = document.querySelector(selector)!.closest('table')!;
        const header = table.querySelector('th')!;
        const scroller: Element = (window as any).tableScroller;
        scroller.scrollTop = 0;
        await nextFrame();
        const frames: number[] = [];
        let blankFrames = 0;
        let headerWidth = header.getBoundingClientRect().width;
        let widthChanges = 0;
        let last = await nextFrame();
        const end = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1;
        for (let i = 0; i < 200 && !end(); i++) {
            scroller.scrollTop += 400;
            const now = await nextFrame();
            frames.push(now - last);
            last = now;
            const { left, top, bottom } = table.tBodies[0].getBoundingClientRect();
            const hit = (y: number) =>
                y < top || y > bottom - 1 || document.elementFromPoint(left + 20, y)?.closest(selector);
            if (![0.3, 0.6, 0.95].every(part => hit(innerHeight * part))) blankFrames++;
            const width = header.getBoundingClientRect().width;
            if (Math.abs(width - headerWidth) > 0.5) widthChanges++;
            headerWidth = width;
        }
        frames.sort((a, b) => a - b);
        return {
            scrollFrameP95Ms: frames[Math.ceil(frames.length * 0.95) - 1],
            scrollFrameMaxMs: frames[frames.length - 1],
            blankFrames,
            widthChanges,
        };
    }, rowSelector);
}

/** Tabs through the controls of the rows from the middle of the table, then after a scroll away. */
async function measureKeyboard(page: Page, fixture: Fixture): Promise<Metrics> {
    const start = Math.floor(fixture.variants / 2);
    const expected = (press: number) => {
        // Each row has three selects and a delete button
        const row = start + Math.floor(press / 4);
        return press % 4 < 3 ? optionTestId(fixture, row, press % 4) : 'variant-delete-btn';
    };
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
    await scrollToRow(page, fixture, start);
    await page.getByTestId(optionTestId(fixture, start, 0)).focus();
    const times: number[] = [];
    let focusErrors = 0;
    for (let press = 1; press <= TAB_PRESSES; press++) {
        const next = `[data-testid="${expected(press)}"]:focus`;
        times.push(await timeUntil(page, 'keydown', next, () => page.keyboard.press('Tab')));
        if ((await focused()) !== expected(press)) focusErrors++;
    }
    // The focused row leaves the screen, and the next Tab must go on from it
    await page.evaluate(() => (window as any).tableScroller.scrollTo(0, 0));
    await page.waitForTimeout(300);
    if ((await focused()) !== expected(TAB_PRESSES)) focusErrors++;
    await page.keyboard.press('Tab');
    if ((await focused()) !== expected(TAB_PRESSES + 1)) focusErrors++;
    return { tabP50Ms: percentile(times, 50), focusErrors };
}

/** Scrolls until the row is drawn. */
async function scrollToRow(page: Page, fixture: Fixture, row: number) {
    await page.evaluate(
        async ({ testId, part }) => {
            const body = document.querySelector('[data-testid^="variant-option-select-"]')!.closest('tbody')!;
            for (let i = 0; i < 20; i++) {
                const { top, height } = body.getBoundingClientRect();
                (window as any).tableScroller.scrollTop += top + height * part - innerHeight / 2;
                await new Promise(resolve => setTimeout(resolve, 50));
                if (document.querySelector(`[data-testid="${testId}"]`)) return;
            }
        },
        { testId: optionTestId(fixture, row, 0), part: row / fixture.variants },
    );
}

/** Changes the colour of a variant to the one that no variant has, and back. */
async function measureEdit(page: Page, fixture: Fixture): Promise<Metrics> {
    const row = Math.floor(fixture.variants / 4);
    await scrollToRow(page, fixture, row);
    const testId = optionTestId(fixture, row, 0);
    const select = page.getByTestId(testId);
    const original = (await select.locator('[data-slot="select-value"]').textContent())!;
    const change = async (name: string) => {
        await select.click();
        const option = page.getByRole('option', { name, exact: true });
        await expect(option).toBeVisible();
        const cell = `td:has([data-testid="${testId}"])`;
        let editSavedMs = 0;
        // The spinner comes with the new option, and the check mark when the server saved it
        const editShownMs = await timeUntil(page, 'click', `${cell} [role="status"]`, async () => {
            editSavedMs = await timeUntil(page, 'click', `${cell} .text-success`, () => option.click());
        });
        await expect(select).toContainText(name);
        await page.waitForLoadState('networkidle');
        // The check mark goes away when the page has the saved variants again
        await expect(select.locator('..').locator('.text-success')).toBeHidden({
            timeout: 30_000,
        });
        return { editShownMs, editSavedMs };
    };
    const times = await change(`Colour ${COLOURS}`);
    await change(original);
    return times;
}

async function measure(browser: Browser, storageState: any, fixture: Fixture, slowdown: number) {
    const context = await browser.newContext({ storageState, reducedMotion: 'reduce' });
    try {
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: slowdown });
        return {
            ...(await measureOpen(page, fixture)),
            ...(await measureScroll(page)),
            ...(await measureKeyboard(page, fixture)),
            ...(await measureEdit(page, fixture)),
        };
    } finally {
        await context.close();
    }
}

/** The median and the 95th percentile of each number, as a table. */
function summary(samples: Array<{ condition: string; metrics?: Metrics }>) {
    const conditions = [...new Set(samples.map(s => s.condition))];
    const good = (condition: string) =>
        samples.filter(s => s.condition === condition).flatMap(s => (s.metrics ? [s.metrics] : []));
    const names = Object.keys(samples.find(s => s.metrics)?.metrics ?? {});
    const cell = (values: number[]) =>
        [50, 95].map(p => Math.round(percentile(values, p) * 10) / 10).join(' / ');
    return [
        `Rendering: ${RENDERING}`,
        '',
        `| Condition | n | ${names.join(' | ')} |`,
        `| --- | --: |${' --: |'.repeat(names.length)}`,
        ...conditions.map(condition => {
            const metrics = good(condition);
            const cells = names.map(name => (metrics.length ? cell(metrics.map(m => m[name])) : '-'));
            return `| ${condition} | ${metrics.length} | ${cells.join(' | ')} |`;
        }),
        '',
    ].join('\n');
}

test('variant table baseline', async ({ page, browser }, testInfo) => {
    test.setTimeout(6 * 60 * 60_000);
    const sampleTotal = Number(process.env.VARIANT_TABLE_SAMPLES);
    if (!Number.isInteger(sampleTotal) || sampleTotal < 1) {
        throw new Error('VARIANT_TABLE_SAMPLES must be a whole number from 1');
    }
    const dir = process.env.VARIANT_TABLE_OUTPUT ?? testInfo.outputPath('variant-table-baseline');
    fs.mkdirSync(dir, { recursive: true });

    const client = new VendureAdminClient(page);
    await client.login();
    const fixtures: Fixture[] = [];
    // Nothing is deleted at the end: the database is a copy in the memory of this run
    const prefix = `Variant table ${Date.now().toString(36)}`;
    for (const lengths of LENGTHS) fixtures.push(await createFixture(client, prefix, lengths));

    const conditions = fixtures.flatMap(fixture =>
        // 1000 variants on a slow CPU take more than the time limit of a step
        CPU_SLOWDOWNS.filter(slowdown => slowdown === 1 || fixture.variants <= 500).map(slowdown => ({
            name: `${fixture.variants} variants, CPU ×${slowdown}`,
            run: () => measure(browser, testInfo.project.use.storageState, fixture, slowdown),
        })),
    );
    const samples: Array<{ condition: string; load: number; metrics?: Metrics; failure?: string }> = [];
    // One sample of each condition in turn, so that a busy minute does not fall on one of them
    for (let sample = 1; sample <= sampleTotal; sample++) {
        for (const condition of conditions) {
            const base = { condition: condition.name, load: os.loadavg()[0] };
            try {
                samples.push({ ...base, metrics: await condition.run() });
            } catch (error) {
                samples.push({ ...base, failure: String((error as Error).message) });
            }
        }
        console.log(`sample ${sample}/${sampleTotal}, ${samples.filter(s => s.failure).length} failures`);
        fs.writeFileSync(path.join(dir, 'samples.json'), JSON.stringify(samples, null, 1));
    }
    fs.writeFileSync(path.join(dir, 'summary.md'), summary(samples));
    const environment = {
        rendering: RENDERING,
        revision: process.env.VARIANT_TABLE_REVISION ?? 'unknown',
        browser: `${browser.browserType().name()} ${browser.version()}`,
        viewport: testInfo.project.use.viewport,
        cpus: os.cpus().length,
    };
    fs.writeFileSync(path.join(dir, 'environment.json'), JSON.stringify(environment, null, 1));
    console.log(`Variant table baseline: ${dir}`);
});

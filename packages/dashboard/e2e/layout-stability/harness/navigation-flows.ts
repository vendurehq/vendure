import { type Browser, type BrowserContext, expect, type Locator, type Page } from '@playwright/test';

import { LoginPage } from '../../page-objects/login-page.js';
import { attemptAll, cleanUpOnFailure, withCleanUp } from '../../utils/clean-up.js';
import { ScopeFixtures } from '../../utils/scope-fixtures.js';

import { LIST_PAGE_ANCHORS, SHELL_ANCHORS, TABLE } from './anchors.js';
import { stepMetrics, type StepResult } from './navigation-metrics.js';
import { type Expected, installNavigationProbe, type PageState, type StartOn } from './navigation-probe.js';
import { installRecorder } from './recorder.js';

/**
 * The two journeys of the navigation baseline, and their data. `navigation.spec.ts` runs each once
 * as a check, `navigation-baseline.spec.ts` runs them many times and reports the numbers. See
 * ../NAVIGATION_BASELINE.md.
 */

export const PRODUCT_COUNT = 40;
export const PRODUCTS_PER_PAGE = 20;
export const CHILD_COUNT = 25;
/** Must be equal to CHILDREN_PAGE_SIZE in collections.tsx, which is not exported. */
export const CHILD_PAGE_SIZE = 20;
/** The product to open: the 15th row of page two, so that the page has to scroll. */
const PRODUCT_INDEX = PRODUCTS_PER_PAGE + 14;

const SCOPE_HEADERS = ['vendure-store', 'vendure-seller', 'vendure-market', 'vendure-sales-channel-token'];
const STEP_TIMEOUT_MS = 30_000;
const QUIET_MS = 500;

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

/** The Dashboard's Store and content language, as a signed-in browser has them. */
export interface NavigationScope {
    name: string;
    language: string;
    storeId?: string;
    storageState: StorageState;
}

interface Named {
    id: string;
    name: string;
}

export interface NavigationData {
    prefix: string;
    /** In the order of their names. */
    products: Named[];
    parentA: Named & { children: Named[] };
    parentB: Named & { children: Named[] };
    /** All Stores in English. */
    allStores: NavigationScope;
    /**
     * Creates a Store and gives its scope, in German. Only for a run without other specs: the Store
     * and the language change the pages that those specs measure.
     */
    addGermanStore(): Promise<NavigationScope>;
    /** The ids of the children of a Collection, in the order of the server. */
    childIds(parentId: string): Promise<string[]>;
    /** Puts the moved Collection back. */
    restoreTree(): Promise<void>;
    cleanUp(): Promise<void>;
}

/** Creates the data. When a part of it fails, the parts made so far are deleted. */
export async function createNavigationData(browser: Browser, prefix: string): Promise<NavigationData> {
    const fixtures = await ScopeFixtures.open(browser);
    const setLanguages = (availableLanguages: string[]) =>
        fixtures.gql(
            `mutation ($input: UpdateGlobalSettingsInput!) { updateGlobalSettings(input: $input) { __typename } }`,
            { input: { availableLanguages } },
        );
    const created: Created = { parentIds: [] };
    const cleanUp = () =>
        attemptAll([
            // The children go with their parent
            ...created.parentIds.map(
                id => () =>
                    fixtures.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, { id }),
            ),
            async () => created.languages && setLanguages(created.languages),
            () => fixtures.cleanUp(),
        ]);
    return cleanUpOnFailure(
        async () => ({
            ...(await fillNavigationData(browser, prefix, fixtures, created, setLanguages)),
            cleanUp,
        }),
        cleanUp,
    );
}

/** What the clean-up must undo, besides the data of the {@link ScopeFixtures}. */
interface Created {
    parentIds: string[];
    /** The languages of the GlobalSettings before the change. */
    languages?: string[];
}

async function fillNavigationData(
    browser: Browser,
    prefix: string,
    fixtures: ScopeFixtures,
    created: Created,
    setLanguages: (languages: string[]) => Promise<unknown>,
): Promise<Omit<NavigationData, 'cleanUp'>> {
    const number = (i: number) => String(i + 1).padStart(2, '0');

    const products: Named[] = [];
    for (let i = 0; i < PRODUCT_COUNT; i++) {
        const name = `${prefix} product ${number(i)}`;
        products.push({ id: (await fixtures.createProduct(name)).productId, name });
    }

    const createCollection = async (name: string, parentId?: string): Promise<Named> => {
        const slug = name.toLowerCase().replace(/\s+/g, '-');
        const { createCollection: collection } = await fixtures.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    parentId,
                    filters: [],
                    translations: [
                        { languageCode: 'en', name, slug, description: '' },
                        { languageCode: 'de', name: `${name} DE`, slug: `${slug}-de`, description: '' },
                    ],
                },
            },
        );
        if (!parentId) created.parentIds.push(collection.id);
        return { id: collection.id, name };
    };
    const createChildren = async (letter: string, parent: Named) => {
        const children: Named[] = [];
        for (let i = 0; i < CHILD_COUNT; i++) {
            children.push(await createCollection(`${prefix} child ${letter}${number(i)}`, parent.id));
        }
        return { ...parent, children };
    };

    // German must stay in the GlobalSettings until the clean-up. The Dashboard resets the content
    // language on a reload when only the Market has it.
    const addGermanStore = async () => {
        const { globalSettings } = await fixtures.gql(`query { globalSettings { availableLanguages } }`);
        const before: string[] = globalSettings.availableLanguages;
        created.languages = before;
        const storeCode = `${prefix.toLowerCase().replace(/\s+/g, '-')}-store`;
        await setLanguages([...new Set([...before, 'de'])]);
        const { zones } = await fixtures.gql(
            `query { zones(options: { filter: { name: { eq: "Europe" } } }) { items { id } } }`,
        );
        const { createStore } = await fixtures.gql(
            `mutation ($input: CreateStoreInput!) { createStore(input: $input) { id } }`,
            {
                input: {
                    code: storeCode,
                    token: storeCode,
                    defaultLanguageCode: 'en',
                    availableLanguageCodes: ['en', 'de'],
                    pricesIncludeTax: false,
                    currencyCode: 'USD',
                    // The Store shows the global Collections of the fixture
                    globalCatalog: 'ALL_EXCEPT',
                    defaultTaxZoneId: zones.items[0].id,
                    defaultShippingZoneId: zones.items[0].id,
                },
            },
        );
        fixtures.storeIds.push(createStore.id);
        return pickScope(
            browser,
            'Store, de',
            'de',
            async (page, pick) => {
                await pick(storeCode);
                const language = page.getByTestId('content-language-menu');
                await language.click();
                await page.getByRole('menuitem', { name: /^DE/ }).click();
                await expect(language).toContainText('German');
            },
            createStore.id,
        );
    };

    const allStores = await pickScope(browser, 'All Stores, en', 'en', (_, pick) => pick('All Stores'));

    // Both parents first, so that a spec that runs at the same time rarely puts a Collection between
    const rootA = await createCollection(`${prefix} parent A`);
    const rootB = await createCollection(`${prefix} parent B`);
    const parentA = await createChildren('A', rootA);
    const parentB = await createChildren('B', rootB);

    const childIds = async (parentId: string) => {
        const { collections } = await fixtures.gql(
            `query ($id: String!) {
                collections(options: { filter: { parentId: { eq: $id } }, take: 100 }) { items { id } }
            }`,
            { id: parentId },
        );
        return collections.items.map((item: { id: string }) => item.id);
    };

    return {
        prefix,
        products,
        parentA,
        parentB,
        allStores,
        addGermanStore,
        childIds,
        async restoreTree() {
            await fixtures.gql(
                `mutation ($input: MoveCollectionInput!) { moveCollection(input: $input) { id } }`,
                {
                    input: {
                        collectionId: parentA.children[CHILD_COUNT - 1].id,
                        parentId: parentA.id,
                        index: CHILD_COUNT - 1,
                    },
                },
            );
            expect(await childIds(parentA.id)).toEqual(parentA.children.map(c => c.id));
            expect(await childIds(parentB.id)).toEqual(parentB.children.map(c => c.id));
        },
    };
}

/** Signs in and picks a scope with the controls of the sidebar. */
async function pickScope(
    browser: Browser,
    name: string,
    language: string,
    choose: (page: Page, pick: (option: string) => Promise<void>) => Promise<void>,
    storeId?: string,
): Promise<NavigationScope> {
    // A session of its own: the clean-up deletes the Store, and the sessions that worked in it
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    return withCleanUp(
        async () => {
            const page = await context.newPage();
            const login = new LoginPage(page);
            await login.goto();
            await login.login('superadmin', 'superadmin');
            await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });

            const switcher = page.getByTestId('scope-switcher');
            await choose(page, async option => {
                await switcher.getByRole('button').first().click();
                await page
                    .getByRole('textbox', { name: 'Search Stores and Sellers' })
                    .fill(option === 'All Stores' ? '' : option);
                await page.getByRole('menuitem', { name: option }).first().click();
                await expect(switcher).toContainText(option);
            });
            return { name, language, storeId, storageState: await context.storageState() };
        },
        () => context.close(),
    );
}

/** One journey in a browser context of its own, and the steps it has measured. */
export class Journey {
    readonly steps: StepResult[] = [];

    private constructor(
        readonly page: Page,
        readonly scope: NavigationScope,
        private readonly context: BrowserContext,
    ) {}

    /** Opens a fresh signed-in context on `url`. The document load is the first step. */
    static async open(
        browser: Browser,
        scope: NavigationScope,
        options: { delayMs: number; step: string; url: string; expected: Expected },
    ) {
        const context = await browser.newContext({ storageState: scope.storageState });
        const page = await context.newPage();
        const journey = new Journey(page, scope, context);
        await page.addInitScript(installRecorder, [...SHELL_ANCHORS, ...LIST_PAGE_ANCHORS]);
        await page.addInitScript(installNavigationProbe, {
            delayMs: options.delayMs,
            quietMs: QUIET_MS,
            scopeHeaders: SCOPE_HEADERS,
            initial: options.expected,
        });
        await cleanUpOnFailure(
            async () => {
                await page.goto(options.url, { waitUntil: 'commit' });
                await page.waitForFunction(() => !!window.__navigation);
                await journey.finish(options.step, {
                    url: 'about:blank',
                    scrollTop: 0,
                    focus: 'none',
                    rows: [],
                });
            },
            () => journey.close(),
        );
        return journey;
    }

    /** Measures from the input that `action` makes to the frame that shows `expected`. */
    async measure(
        step: string,
        startOn: StartOn,
        expected: Expected,
        action: (page: Page) => Promise<unknown>,
    ): Promise<StepResult> {
        const before = await this.page.evaluate(
            ([next, on]) => {
                window.__layout!.start('measure');
                window.__navigation!.arm(next, on);
                return window.__navigation!.state();
            },
            [expected, startOn] as const,
        );
        await action(this.page);
        return this.finish(step, before);
    }

    back(step: string, expected: Expected) {
        return this.measure(step, 'back', expected, page => page.evaluate(() => window.__navigation!.back()));
    }

    /** Scrolls to a link and focuses it, and returns what the page must restore later. */
    async reach(link: Locator) {
        await link.evaluate(el => el.scrollIntoView({ block: 'center' }));
        await link.focus();
        // The router saves the scroll position at most every 100 ms. No user clicks sooner than that.
        await this.page.waitForTimeout(300);
        return this.page.evaluate(() => window.__navigation!.state());
    }

    /** Waits until the running requests have an answer and the page is quiet. For steps not measured. */
    async quiet() {
        await this.page.waitForLoadState('networkidle');
        await this.page.evaluate(() => window.__layout!.frames(3));
    }

    async close() {
        await this.context.close();
    }

    private async finish(step: string, before: PageState) {
        const { record, timeline } = await this.page
            .evaluate(async timeout => {
                const result = await window.__navigation!.done(timeout);
                return { record: result, timeline: window.__layout!.stop() };
            }, STEP_TIMEOUT_MS)
            .catch(error => {
                throw new Error(`Step "${step}": ${(error as Error).message}`);
            });
        // Every request of the page works in the language that the user picked
        const other = record.requests.find(r => r.language !== this.scope.language);
        if (other) throw new Error(`Step "${step}": ${other.name} asked for language ${other.language}`);
        const result = { step, before, record, timeline, metrics: stepMetrics(record, timeline) };
        this.steps.push(result);
        return result;
    }
}

/** The link of a row. The id must end there: `T_3` is not `T_30`. */
const rowLink = (id: string) => `[data-slot="data-table-row-link"]:is([href$="/${id}"], [href*="/${id}?"])`;

/** What the page kept when the user came back. */
export interface Restored {
    url: boolean;
    rows: boolean;
    scope: boolean;
    scrollBefore: number;
    scrollAfter: number;
    focusBefore: string;
    focusAfter: string;
}

function restored(
    before: PageState,
    back: StepResult,
    scope: NavigationScope,
    sameRows: (x: PageState, y: PageState) => boolean,
): Restored {
    const { end, requests } = back.record;
    return {
        url: end.url === before.url,
        rows: sameRows(end, before),
        scope: requests.every(
            r => r.language === scope.language && (r.scope['vendure-store'] ?? undefined) === scope.storeId,
        ),
        scrollBefore: before.scrollTop,
        scrollAfter: end.scrollTop,
        focusBefore: before.focus,
        focusAfter: end.focus,
    };
}

/** Filter and sort the products, open a row of page two, go back, and open it again. */
export async function productJourney(
    browser: Browser,
    data: NavigationData,
    scope: NavigationScope,
    delayMs: number,
) {
    const product = data.products[PRODUCT_INDEX];
    const pageTwo = data.products.slice(PRODUCTS_PER_PAGE).map(p => p.id);
    // By slug, because the update times of the fixtures are equal to the second
    const bySlugDescending = [...data.products]
        .reverse()
        .slice(0, PRODUCTS_PER_PAGE)
        .map(p => p.id);
    const list = (rows: string[]): Expected => ({
        path: '/products',
        rows: [rows],
        control: rowLink(rows[0]),
    });
    const filters = JSON.stringify([{ id: 'name', value: { contains: data.prefix } }]);

    const journey = await Journey.open(browser, scope, {
        delayMs,
        step: 'Open list (document)',
        url: `/products?perPage=${PRODUCTS_PER_PAGE}&sort=-slug&filters=${encodeURIComponent(filters)}`,
        expected: list(bySlugDescending),
    });
    const run = async () => {
        const { page } = journey;
        // The filter and the sort order are set by hand, and not measured
        await page.getByTestId('dt-add-filter-trigger').click();
        await page.getByRole('menuitem', { name: 'Status' }).click();
        await page
            .getByRole('dialog', { name: 'Filter by Status' })
            .getByRole('button', { name: 'Apply filter' })
            .click();
        await expect(page).toHaveURL(/enabled/);
        await journey.quiet();
        await page
            .locator(`${TABLE} thead th`)
            .filter({ hasText: 'Name' })
            .getByRole('button')
            .first()
            .click();
        await expect(page).toHaveURL(/sort=name/);
        await expect(page.locator(`${TABLE} [data-slot="data-table-row-link"]`).first()).toHaveText(
            data.products[0].name,
        );
        await journey.quiet();

        await journey.measure('Page two (first)', 'click', list(pageTwo), () =>
            page
                .locator(`${TABLE} [data-slot="table-pagination"]`)
                .getByRole('button', { name: 'Go to next page' })
                .click(),
        );
        const link = page.locator(rowLink(product.id));
        const detail: Expected = {
            path: `/products/${product.id}`,
            record: product.name,
            control: 'main input:not(:disabled)',
        };
        const open = async (step: string) => {
            const before = await journey.reach(link);
            await journey.measure(step, 'click', detail, () => link.click());
            return before;
        };
        const before = await open('Product detail (first)');
        const back = await journey.back('Back to page two (return)', list(pageTwo));
        await open('Product detail (return)');
        const sameRows = (x: PageState, y: PageState) => JSON.stringify(x.rows) === JSON.stringify(y.rows);
        return { steps: journey.steps, restored: restored(before, back, scope, sameRows) };
    };
    return withCleanUp(run, () => journey.close());
}

/** What the page showed after a move that the server refused. */
export interface RejectedMove {
    toasts: string[];
    orderRestored: boolean;
    focusAfter: string;
    serverUnchanged: boolean;
    retryMatchesServer: boolean;
}

export interface TreeCounts {
    /** Rows of parent A before and after the move, without the "Load more" row. */
    loadedBefore: number;
    loadedAfter: number;
    /** The "Load more" rows of A and B after the move. */
    loadMoreAfter: string[];
    serverA: number;
    serverB: number;
    /** The server has the expected children in the expected order. */
    matchesServer: boolean;
    /** Below each parent, the page shows the first page of the server's children and "Load more". */
    rowsMatchServer: boolean;
}

/** The text of the "Load more" row of a parent that shows its first `loaded` children. */
export function loadMoreLabel(childCount: number, loaded = CHILD_PAGE_SIZE): string {
    const remaining = childCount - loaded;
    return `Load ${Math.min(remaining, CHILD_PAGE_SIZE)} more (${remaining} remaining)`;
}

/** Expand both parents, load a second page, move a child, come back to the tree, and refuse a move. */
export async function collectionJourney(
    browser: Browser,
    data: NavigationData,
    scope: NavigationScope,
    delayMs: number,
) {
    const { parentA, parentB } = data;
    const a = parentA.children.map(c => c.id);
    const b = parentB.children.map(c => c.id);
    const moved = parentA.children[CHILD_COUNT - 1];
    // The rows of the fixture and the "Load more" rows. Other specs can add root Collections meanwhile.
    const own = new Set([parentA.id, parentB.id, ...a, ...b]);
    const ownRows = (state: PageState) => state.rows.filter(id => own.has(id) || id.startsWith('('));
    const sameRows = (x: PageState, y: PageState) =>
        JSON.stringify(ownRows(x)) === JSON.stringify(ownRows(y));
    const label = (item: Named) => (scope.language === 'de' ? `${item.name} DE` : item.name);
    const branch = (parent: Named, children: string[], loaded = CHILD_PAGE_SIZE) => [
        parent.id,
        ...children.slice(0, loaded),
        ...(children.length > loaded ? [`(${loadMoreLabel(children.length, loaded)})`] : []),
    ];
    const tree = (rows: string[][], id: string, toast?: string): Expected => ({
        path: '/collections',
        rows,
        control: rowLink(id),
        toast,
    });

    const journey = await Journey.open(browser, scope, {
        delayMs,
        step: 'Open tree (document)',
        url: '/collections?perPage=100',
        expected: tree([[parentA.id], [parentB.id]], parentA.id),
    });
    const run = async () => {
        const { page } = journey;
        const row = (id: string) =>
            page.locator(`${TABLE} tbody > tr`).filter({ has: page.locator(rowLink(id)) });
        const toggle = (id: string) => row(id).getByRole('button', { name: /^(Expand|Collapse)$/ });
        const tidy = async () => {
            // Every step starts without the toasts of the step before it, which cover rows
            await page.mouse.move(0, 0);
            await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15_000 });
        };
        /** Picks up a row with the keyboard, moves it one row down, and measures from the drop. */
        const moveDown = async (step: string, item: Named, overId: string, expected: Expected) => {
            const handle = page.getByRole('button', { name: `Reorder ${label(item)}`, exact: true });
            const over = (id: string) =>
                page.getByText(`Draggable item ${item.id} was moved over droppable area ${id}.`);
            await handle.focus();
            await page.keyboard.press('Space');
            await expect(over(item.id)).toBeAttached();
            // dnd-kit listens for the arrow keys a moment after the pick-up, so a key at once is lost
            await expect(async () => {
                if (!(await over(overId).count())) await page.keyboard.press('ArrowDown');
                await expect(over(overId)).toBeAttached({ timeout: 500 });
            }).toPass({ timeout: 10_000 });
            return journey.measure(step, 'space', expected, () => page.keyboard.press('Space'));
        };

        await journey
            .measure('Expand A (first)', 'click', tree([branch(parentA, a)], a[0]), () =>
                toggle(parentA.id).click(),
            )
            .catch(error => {
                throw new Error(
                    `${(error as Error).message}\nDoes the tree still load ${CHILD_PAGE_SIZE} children at a time? See CHILDREN_PAGE_SIZE in collections.tsx.`,
                );
            });
        await journey.measure('Expand B (first)', 'click', tree([branch(parentB, b)], b[0]), () =>
            toggle(parentB.id).click(),
        );
        await journey.measure('Load more of A', 'click', tree([[parentA.id, ...a]], moved.id), () =>
            page
                .getByRole('button', { name: loadMoreLabel(CHILD_COUNT) })
                .first()
                .click(),
        );
        await toggle(parentA.id).click();
        await expect(page.locator(rowLink(a[0]))).toHaveCount(0);
        await journey.quiet();
        await journey.measure('Expand A (return)', 'click', tree([[parentA.id, ...a]], a[0]), () =>
            toggle(parentA.id).click(),
        );

        const newA = a.slice(0, -1);
        const newB = [moved.id, ...b];
        // The loaded children stay, and the moved one joins those of parent B
        const loadedB = CHILD_PAGE_SIZE + 1;
        const afterMove = [branch(parentA, newA, newA.length), branch(parentB, newB, loadedB)];
        const move = await moveDown(
            'Move child from A to B',
            moved,
            parentB.id,
            tree(afterMove, moved.id, 'Collection moved to new parent'),
        );
        const serverA = await data.childIds(parentA.id);
        const serverB = await data.childIds(parentB.id);
        const shown = move.record.end.rows;
        const rowsMatch = (parent: Named, children: string[], loaded: number) => {
            const expected = branch(parent, children, loaded);
            const first = shown.indexOf(parent.id);
            return JSON.stringify(shown.slice(first, first + expected.length)) === JSON.stringify(expected);
        };
        const counts: TreeCounts = {
            loadedBefore: a.filter(id => move.before.rows.includes(id)).length,
            loadedAfter: newA.filter(id => shown.includes(id)).length,
            loadMoreAfter: shown.filter(id => id.startsWith('(')),
            serverA: serverA.length,
            serverB: serverB.length,
            matchesServer:
                JSON.stringify(serverA) === JSON.stringify(newA) &&
                JSON.stringify(serverB) === JSON.stringify(newB),
            rowsMatchServer: rowsMatch(parentA, serverA, newA.length) && rowsMatch(parentB, serverB, loadedB),
        };
        await tidy();

        const link = page.locator(rowLink(moved.id));
        const before = await journey.reach(link);
        await journey.measure(
            'Collection detail (first)',
            'click',
            {
                path: `/collections/${moved.id}`,
                record: label(moved),
                control: 'main input:not(:disabled)',
            },
            () => link.click(),
        );
        const back = await journey.back('Reopen tree with Back (return)', tree(afterMove, moved.id));

        await page.evaluate(() => window.__navigation!.rejectNext('MoveCollection'));
        const rejected = await moveDown(
            'Rejected move',
            moved,
            b[0],
            tree(afterMove, moved.id, 'Failed to update collection position'),
        );
        const toasts = await page.locator('[data-sonner-toast]').allInnerTexts();
        const serverUnchanged = JSON.stringify(await data.childIds(parentB.id)) === JSON.stringify(newB);
        await tidy();
        const retriedB = [b[0], moved.id, ...b.slice(1)];
        const retry = await moveDown(
            'Retry of the move',
            moved,
            b[0],
            tree([branch(parentB, retriedB, loadedB)], moved.id, 'Collection position updated'),
        );
        const rejectedMove: RejectedMove = {
            toasts: toasts.map(t => t.trim().replace(/\s+/g, ' ')),
            orderRestored: sameRows(rejected.record.end, rejected.before),
            focusAfter: rejected.record.end.focus,
            serverUnchanged,
            retryMatchesServer:
                JSON.stringify((await data.childIds(parentB.id)).slice(0, CHILD_PAGE_SIZE)) ===
                JSON.stringify(
                    retry.record.end.rows
                        .slice(retry.record.end.rows.indexOf(parentB.id) + 1)
                        .slice(0, CHILD_PAGE_SIZE),
                ),
        };
        return {
            steps: journey.steps,
            restored: restored(before, back, scope, sameRows),
            counts,
            rejectedMove,
        };
    };
    return withCleanUp(run, () => attemptAll([() => journey.close(), () => data.restoreTree()]));
}

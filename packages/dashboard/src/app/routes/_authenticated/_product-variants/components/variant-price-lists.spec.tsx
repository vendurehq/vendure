import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/dom';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    useVariantPriceEditor,
    type VariantPriceEditor,
} from '../../../../common/prices/use-variant-price-editor.js';
import {
    loadVariantPrices,
    useVariantPricesSettled,
    type VariantPriceList,
} from '../../../../common/prices/use-variant-price-lists.js';
import { MAX_QUANTITY } from '../../../../common/prices/variant-prices.js';
import { savePriceListEntryChangesDocument } from '../../_price-lists/price-lists.graphql.js';
import { updateProductVariantDocument } from '../product-variants.graphql.js';

import { useVariantPriceGroups } from './use-variant-price-groups.js';
import { VariantPriceLists } from './variant-price-lists.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Override {
    fieldName: string;
    field: { value: unknown; onChange: (value: number | null) => void };
}

const { query, mutate, error, role, overrides } = vi.hoisted(() => ({
    query: vi.fn(),
    mutate: vi.fn(),
    error: vi.fn(),
    overrides: [] as Override[],
    role: {
        global: true,
        globalProducts: false,
        required: false,
        update: true,
        storeId: 'eu',
        customFields: false,
        productOnly: false,
        market: undefined as Record<string, unknown> | undefined,
        prices: undefined as Array<{ currencyCode: string }> | undefined,
    },
}));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query, mutate }, WITHOUT_SCOPE_HEADERS: { global: '1' } }));
vi.mock('sonner', () => ({ toast: { error } }));
vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: () => ({ user: { id: 'editor' } }) }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: { kind: 'STORE', storeId: role.storeId },
        store: { id: role.storeId },
        market: role.market,
        isGlobal: false,
        isLoading: false,
        stores: { items: [{ id: 'eu', code: 'Europe' }] },
        sellers: { items: [] },
    }),
}));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        permissionsLoaded: true,
        hasPermissions: (names: string[]) =>
            role.productOnly
                ? names.some(name => ['ReadProduct', 'UpdateProduct'].includes(name))
                : role.update || names.some(name => name.startsWith('Read')),
        hasGlobalPermissions: (names: string[]) =>
            role.global || (role.globalProducts && names.includes('UpdateProduct')),
    }),
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { displayLanguage: 'en', contentLanguage: 'en' } }),
}));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({
    useServerConfig: () => ({
        moneyStrategyPrecision: 2,
        entityCustomFields: role.customFields
            ? [
                  {
                      entityName: 'PriceListEntry',
                      customFields: [
                          { name: 'note', type: 'string', nullable: !role.required },
                          { name: 'terms', type: 'string', nullable: true },
                          { name: 'audit', type: 'string', readonly: true, nullable: true },
                      ],
                  },
              ]
            : [],
    }),
}));
vi.mock('@/vdb/components/shared/custom-fields-form.js', async () => {
    const { useFormContext } = await import('react-hook-form');
    return {
        CustomFieldsForm: ({ formPathPrefix, disabled }: { formPathPrefix: string; disabled: boolean }) => (
            <input
                aria-label="Note"
                disabled={disabled}
                {...useFormContext().register(formPathPrefix + '.customFields.note')}
            />
        ),
    };
});
vi.mock('@/vdb/hooks/use-page.js', () => ({ usePage: () => ({ pageId: 'product-variant-detail' }) }));
vi.mock('@/vdb/framework/layout-engine/layout-extensions.js', () => ({ getDashboardPageBlocks: () => [] }));
vi.mock('@/vdb/framework/form-engine/overridden-form-component.js', () => ({
    OverriddenFormComponent: (props: Override & { children: ReactNode }) => {
        overrides.push(props);
        return props.children;
    },
}));
vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal<typeof import('@tanstack/react-router')>()),
    Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const product = { kind: 'GLOBAL', storeId: null, sellerId: null } as const;
const base: VariantPriceList = {
    createdAt: '',
    updatedAt: '',
    id: 'base',
    name: 'Regular',
    code: 'base-eur',
    currencyCode: 'EUR',
    owner: { kind: 'STORE', storeId: 'eu', sellerId: null },
    marketIds: [],
    pricesIncludeTax: true,
    targets: [{ type: 'public', targetId: null }],
    priority: 0,
    enabled: true,
    isBase: true,
    validFrom: null,
    validUntil: null,
    percentageAdjustment: null,
};
const shared = { ...base, id: 'shared', name: 'Default', code: 'default-eur', owner: product, isBase: false };
const local = { ...base, id: 'at', name: 'Austria', code: 'austria', marketIds: ['at'], isBase: false };
const markets = [
    { id: 'de', code: 'DE', currencyCode: 'EUR', pricesIncludeTax: false },
    { id: 'at', code: 'AT', currencyCode: 'EUR', pricesIncludeTax: true },
];
/** A second Store of the shop, without the variant. */
const nordics = {
    status: 'NOT_LISTED',
    sellerListings: [],
    store: { id: 'no', code: 'Nordics', markets: { totalItems: 1, items: [] as typeof markets } },
};
const taxRates = {
    totalItems: 1,
    items: [
        {
            id: 'de-standard',
            value: 19,
            enabled: true,
            customerGroup: null,
            zone: { id: 'de-zone' },
            category: { id: 'standard' },
        },
    ],
};
const READ_AT = '2026-12-01T10:00:00.000Z';
function entry(priceList: VariantPriceList, price: number, minQuantity = 1) {
    return {
        id: priceList.id + '-' + minQuantity,
        updatedAt: READ_AT,
        priceList,
        price,
        type: 'FIXED_PRICE',
        minQuantity,
        percentage: null,
        customFields: { note: 'retained' },
    };
}

/** What a stored fixed price expects to find unchanged when it is saved. */
function read(id: string, price: number) {
    return { exists: true, id, updatedAt: READ_AT, type: 'FIXED_PRICE', price };
}

function saved(...entries: Array<{ id: string; price?: number; percentage?: number }>) {
    return {
        savePriceListEntryChanges: {
            saved: true,
            entries: entries.map(({ id, price, percentage }) => ({
                id,
                updatedAt: '2026-12-02T10:00:00.000Z',
                type: price == null ? 'PERCENTAGE_DISCOUNT' : 'FIXED_PRICE',
                price: price ?? null,
                percentage: percentage ?? null,
            })),
            failures: [],
        },
    };
}

function rejected(
    ...failures: Array<{ kind: 'UPSERT' | 'REMOVAL'; index: number; message: string; code?: string }>
) {
    return {
        savePriceListEntryChanges: {
            saved: false,
            entries: [],
            failures: failures.map(failure => ({ code: 'ENTRY_CHANGED', ...failure })),
        },
    };
}

describe('variant price editor', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;
    let editor: VariantPriceEditor;
    let otherStores: Array<typeof nordics>;
    let isSmallShop: boolean;
    let settled: boolean;

    beforeEach(() => {
        vi.resetAllMocks();
        otherStores = [];
        Object.assign(role, {
            global: true,
            globalProducts: false,
            required: false,
            update: true,
            storeId: 'eu',
            customFields: false,
            productOnly: false,
            market: undefined,
            prices: undefined,
        });
        overrides.length = 0;
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        client = new QueryClient({
            defaultOptions: {
                queries: { retry: false, staleTime: Infinity, placeholderData: keepPreviousData },
            },
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        vi.unstubAllGlobals();
        client.clear();
        container.remove();
    });

    function Editor() {
        editor = useVariantPriceEditor('variant', product, {
            prices: role.prices,
            taxCategoryId: 'standard',
        });
        ({ isSmallShop, settled } = useVariantPriceGroups(editor));
        return <VariantPriceLists editor={editor} taxCategory="Tax category" />;
    }

    function seed(
        entries: ReturnType<typeof entry>[],
        lists = [base],
        reach = markets,
        marketCount = reach.length,
    ) {
        const stores = {
            totalItems: 1 + otherStores.length,
            items: [
                {
                    status: 'LISTED',
                    sellerListings: [],
                    store: { id: 'eu', code: 'Europe', markets: { totalItems: marketCount, items: reach } },
                },
                ...otherStores,
            ],
        };
        client.setQueryDefaults(['variantPriceListEntries'], { initialData: entries });
        client.setQueryDefaults(['productVariantStoreListings'], { initialData: stores });
        client.setQueryDefaults(['variantPriceOptions'], {
            initialData: { pageParams: [0], pages: [{ items: lists, totalItems: lists.length }] },
        });
        serve(entries);
    }

    /** What the server returns from now on. */
    function serve(entries: ReturnType<typeof entry>[]) {
        query.mockImplementation(async () => ({
            customerGroups: { items: [{ id: 'retailers', name: 'Retailers' }] },
            salesChannels: { items: [] },
            productVariant: { priceListEntries: { items: entries, totalItems: entries.length } },
            taxRates,
        }));
    }

    async function render(
        entries: ReturnType<typeof entry>[],
        lists = [base],
        reach = markets,
        marketCount = reach.length,
    ) {
        seed(entries, lists, reach, marketCount);
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <Editor />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
    }

    async function enter(name: RegExp, value: string) {
        await act(async () => {
            fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
        });
    }

    async function save(expected = true) {
        await act(async () => {
            expect(await editor.save(false)).toBe(expected);
        });
    }

    it('keeps Add price discoverable for one Market, distinguishes blank from zero and cancels edits', async () => {
        await render([entry(base, 10000)], [base], [markets[0]]);
        expect(screen.getByRole('button', { name: 'Add price' })).toHaveProperty('disabled', false);
        expect(screen.getAllByRole('textbox')).toHaveLength(1);
        await enter(/Price for Regular/, '');
        expect(editor.valid).toBe(false);
        await save(false);
        await enter(/Price for Regular/, '0');
        expect(editor.valid).toBe(true);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Cancel price changes' }));
        });
        expect(editor.isDirty).toBe(false);
        expect(screen.getByRole('textbox')).toHaveProperty('value', '100.00');
        expect(mutate).not.toHaveBeenCalled();
    });

    it('keeps the card of a small shop until a price for a second quantity is saved', async () => {
        await render([entry(base, 10000)], [base], [markets[0]]);
        expect(isSmallShop).toBe(true);
        await act(async () => editor.add(base, 5));
        expect(screen.getAllByRole('textbox')).toHaveLength(2);
        expect(isSmallShop).toBe(true);
        await act(async () => editor.cancel());
        expect(isSmallShop).toBe(true);
        serve([entry(base, 10000), entry(base, 9000, 5)]);
        await act(async () => {
            await client.invalidateQueries({ queryKey: ['variantPriceListEntries'] });
        });
        await waitFor(() => expect(isSmallShop).toBe(false));
    });

    it('keeps the tax category when the prices could not be loaded', async () => {
        seed([]);
        client.setQueryDefaults(['variantPriceListEntries'], {});
        query.mockRejectedValue(new Error('No connection'));
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <Editor />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
        expect(await screen.findByText('Could not load prices')).toBeTruthy();
        expect(screen.getByText('Tax category')).toBeTruthy();
        // The order of the Stores waits for the prices, but not for ever
        expect(settled).toBe(true);
    });

    it('is not settled while the prices load', async () => {
        seed([]);
        client.setQueryDefaults(['variantPriceListEntries'], {});
        let answer: (value: unknown) => void = () => undefined;
        query.mockReturnValue(new Promise(resolve => (answer = resolve)));
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <Editor />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
        expect(settled).toBe(false);
        await act(async () => {
            answer({
                productVariant: { priceListEntries: { items: [entry(base, 4900)], totalItems: 1 } },
            });
        });
        await waitFor(() => expect(settled).toBe(true));
        expect(editor.rows).toHaveLength(1);
    });

    it('keeps the single regular price compact and discloses its list and empty custom fields on demand', async () => {
        vi.stubGlobal('CSS', { escape: (value: string) => value });
        role.customFields = true;
        await render([{ ...entry(base, 4900), customFields: { note: '' } }], [base], [markets[0]]);
        const price = screen.getByRole('textbox', { name: /Price for Regular/ });
        expect(price).toHaveProperty('value', '49.00');
        expect(screen.getByText('Includes tax')).toBeTruthy();
        expect(screen.getByText('Price')).toBeTruthy();
        expect(screen.getByTestId('variant-price-list').textContent?.match(/€/g)).toHaveLength(1);
        expect(screen.queryByText('Regular')).toBeNull();
        expect(screen.queryByText(/Markets/)).toBeNull();
        expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull();
        await act(async () => {
            fireEvent.keyDown(screen.getByRole('button', { name: /More actions/ }), { key: 'ArrowDown' });
        });
        expect(await screen.findByText('Regular')).toBeTruthy();
        expect(screen.getByText('DE · Public')).toBeTruthy();
        await act(async () => {
            fireEvent.click(screen.getByText('Edit custom fields'));
        });
        expect(editor.isDirty).toBe(false);
        await enter(/Note/, 'Delivery included');
        expect(editor.isDirty).toBe(true);
        await act(async () => editor.cancel());
        expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull();
    });

    it('keeps required fields visible even with no note', async () => {
        role.customFields = role.required = true;
        await render([{ ...entry(base, 4900), customFields: { note: '' } }], [base], [markets[0]]);
        expect(screen.getByRole('textbox', { name: 'Note' })).toBeTruthy();
    });

    it('names no Store in a shop with one, and asks nothing before a price changes', async () => {
        await render([entry(shared, 4900)]);
        expect(screen.queryByText(/Europe|hared/)).toBeNull();
        expect(screen.getByText(/^DE, AT · /)).toBeTruthy();
        expect(screen.getByRole('textbox', { name: /Price for Default/ })).toBeTruthy();
    });

    it('leaves out the default price that the only Store does not use, until it does', async () => {
        vi.stubGlobal('CSS', { escape: (value: string) => value });
        await render([entry(shared, 10000), entry(base, 9000)]);
        expect(screen.queryByText('Default')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
        await act(async () => {
            fireEvent.keyDown(screen.getByRole('button', { name: /More actions for Price for Regular/ }), {
                key: 'ArrowDown',
            });
        });
        await act(async () => {
            fireEvent.click(screen.getByText('Remove price'));
        });
        expect(screen.getByText('Default')).toBeTruthy();
    });

    it('puts the default price that no Store uses behind a button with several Stores', async () => {
        otherStores = [nordics];
        await render([entry(shared, 10000), entry(base, 9000)]);
        expect(screen.getByText('Regular')).toBeTruthy();
        expect(screen.queryByText('Default')).toBeNull();
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Show all 2 price lists' }));
        });
        expect(screen.getByText('Default')).toBeTruthy();
        expect(screen.getByText('No Store uses this price')).toBeTruthy();
    });

    it('asks before a price of unknown coverage changes, and hides optional blank fields on locked prices', async () => {
        role.customFields = true;
        otherStores = [nordics];
        await render([{ ...entry(base, 4900), customFields: { note: '' } }], [base], [markets[0]], 2);
        expect(screen.getByText(/Check list settings/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Edit shared price' })).toBeTruthy();
        expect(screen.queryByRole('textbox')).toBeNull();
    });

    it('keeps single-Market tiers visible without a blank custom input for every price', async () => {
        role.customFields = true;
        const tiers = Array.from({ length: 52 }, (_, i) => ({
            ...entry(base, 4900, i + 1),
            customFields: { note: '' },
        }));
        await render(tiers, [base], [markets[0]]);
        expect(screen.getByText('Regular')).toBeTruthy();
        expect(screen.getAllByRole('textbox')).toHaveLength(52);
        const last = screen.getByRole('textbox', { name: /quantity 52/ });
        expect(screen.getByText('52+').getAttribute('for')).toBe(last.id);
        await act(async () => {
            editor.form.setError('rows.51.customFields.note', { message: 'A note is required' });
        });
        expect(screen.getByRole('textbox', { name: 'Note' })).toBeTruthy();
    });

    it('edits the global default once with a Store selected and leaves the Austrian entry intact', async () => {
        otherStores = [nordics];
        const entries = [entry(shared, 10000), entry(local, 10900)];
        await render(entries);
        const section = screen
            .getByText('Default')
            .closest<HTMLElement>('[data-testid="variant-price-list"]')!;
        // The price reaches all Markets of the Store, so it names the Store
        expect(within(section).getByText(/^Europe · /)).toBeTruthy();
        expect(within(section).queryByRole('textbox')).toBeNull();
        // The Store has no price of its own, so its list is not a row.
        expect(screen.queryByText('Regular')).toBeNull();
        await act(async () => {
            fireEvent.click(within(section).getByRole('button', { name: 'Edit shared price' }));
        });
        await waitFor(() => expect(within(section).getByRole('textbox')).toBe(document.activeElement));
        await enter(/Price for Default/, '120');
        mutate.mockImplementationOnce(async () => {
            entries[0].price = 12000;
            return saved({ id: entries[0].id, price: 12000 });
        });
        await save();
        expect(mutate).toHaveBeenCalledExactlyOnceWith(
            savePriceListEntryChangesDocument,
            {
                input: {
                    upserts: [
                        {
                            priceListId: 'shared',
                            entry: {
                                productVariantId: 'variant',
                                minQuantity: 1,
                                type: 'FIXED_PRICE',
                                price: 12000,
                            },
                            expected: read('shared-1', 10000),
                        },
                    ],
                    removals: [],
                },
            },
            { global: '1' },
        );
        expect(screen.getByRole('textbox', { name: /Price for Austria/ })).toHaveProperty('value', '109.00');
        expect(editor.isDirty).toBe(false);
    });

    it('creates a separate Store copy, leaving the global entry read-only for a Store role', async () => {
        role.global = false;
        await render([entry(shared, 10000)]);
        expect(screen.queryByRole('button', { name: 'Edit shared price' })).toBeNull();
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Set Store price' }));
        });
        const input = screen.getByRole('textbox', { name: /Price for Regular/ });
        expect(input).toHaveProperty('value', '');
        await enter(/Price for Regular/, '0');
        mutate.mockResolvedValueOnce(saved({ id: 'store-entry', price: 0 }));
        await save();
        const [, variables, headers] = mutate.mock.calls[0];
        expect(variables.input.upserts).toEqual([
            {
                priceListId: 'base',
                entry: { productVariantId: 'variant', minQuantity: 1, type: 'FIXED_PRICE', price: 0 },
                expected: { exists: false },
            },
        ]);
        expect(Object.values(headers)).toEqual(['eu']);
    });

    // All list prices of one Update go in one request, which saves all of them or none.
    it('saves the prices of several lists together, and keeps all of them as drafts when one fails', async () => {
        const entries = [entry(base, 10000), entry(local, 10900)];
        await render(entries, [base], [markets[1]]);
        await enter(/Price for Regular/, '120');
        await enter(/Price for Austria/, '110');
        mutate.mockResolvedValueOnce(rejected({ kind: 'UPSERT', index: 1, message: 'Changed since read' }));
        await save(false);
        expect(mutate).toHaveBeenCalledTimes(1);
        const [document, { input }] = mutate.mock.calls[0];
        expect(document).toBe(savePriceListEntryChangesDocument);
        expect(
            input.upserts.map(({ priceListId, entry, expected }) => [priceListId, entry.price, expected]),
        ).toEqual([
            ['base', 12000, read('base-1', 10000)],
            ['at', 11000, read('at-1', 10900)],
        ]);
        expect(screen.getByText(/Not saved. Changed since read/)).toBeTruthy();
        expect(screen.getByText(/Not saved. Another price in this save failed./)).toBeTruthy();
        expect(screen.getByRole('textbox', { name: /Price for Regular/ })).toHaveProperty('value', '120.00');
        expect(screen.getByRole('textbox', { name: /Price for Austria/ })).toHaveProperty('value', '110.00');
        expect(error).toHaveBeenCalledWith(expect.anything(), {
            description: expect.stringMatching(/Regular.*Austria/),
        });
        expect(editor.isDirty).toBe(true);
        mutate.mockResolvedValueOnce(saved({ id: 'base-1', price: 12000 }, { id: 'at-1', price: 11000 }));
        await save();
        expect(mutate).toHaveBeenCalledTimes(2);
        // The prices were read again and had not changed, so the retry expects the same entries.
        expect(
            mutate.mock.calls[1][1].input.upserts.map(({ priceListId, expected }) => [priceListId, expected]),
        ).toEqual([
            ['base', read('base-1', 10000)],
            ['at', read('at-1', 10900)],
        ]);
        expect(editor.isDirty).toBe(false);
    });

    it('saves list prices and variant-only prices in two calls, so a failed list call keeps the variant price', async () => {
        otherStores = [nordics];
        role.global = false;
        role.globalProducts = true;
        await render([entry(shared, 10000), entry(base, 9000)]);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Show all 2 price lists' }));
        });
        // Only the price that other Stores may share asks before it changes.
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Edit shared price' }));
        });
        await enter(/Price for Default/, '120');
        await enter(/Price for Regular/, '95');
        mutate.mockImplementation(async document => {
            if (document === updateProductVariantDocument) return {};
            throw new Error('Server unavailable');
        });
        await save(false);
        expect(mutate.mock.calls.map(([document]) => document)).toEqual([
            updateProductVariantDocument,
            savePriceListEntryChangesDocument,
        ]);
        expect(mutate.mock.calls[0][1].input.prices).toEqual([
            { currencyCode: 'EUR', price: 12000, delete: false, customFields: undefined },
        ]);
        expect(screen.getByText(/Not saved. Server unavailable/)).toBeTruthy();
        expect(screen.getAllByText(/Not saved/)).toHaveLength(1);
        expect(screen.getByRole('textbox', { name: /Price for Regular/ })).toHaveProperty('value', '95.00');
        expect(editor.isDirty).toBe(true);
    });

    it('does not send more list prices than one request takes', async () => {
        const tiers = Array.from({ length: 51 }, (_, index) => entry(local, 10000, index + 1));
        await render(tiers, []);
        await act(async () => {
            tiers.forEach((_, index) =>
                editor.form.setValue(`rows.${index}.value`, '90', {
                    shouldDirty: true,
                    shouldValidate: true,
                }),
            );
        });
        await save(false);
        expect(mutate).not.toHaveBeenCalled();
        expect(
            screen.getAllByText(/Not saved. Update can save at most 50 prices at once, and you changed 51\./),
        ).toHaveLength(51);
        expect(editor.isDirty).toBe(true);
    });

    it('reads the prices again after someone else changed them, and retries the drafts against them', async () => {
        await render([entry(base, 10000), entry(local, 10900)], [base], [markets[1]]);
        await enter(/Price for Regular/, '120');
        await enter(/Price for Austria/, '110');
        // Since the page read them, someone else raised the regular price and removed the Austrian one.
        const changedAt = '2026-12-01T11:00:00.000Z';
        serve([{ ...entry(base, 10500), updatedAt: changedAt }]);
        mutate.mockResolvedValueOnce(
            rejected(
                { kind: 'UPSERT', index: 0, message: 'Changed since read' },
                { kind: 'UPSERT', index: 1, message: 'Missing since read', code: 'ENTRY_MISSING' },
            ),
        );
        await save(false);
        expect(
            screen.getByText(/Not saved. Someone else set it to €105\.00 while you were editing\./),
        ).toBeTruthy();
        expect(screen.getByText(/Not saved. Someone else removed it while you were editing\./)).toBeTruthy();
        expect(screen.getByRole('textbox', { name: /Price for Regular/ })).toHaveProperty('value', '120.00');
        expect(screen.getByRole('textbox', { name: /Price for Austria/ })).toHaveProperty('value', '110.00');
        expect(editor.isDirty).toBe(true);
        mutate.mockResolvedValueOnce(saved({ id: 'base-1', price: 12000 }, { id: 'at-1', price: 11000 }));
        await save();
        expect(
            mutate.mock.calls[1][1].input.upserts.map(({ priceListId, entry, expected }) => [
                priceListId,
                entry.price,
                expected,
            ]),
        ).toEqual([
            ['base', 12000, { ...read('base-1', 10500), updatedAt: changedAt }],
            ['at', 11000, { exists: false }],
        ]);
        expect(editor.isDirty).toBe(false);
    });

    it('batches wholesale tiers by list, sending only writable custom fields changed on each tier', async () => {
        role.customFields = true;
        const wholesale = { ...local, targets: [{ type: 'customerGroup', targetId: 'retailers' }] };
        const customFields = { note: 'retained', terms: '30 days' };
        await render([{ ...entry(wholesale, 10900), customFields }], [], [markets[1]]);
        expect(screen.getByRole('textbox', { name: 'Note' })).toHaveProperty('value', 'retained');
        await enter(/Note/, 'new terms');
        await act(async () => {
            editor.form.setValue('rows.0.customFields.audit', 'cannot change', { shouldDirty: true });
        });
        await act(async () => {
            editor.add(wholesale, 10, 'PERCENTAGE_DISCOUNT');
        });
        await enter(/Percentage off.*quantity 10/, '20');
        mutate.mockResolvedValueOnce(saved({ id: 'at-1', price: 10900 }, { id: 'at-10', percentage: 20 }));
        await save();
        expect(mutate).toHaveBeenCalledTimes(1);
        const entries = mutate.mock.calls[0][1].input.upserts.map(({ entry }) => entry);
        expect(entries[0].customFields).toEqual({ note: 'new terms' });
        expect(entries[1]).toMatchObject({ minQuantity: 10, percentage: 20, type: 'PERCENTAGE_DISCOUNT' });
        expect(entries[1]).not.toHaveProperty('price');
    });

    it('keeps a failed removal explicit and does not send zero or repeat the other tiers', async () => {
        await render([entry(local, 10900), entry(local, 9000, 10)], []);
        await act(async () => {
            editor.form.setValue('rows.1.remove', true, { shouldDirty: true });
        });
        mutate.mockResolvedValueOnce(rejected({ kind: 'REMOVAL', index: 0, message: 'In use' }));
        await save(false);
        expect(mutate).toHaveBeenCalledExactlyOnceWith(
            savePriceListEntryChangesDocument,
            {
                input: {
                    upserts: [],
                    removals: [
                        {
                            priceListId: 'at',
                            productVariantId: 'variant',
                            minQuantity: 10,
                            expected: read('at-10', 9000),
                        },
                    ],
                },
            },
            { global: '1' },
        );
        expect(screen.getByText(/Not saved. In use/)).toBeTruthy();
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        });
        expect(editor.isDirty).toBe(false);
    });

    it('does not retarget a draft when a restricted administrator changes Store', async () => {
        role.global = false;
        const entries = [entry(base, 10000)];
        await render(entries, [base], [markets[0]]);
        await enter(/Price for Regular/, '120');
        role.storeId = 'other';
        await render([], []);
        expect(screen.getByText(/Return to the previous scope/)).toBeTruthy();
        expect(screen.queryByRole('textbox')).toBeNull();
        await save(false);
        expect(mutate).not.toHaveBeenCalled();
    });

    it('uses the pinned Store base mutation for a product editor without price list access', async () => {
        role.global = false;
        role.productOnly = true;
        await render([entry(base, 10000), entry(local, 10900)], [], [markets[1]]);
        expect(screen.getAllByRole('textbox')).toHaveLength(1);
        expect(screen.queryByRole('button', { name: 'Add price' })).toBeNull();
        await enter(/Price for Regular/, '120');
        mutate.mockResolvedValueOnce({ updateProductVariants: [{ id: 'variant' }] });
        await save();
        expect(mutate).toHaveBeenCalledExactlyOnceWith(
            updateProductVariantDocument,
            {
                input: { id: 'variant', prices: [{ currencyCode: 'EUR', price: 12000, delete: false }] },
            },
            expect.anything(),
        );
        expect(Object.values(mutate.mock.calls[0][2])).toEqual(['eu']);
    });

    it('retains a retired currency tier without suggesting a missing regular price for it', async () => {
        const retired = { ...base, id: 'legacy', name: 'Legacy prices', currencyCode: 'USD' as const };
        await render([entry(retired, 7500, 10)], [retired]);
        expect(screen.getByText('Legacy prices')).toBeTruthy();
        expect(screen.getByText(/No matching Markets/)).toBeTruthy();
        expect(screen.getByRole('textbox', { name: /Legacy prices.*quantity 10/ })).toHaveProperty(
            'value',
            '75.00',
        );
        expect(screen.queryByText(/No USD base price/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add USD price' })).toBeNull();
    });

    it('labels disabled lists and leaves all prices read-only without update permission', async () => {
        role.global = role.update = false;
        await render([entry({ ...local, enabled: false }, 10900)], []);
        expect(screen.getByText('Disabled')).toBeTruthy();
        expect(screen.getByText('Read only')).toBeTruthy();
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add price' })).toBeNull();
    });

    it('loads all tiers with the same headers and refuses a stalled or overlapping page', async () => {
        const items = Array.from({ length: 51 }, (_, index) => entry(base, 10000, index + 1));
        const page = (rows: typeof items) => ({
            productVariant: { priceListEntries: { items: rows, totalItems: 51 } },
        });
        query.mockResolvedValueOnce(page(items.slice(0, 50))).mockResolvedValueOnce(page(items.slice(50)));
        const headers = { store: 'eu' };
        expect(await loadVariantPrices('variant', headers)).toEqual(items);
        expect(query.mock.calls.map(([, { options }, scope]) => [options.skip, scope])).toEqual([
            [0, headers],
            [50, headers],
        ]);
        for (const invalid of [[], items.slice(0, 1)]) {
            query.mockResolvedValueOnce(page(items.slice(0, 50))).mockResolvedValueOnce(page(invalid));
            await expect(loadVariantPrices('variant', headers)).rejects.toThrow();
        }
    });

    it('draws cached prices in its first frame, with no loading state for the next frame to replace', () => {
        seed([entry(base, 10000)], [base], [markets[0]]);
        const markup = renderToStaticMarkup(
            <QueryClientProvider client={client}>
                <I18nProvider i18n={i18n}>
                    <Editor />
                </I18nProvider>
            </QueryClientProvider>,
        );
        expect(markup).toContain('data-testid="variant-price-lists"');
        expect(markup).toContain('value="100.00"');
    });

    it('settles once the entries, Markets and price lists have loaded, in any order', async () => {
        const responses: Record<string, unknown> = {
            entries: { productVariant: { priceListEntries: { items: [entry(base, 10000)], totalItems: 1 } } },
            markets: {
                productVariantStoreListings: {
                    totalItems: 1,
                    items: [
                        {
                            status: 'LISTED',
                            sellerListings: [],
                            store: {
                                id: 'eu',
                                code: 'Europe',
                                markets: { totalItems: 1, items: [markets[0]] },
                            },
                        },
                    ],
                },
            },
            lists: { priceLists: { items: [base], totalItems: 1 } },
        };
        let settled: boolean | undefined;
        function Gate() {
            settled = useVariantPricesSettled('variant');
            return null;
        }
        // The price lists are read after the entries.
        for (const order of [
            ['entries', 'markets', 'lists'],
            ['markets', 'entries', 'lists'],
            ['entries', 'lists', 'markets'],
        ]) {
            act(() => root.unmount());
            root = createRoot(container);
            client.clear();
            const pending = new Map<string, () => void>();
            query.mockImplementation(
                (_document: unknown, variables: { id?: string; options?: unknown }) =>
                    new Promise(resolve => {
                        const kind = variables.id ? (variables.options ? 'entries' : 'markets') : 'lists';
                        pending.set(kind, () => resolve(responses[kind]));
                    }),
            );
            await act(async () => {
                root.render(
                    <QueryClientProvider client={client}>
                        <Gate />
                    </QueryClientProvider>,
                );
            });
            for (const kind of order) {
                expect(settled).toBe(false);
                await waitFor(() => expect(pending.has(kind)).toBe(true));
                await act(async () => pending.get(kind)!());
            }
            await waitFor(() => expect(settled).toBe(true));
        }
    });

    it('estimates the gross price of the Store’s only Market on the edit page, from the draft', async () => {
        const inherit = { ...base, pricesIncludeTax: null };
        role.market = { ...markets[0], defaultTaxZone: { id: 'de-zone' } };
        await render([entry(inherit, 4900)], [inherit], [markets[0]]);
        // The list follows DE, which excludes tax.
        expect(screen.getByText('Excludes tax')).toBeTruthy();
        await waitFor(() => expect(screen.getByText(/including 19% tax/)).toBeTruthy());
        expect(screen.getByText(/58\.31/)).toBeTruthy();
        await enter(/Price for Regular/, '100');
        expect(screen.getByText(/119\.00/)).toBeTruthy();
        await enter(/Price for Regular/, '');
        expect(screen.queryByText(/including 19% tax/)).toBeNull();
    });

    it('does not apply the active Market’s tax rate to a price for another Market', async () => {
        role.market = { ...markets[1], defaultTaxZone: { id: 'at-zone' } };
        await render([entry({ ...base, pricesIncludeTax: null }, 4900)], [base], [markets[0]]);
        expect(screen.getByRole('textbox', { name: /Price for Regular/ })).toBeTruthy();
        expect(screen.queryByText(/Estimated|Tax estimate/)).toBeNull();
    });

    it('shows no single-Market estimate on an unlocked price that DE and AT share, and no tax basis they disagree on', async () => {
        const inherit = { ...base, pricesIncludeTax: null };
        role.market = { ...markets[0], defaultTaxZone: { id: 'de-zone' } };
        await render([entry(inherit, 4900)], [inherit]);
        expect(screen.getByText(/Uses the Market’s tax setting/)).toBeTruthy();
        expect(screen.getByRole('textbox', { name: /Price for Regular/ })).toBeTruthy();
        expect(screen.queryByText(/Estimated|Tax estimate/)).toBeNull();
    });

    it('names the inherited tax basis of a tier when its only Market is known', async () => {
        const inherit = { ...base, pricesIncludeTax: null };
        await render([entry(inherit, 4500, 5)], [inherit], [markets[0]]);
        expect(screen.getByText(/Excludes tax/)).toBeTruthy();
        expect(screen.queryByText(/Market’s tax setting/)).toBeNull();
    });

    it('offers the legacy price field to extensions only for the stored base price it maps to', async () => {
        role.global = false;
        role.prices = [{ currencyCode: 'USD' }, { currencyCode: 'EUR' }];
        await render([entry(local, 10900), entry(base, 10000), entry(base, 9000, 10)], [base], [markets[1]]);
        expect(new Set(overrides.map(({ fieldName }) => fieldName))).toEqual(new Set(['prices.1.price']));
        const latest = () => overrides.filter(({ fieldName }) => fieldName === 'prices.1.price').at(-1)!;
        expect(latest().field.value).toBe(10000);
        // An extension clears the amount: blank stays invalid, it never becomes zero.
        await act(async () => latest().field.onChange(null));
        expect(editor.valid).toBe(false);
        expect(latest().field.value).toBeUndefined();
        await act(async () => latest().field.onChange(0));
        expect(editor.valid).toBe(true);
        expect(screen.getByRole('textbox', { name: /Price for Regular.*quantity 1$/ })).toHaveProperty(
            'value',
            '0.00',
        );
    });

    it('adds a tier once per list and quantity, within the integer column, and percentages only where allowed', async () => {
        await render([entry(local, 10900)], [], [markets[1]]);
        expect(editor.canAdd(local, 1)).toBe(false);
        for (const quantity of [0, 1.5, MAX_QUANTITY + 1]) {
            expect(editor.canAdd(local, quantity)).toBe(false);
        }
        expect(editor.canAdd(local, MAX_QUANTITY)).toBe(true);
        expect(editor.canAdd(base, 5, 'PERCENTAGE_DISCOUNT')).toBe(false);
        expect(editor.canAdd(shared, 5, 'PERCENTAGE_DISCOUNT')).toBe(false);
        let added = false;
        await act(async () => {
            added = editor.add(base, 5, 'PERCENTAGE_DISCOUNT');
        });
        expect(added).toBe(false);
        await act(async () => {
            added = editor.add(local, 5, 'PERCENTAGE_DISCOUNT');
        });
        expect(added).toBe(true);
        await act(async () => {
            added = editor.add(local, 5);
        });
        expect(added).toBe(false);
        expect(editor.rows.map(({ list, minQuantity, type }) => [list.id, minQuantity, type])).toEqual([
            ['at', 1, 'FIXED_PRICE'],
            ['at', 5, 'PERCENTAGE_DISCOUNT'],
        ]);
    });

    it('removes a Store base price through the variant mutation with its stored amount', async () => {
        role.global = false;
        role.productOnly = true;
        await render([entry(base, 10000), entry(local, 10900)], [], [markets[1]]);
        await act(async () => {
            editor.form.setValue('rows.0.remove', true, { shouldDirty: true });
        });
        mutate.mockResolvedValueOnce({ updateProductVariants: [{ id: 'variant' }] });
        // The refetch after the save returns what the server now holds.
        seed([entry(local, 10900)], [], [markets[1]]);
        await save();
        expect(mutate).toHaveBeenCalledExactlyOnceWith(
            updateProductVariantDocument,
            {
                input: { id: 'variant', prices: [{ currencyCode: 'EUR', price: 10000, delete: true }] },
            },
            expect.anything(),
        );
        expect(editor.rows.map(row => row.list.id)).toEqual(['at']);
        expect(editor.isDirty).toBe(false);
    });

    // A refetch can put a new price before an editable one, as a saved Market price does. The
    // editable price then moves to the next row and must not take the new price's amount with it.
    it('keeps the amount of a price that a refetch inserts before an editable price', async () => {
        const germany = { ...local, id: 'de', name: 'Germany', code: 'germany', marketIds: ['de'] };
        await render([entry(base, 10000)], [base], [markets[0]]);
        expect(screen.getByRole('textbox', { name: /Price for Regular/ })).toBeTruthy();
        seed([entry(germany, 10900), entry(base, 10000)], [base], [markets[0]]);
        await act(async () => {
            await client.invalidateQueries({ queryKey: ['variantPriceListEntries'] });
        });
        await waitFor(() => expect(editor.rows).toHaveLength(2));
        expect(editor.rows.map(row => [row.list.id, row.value])).toEqual([
            ['de', '109.00'],
            ['base', '100.00'],
        ]);
        expect(screen.getByRole('textbox', { name: /Price for Germany/ })).toHaveProperty('value', '109.00');
        expect(screen.getByRole('textbox', { name: /Price for Regular/ })).toHaveProperty('value', '100.00');
        expect(editor.isDirty).toBe(false);
    });
});

import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/dom';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    loadVariantPrices,
    type VariantPriceList,
} from '../../_price-lists/hooks/use-variant-price-lists.js';
import {
    deletePriceListEntriesDocument,
    upsertPriceListEntriesDocument,
} from '../../_price-lists/price-lists.graphql.js';
import { updateProductVariantDocument } from '../product-variants.graphql.js';

import { useVariantPriceEditor, type VariantPriceEditor } from './use-variant-price-editor.js';
import { VariantPriceLists } from './variant-price-lists.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { query, mutate, error, role } = vi.hoisted(() => ({
    query: vi.fn(),
    mutate: vi.fn(),
    error: vi.fn(),
    role: {
        global: true,
        required: false,
        update: true,
        storeId: 'eu',
        customFields: false,
        productOnly: false,
    },
}));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query, mutate }, WITHOUT_SCOPE_HEADERS: { global: '1' } }));
vi.mock('sonner', () => ({ toast: { error } }));
vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: () => ({ user: { id: 'editor' } }) }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: { kind: 'STORE', storeId: role.storeId },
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
        hasGlobalPermissions: () => role.global,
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
    OverriddenFormComponent: ({ children }: { children: ReactNode }) => children,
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
    { id: 'de', code: 'DE', currencyCode: 'EUR' },
    { id: 'at', code: 'AT', currencyCode: 'EUR' },
];
function entry(priceList: VariantPriceList, price: number, minQuantity = 1) {
    return {
        id: priceList.id + '-' + minQuantity,
        priceList,
        price,
        type: 'FIXED_PRICE',
        minQuantity,
        percentage: null,
        customFields: { note: 'retained' },
    };
}

describe('variant price editor', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;
    let editor: VariantPriceEditor;

    beforeEach(() => {
        vi.resetAllMocks();
        Object.assign(role, {
            global: true,
            required: false,
            update: true,
            storeId: 'eu',
            customFields: false,
            productOnly: false,
        });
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
        editor = useVariantPriceEditor('variant', product);
        return <VariantPriceLists editor={editor} />;
    }

    async function render(
        entries: ReturnType<typeof entry>[],
        lists = [base],
        reach = markets,
        marketCount = reach.length,
    ) {
        const stores = {
            totalItems: 1,
            items: [
                {
                    status: 'LISTED',
                    sellerListings: [],
                    store: { id: 'eu', code: 'Europe', markets: { totalItems: marketCount, items: reach } },
                },
            ],
        };
        client.setQueryDefaults(['variantPriceListEntries'], { initialData: entries });
        client.setQueryDefaults(['variantPriceMarkets'], { initialData: stores });
        client.setQueryDefaults(['variantPriceOptions'], {
            initialData: { pageParams: [0], pages: [{ items: lists, totalItems: lists.length }] },
        });
        query.mockImplementation(async () => ({
            customerGroups: { items: [{ id: 'retailers', name: 'Retailers' }] },
            salesChannels: { items: [] },
            productVariant: { priceListEntries: { items: entries, totalItems: entries.length } },
        }));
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
        expect(screen.getByRole('button', { name: 'Add price' })).toBeTruthy();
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

    it('keeps the single regular price compact and discloses its list and empty custom fields on demand', async () => {
        vi.stubGlobal('CSS', { escape: (value: string) => value });
        role.customFields = true;
        await render([{ ...entry(base, 4900), customFields: { note: '' } }], [base], [markets[0]]);
        const price = screen.getByRole('textbox', { name: /Price for Regular/ });
        expect(price).toHaveProperty('value', '49.00');
        expect(screen.getByText('Includes tax')).toBeTruthy();
        expect(screen.getByText('Price')).toBeTruthy();
        expect(screen.getByTestId('variant-price-list').textContent?.match(/EUR/g)).toHaveLength(1);
        expect(screen.queryByText('Regular')).toBeNull();
        expect(screen.queryByText(/Markets/)).toBeNull();
        expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull();
        await act(async () => {
            fireEvent.keyDown(screen.getByRole('button', { name: /More actions/ }), { key: 'ArrowDown' });
        });
        expect(await screen.findByText('Regular')).toBeTruthy();
        expect(screen.getByText(/Europe.*DE.*Public/)).toBeTruthy();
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

    it('keeps the owner visible for partial coverage and hides optional blank fields on locked prices', async () => {
        role.customFields = true;
        await render([{ ...entry(base, 4900), customFields: { note: '' } }], [base], [markets[0]], 2);
        expect(screen.getByText(/Europe.*Public/)).toBeTruthy();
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
        expect(screen.getByText('From 52').getAttribute('for')).toBe(last.id);
        await act(async () => {
            editor.form.setError('rows.51.customFields.note', { message: 'A note is required' });
        });
        expect(screen.getByRole('textbox', { name: 'Note' })).toBeTruthy();
    });

    it('edits the global default once with a Store selected and leaves the Austrian entry intact', async () => {
        const entries = [entry(shared, 10000), entry(local, 10900)];
        await render(entries);
        const section = screen.getByText('Default').closest('section')!;
        expect(section.textContent).toContain('DE, AT');
        expect(within(section).queryByRole('textbox')).toBeNull();
        expect(screen.getByText(/Catalog inherits .* from Default/)).toBeTruthy();
        await act(async () => {
            fireEvent.click(within(section).getByRole('button', { name: 'Edit shared price' }));
        });
        await waitFor(() => expect(within(section).getByRole('textbox')).toBe(document.activeElement));
        await enter(/Price for Default/, '120');
        mutate.mockImplementationOnce(async () => {
            entries[0].price = 12000;
            return { upsertPriceListEntries: [{ id: entries[0].id }] };
        });
        await save();
        expect(mutate).toHaveBeenCalledExactlyOnceWith(
            upsertPriceListEntriesDocument,
            {
                priceListId: 'shared',
                entries: [{ productVariantId: 'variant', minQuantity: 1, type: 'FIXED_PRICE', price: 12000 }],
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
        mutate.mockResolvedValueOnce({ upsertPriceListEntries: [{ id: 'store-entry' }] });
        await save();
        const [, variables, headers] = mutate.mock.calls[0];
        expect(variables).toMatchObject({ priceListId: 'base', entries: [{ price: 0 }] });
        expect(Object.values(headers)).toEqual(['eu']);
    });

    it('retains failed drafts and retries only the unsaved list after a partial update', async () => {
        const entries = [entry(base, 10000), entry(local, 10900)];
        await render(entries, [base], [markets[1]]);
        await enter(/Price for Regular/, '120');
        await enter(/Price for Austria/, '110');
        mutate
            .mockResolvedValueOnce({ upsertPriceListEntries: [{ id: 'base-1' }] })
            .mockRejectedValueOnce(new Error('Invalid price'));
        await save(false);
        expect(screen.getByText(/Not saved. Invalid price/)).toBeTruthy();
        expect(screen.getByRole('textbox', { name: /Price for Austria/ })).toHaveProperty('value', '110');
        expect(error).toHaveBeenCalledWith(expect.anything(), {
            description: expect.stringContaining('Austria'),
        });
        mutate.mockResolvedValueOnce({ upsertPriceListEntries: [{ id: 'at-1' }] });
        await save();
        expect(mutate.mock.calls.map(([, variables]) => variables.priceListId)).toEqual(['base', 'at', 'at']);
    });

    it('batches wholesale tiers by list, sending only writable custom fields changed on each tier', async () => {
        role.customFields = true;
        const wholesale = { ...local, targets: [{ type: 'customerGroup', targetId: 'retailers' }] };
        await render([entry(wholesale, 10900)], [], [markets[1]]);
        expect(screen.getByRole('textbox', { name: 'Note' })).toHaveProperty('value', 'retained');
        await enter(/Note/, 'new terms');
        await act(async () => {
            editor.form.setValue('rows.0.customFields.audit', 'cannot change', { shouldDirty: true });
        });
        await act(async () => {
            editor.add(wholesale, 10, 'PERCENTAGE_DISCOUNT');
        });
        await enter(/Percentage off.*quantity 10/, '20');
        mutate.mockResolvedValueOnce({ upsertPriceListEntries: [{ id: 'at-1' }, { id: 'at-10' }] });
        await save();
        expect(mutate).toHaveBeenCalledTimes(1);
        const { entries } = mutate.mock.calls[0][1];
        expect(entries[0].customFields).toEqual({ note: 'new terms' });
        expect(entries[1]).toMatchObject({ minQuantity: 10, percentage: 20, type: 'PERCENTAGE_DISCOUNT' });
        expect(entries[1]).not.toHaveProperty('price');
    });

    it('keeps a failed removal explicit and does not send zero or repeat the other tiers', async () => {
        await render([entry(local, 10900), entry(local, 9000, 10)], []);
        await act(async () => {
            editor.form.setValue('rows.1.remove', true, { shouldDirty: true });
        });
        mutate.mockResolvedValueOnce({
            deletePriceListEntries: { result: 'NOT_DELETED', message: 'In use' },
        });
        await save(false);
        expect(mutate).toHaveBeenCalledExactlyOnceWith(
            deletePriceListEntriesDocument,
            {
                priceListId: 'at',
                ids: ['at-10'],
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
        expect(screen.getByText('No matching Markets')).toBeTruthy();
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
});

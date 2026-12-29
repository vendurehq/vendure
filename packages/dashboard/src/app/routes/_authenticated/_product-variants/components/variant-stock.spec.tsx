import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FormProvider, useForm } from 'react-hook-form';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VariantStock, type VariantStockProps } from './variant-stock.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { query, storeLocations } = vi.hoisted(() => ({
    query: vi.fn(),
    /** The stock locations of each Store. */
    storeLocations: {} as Record<string, string[]>,
}));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query }, WITHOUT_SCOPE_HEADERS: {} }));
vi.mock('@/vdb/hooks/use-scoped-api.js', () => ({ useScopedApi: () => ({ query }) }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => undefined }));
vi.mock('@/vdb/hooks/use-page.js', () => ({ usePage: () => ({ pageId: 'product-variant-detail' }) }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { displayLanguage: 'en', contentLanguage: 'en' } }),
}));
vi.mock('@/vdb/utils/scope.js', async importOriginal => ({
    ...(await importOriginal<typeof import('@/vdb/utils/scope.js')>()),
    getScopeHeaders: ({ storeId }: { storeId: string }) => ({ store: storeId }),
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

type Level = {
    location: string;
    stockOnHand: number;
    trackInventory?: 'INHERIT' | 'TRUE' | 'FALSE';
};

const alpha = { id: 'a', code: 'alpha', trackInventory: true, outOfStockThreshold: 0 };
const beta = { id: 'b', code: 'beta', trackInventory: true, outOfStockThreshold: -5 };

function Page({
    levels,
    ownThreshold,
    ...props
}: { levels: Level[]; ownThreshold?: number } & Pick<VariantStockProps, 'stores' | 'stockReserved'>) {
    const form = useForm({
        defaultValues: {
            trackInventory: 'INHERIT',
            useStoreOutOfStockThreshold: ownThreshold === undefined,
            outOfStockThreshold: ownThreshold ?? 0,
            stockLevels: levels.map(({ location, stockOnHand, trackInventory = 'INHERIT' }) => ({
                stockLocationId: location,
                stockOnHand,
                trackInventory,
            })),
        },
    });
    return (
        <FormProvider {...form}>
            <VariantStock
                form={form}
                savedStockLevels={levels.map(({ location, trackInventory = 'INHERIT' }) => ({
                    stockAllocated: 1,
                    trackInventory,
                    stockLocation: { id: location, name: `Location ${location}` },
                }))}
                storesLoading={false}
                isReadOnly={false}
                {...props}
            />
        </FormProvider>
    );
}

describe('VariantStock', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;

    beforeEach(() => {
        vi.resetAllMocks();
        for (const id of Object.keys(storeLocations)) {
            delete storeLocations[id];
        }
        query.mockImplementation(async (_document, _variables, headers?: { store: string }) => ({
            stockLocations: {
                items: (headers ? storeLocations[headers.store] : ['1']).map(id => ({
                    id,
                    name: `Location ${id}`,
                })),
            },
        }));
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    });

    afterEach(() => {
        act(() => root.unmount());
        client.clear();
        container.remove();
    });

    async function render({
        levels,
        stores = [alpha],
        stockReserved = 0,
        ownThreshold,
    }: Partial<Parameters<typeof Page>[0]> & { levels: Level[] }) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <Page
                            levels={levels}
                            stores={stores}
                            stockReserved={stockReserved}
                            ownThreshold={ownThreshold}
                        />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
    }

    const cells = (location: string) =>
        within(screen.getByRole('row', { name: new RegExp(`Location ${location}\\b`) }))
            .getAllByRole('cell')
            .map(cell => cell.textContent);
    const headers = () => screen.getAllByRole('columnheader').map(header => header.textContent);

    it('shows a small table for one Store and one location', async () => {
        await render({ levels: [{ location: '1', stockOnHand: 10 }] });
        expect(headers()).toEqual(['Location', 'On hand', 'Allocated', 'Saleable']);
        expect(cells('1')).toEqual(['Location 1', '', '1', '9']);
        expect(container.textContent).not.toContain('alpha');
        expect(container.textContent).not.toContain('Reserved');
        expect(query).toHaveBeenCalledOnce();
    });

    it('offers the tracking of a location when there are several, or when one has its own', async () => {
        await render({
            levels: [
                { location: '1', stockOnHand: 10 },
                { location: '2', stockOnHand: 10 },
            ],
        });
        expect(headers()).toContain('Tracking');
        await act(async () => root.render(null));
        await render({ levels: [{ location: '1', stockOnHand: 10, trackInventory: 'FALSE' }] });
        expect(headers()).toContain('Tracking');
    });

    it('names the Stores that can sell another number, and the default of each', async () => {
        Object.assign(storeLocations, { a: ['1'], b: ['1', '2'] });
        await render({
            stores: [alpha, beta],
            levels: [
                { location: '1', stockOnHand: 10 },
                { location: '2', stockOnHand: 10 },
            ],
        });
        await waitFor(() => expect(cells('1')[3]).toBe('9beta: 14'));
        // Only Beta sells from the second location.
        expect(cells('2')[3]).toBe('14');
        expect(container.textContent).toContain('Store defaults: alpha 0 · beta -5');
    });

    describe('with more Stores than it names', () => {
        /** Seven Stores, of which the first ones have the settings given. */
        const manyStores = (...settings: Array<Partial<typeof alpha>>) =>
            Array.from({ length: 7 }, (_, index) => {
                const id = `s${index}`;
                storeLocations[id] = ['1'];
                return { ...alpha, id, code: id, ...settings[index] };
            });

        it('shows the range of the numbers, and that it depends on the Store', async () => {
            const stores = manyStores({ outOfStockThreshold: -5 }, { trackInventory: false });
            await render({ stores, levels: [{ location: '1', stockOnHand: 10 }] });
            await waitFor(() => expect(cells('1')[3]).toBe('9–14depends on the Store'));
        });

        it('shows no number when no Store has one', async () => {
            const untracked = Array.from({ length: 6 }, () => ({ trackInventory: false }));
            const stores = manyStores(...untracked, { outOfStockThreshold: undefined });
            await render({ stores, levels: [{ location: '1', stockOnHand: 10 }] });
            await waitFor(() => expect(cells('1')[3]).toBe('—Unknowndepends on the Store'));
        });

        it('says that a number depends on the Store when the settings of a Store are not known', async () => {
            const stores = manyStores({ outOfStockThreshold: undefined });
            await render({ stores, levels: [{ location: '1', stockOnHand: 10 }] });
            await waitFor(() => expect(cells('1')[3]).toBe('9depends on the Store'));
        });
    });

    it('names no Store when the variant has its own threshold', async () => {
        await render({
            stores: [alpha, beta],
            ownThreshold: 2,
            levels: [{ location: '1', stockOnHand: 10 }],
        });
        expect(cells('1')[3]).toBe('7');
        // It needs no request per Store either.
        expect(query).toHaveBeenCalledOnce();
    });

    it('shows the locations without stock first when there are many', async () => {
        const levels = Array.from({ length: 9 }, (_, index) => ({
            location: String(index + 1),
            stockOnHand: index === 8 ? 0 : 10,
        }));
        await render({ levels });
        expect(screen.getAllByRole('row')).toHaveLength(1 + 6);
        expect(cells('9')[3]).toBe('-1');
        expect(screen.queryByText('Location 6')).toBeNull();

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Show all 9 locations' }));
        });
        expect(screen.getAllByRole('row')).toHaveLength(1 + 9);
    });

    it('shows the units that carts hold', async () => {
        await render({ levels: [{ location: '1', stockOnHand: 10 }], stockReserved: 3 });
        expect(container.textContent).toContain('Reserved');
    });
});

import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/dom';
import { act, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { VariantPriceEditor } from '../use-variant-price-editor.js';

import { marketPriceListInput } from './dedicated-list.js';
import { SetMarketPrice } from './set-market-price.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { query, mutate, toast, granted } = vi.hoisted(() => ({
    query: vi.fn(),
    mutate: vi.fn(),
    toast: { success: vi.fn(), error: vi.fn() },
    granted: new Set<string>(),
}));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query, mutate }, WITHOUT_SCOPE_HEADERS: { global: '1' } }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        permissionsLoaded: true,
        hasPermissions: (names: string[]) => names.some(name => granted.has(name)),
        hasGlobalPermissions: () => false,
    }),
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { displayLanguage: 'en', contentLanguage: 'en' } }),
}));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({
    useServerConfig: () => ({ moneyStrategyPrecision: 2, entityCustomFields: [] }),
}));
vi.mock('@/vdb/components/shared/customer-selector.js', () => ({ CustomerSelector: () => null }));
vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal<typeof import('@tanstack/react-router')>()),
    Link: ({ children }: { children?: ReactNode }) => <a>{children}</a>,
}));
// The Base UI dialog needs a layout engine. This one opens on the trigger and renders in place.
vi.mock('@/vdb/components/ui/dialog.js', async () => {
    const { cloneElement, createContext, useContext } = await import('react');
    const Open = createContext({ open: false, onOpenChange: (_open: boolean) => undefined as void });
    const Part = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
    return {
        Dialog: ({
            open,
            onOpenChange,
            children,
        }: {
            open: boolean;
            onOpenChange: (open: boolean) => void;
            children?: ReactNode;
        }) => <Open.Provider value={{ open, onOpenChange }}>{children}</Open.Provider>,
        DialogTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) => {
            const { onOpenChange } = useContext(Open);
            return cloneElement(render, { onClick: () => onOpenChange(true) } as object, children);
        },
        DialogContent: ({ children }: { children?: ReactNode }) =>
            useContext(Open).open ? (
                <div role="dialog" data-testid="market-price-dialog">
                    {children}
                </div>
            ) : null,
        DialogDescription: Part,
        DialogFooter: Part,
        DialogHeader: Part,
        DialogTitle: (props: ComponentProps<'h2'>) => <h2 {...props} />,
    };
});

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const target = { storeId: 's1', marketId: 'at', currencyCode: 'EUR' as const, pricesIncludeTax: true };
const country = (code: string, name: string) => ({ id: code, code, name, enabled: true });
const markets = [
    {
        id: 'at',
        code: 'at',
        isDefault: false,
        currencyCode: 'EUR',
        pricesIncludeTax: true,
        taxCountryCode: 'AT',
        countries: [country('AT', 'Austria')],
    },
    {
        id: 'de',
        code: 'de',
        isDefault: true,
        currencyCode: 'EUR',
        pricesIncludeTax: true,
        taxCountryCode: 'DE',
        countries: [country('DE', 'Germany')],
    },
    {
        id: 'dach',
        code: 'dach',
        isDefault: false,
        currencyCode: 'EUR',
        pricesIncludeTax: true,
        taxCountryCode: 'AT',
        countries: [country('DE', 'Germany'), country('AT', 'Austria')],
    },
];
const channels = [
    { id: 'web', code: 'web', isDefault: true, defaultMarket: { id: 'de' }, allowedMarkets: [] },
];

function ownList(overrides: Record<string, unknown> = {}) {
    const input = marketPriceListInput(target, 'Market price · at · EUR incl. tax');
    return {
        id: 'l1',
        createdAt: '',
        updatedAt: '',
        name: input.name,
        code: input.code,
        currencyCode: 'EUR',
        marketIds: ['at'],
        pricesIncludeTax: true,
        priority: 1,
        validFrom: null,
        validUntil: null,
        enabled: true,
        isBase: false,
        percentageAdjustment: null,
        owner: { kind: 'STORE', storeId: 's1', sellerId: null },
        targets: [{ type: 'public', targetId: null }],
        ...overrides,
    };
}

const savedEntry = {
    id: 'e1',
    updatedAt: '2026-12-01T10:00:00.000Z',
    type: 'FIXED_PRICE',
    price: 10900,
    percentage: null,
    minQuantity: 1,
};

function buyerPrice(amount: number, source: string, priceListId: string | null) {
    return {
        status: 'PRICED',
        isPurchasable: true,
        reason: null,
        source,
        priceListId,
        minQuantity: 1,
        amount,
        pricesIncludeTax: true,
        taxStatus: 'ESTIMATED',
        taxCountryCode: 'AT',
        applicableTaxRate: 20,
        estimatedPriceWithTax: amount,
    };
}

const operation = (document: { definitions: Array<{ kind: string; name?: { value: string } }> }) =>
    document.definitions.find(definition => definition.kind === 'OperationDefinition')?.name?.value;

describe('SetMarketPrice', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;
    let lists: Array<ReturnType<typeof ownList>>;
    let entries: Array<typeof savedEntry>;
    let isDirty: boolean;

    const calls = (mock: typeof query, name: string) =>
        mock.mock.calls
            .filter(([document]) => operation(document) === name)
            .map(([, variables]) => variables);
    const lastPreview = () => calls(query, 'MarketPricePreview').at(-1)?.input;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        client.setQueryDefaults(['variantPriceOptions'], {
            initialData: { pageParams: [0], pages: [{ items: [], totalItems: 0 }] },
            staleTime: Infinity,
        });
        lists = [];
        entries = [];
        isDirty = false;
        granted.clear();
        for (const name of [
            'ReadCatalog',
            'ReadPriceList',
            'UpdatePriceList',
            'CreatePriceList',
            'ReadSettings',
        ]) {
            granted.add(name);
        }
        query.mockReset();
        mutate.mockReset();
        toast.success.mockReset();
        query.mockImplementation(async (document, variables) => {
            switch (operation(document)) {
                case 'MarketPriceMarkets':
                    return { markets: { totalItems: markets.length, items: markets } };
                case 'MarketPriceChannels':
                    return { salesChannels: { totalItems: channels.length, items: channels } };
                case 'MarketPriceLists':
                    return { priceLists: { items: lists } };
                case 'MarketPriceEntry':
                    return { priceListEntries: { items: entries } };
                case 'MarketPricePreview':
                    return {
                        previewBuyerPrices: variables.input.selections.map(
                            (selection: { marketId: string; destinationCountryCode?: string }) => ({
                                marketId: selection.marketId,
                                quantity: 1,
                                currencyCode: 'EUR',
                                destinationCountryCode: selection.destinationCountryCode ?? null,
                                current: entries.length
                                    ? buyerPrice(entries[0].price, 'PRICE_LIST_ENTRY', 'l1')
                                    : buyerPrice(10000, 'PRICE_LIST_ENTRY', 'shared'),
                                proposed: variables.input.newMarketPrices
                                    ? buyerPrice(
                                          variables.input.newMarketPrices[0].price,
                                          'NEW_MARKET_PRICE',
                                          null,
                                      )
                                    : null,
                            }),
                        ),
                    };
                default:
                    throw new Error(`Unexpected query ${operation(document)}`);
            }
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });

    function editor() {
        return {
            id: 'v1',
            isDirty,
            context: {
                scope: { kind: 'STORE', storeId: 's1' },
                stores: { data: { items: [{ store: { id: 's1', code: 'eu-store' } }] } },
                entries: { data: [], isError: false },
                canReadLists: true,
                listKey: ['variantPriceOptions', 'test'],
                listHeaders: {},
            },
            access: {
                product: { kind: 'GLOBAL', storeId: null, sellerId: null },
                scope: { kind: 'STORE', storeId: 's1' },
                globalLists: false,
                updateLists: true,
            },
        } as unknown as VariantPriceEditor;
    }

    async function open(marketId = 'at') {
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <SetMarketPrice editor={editor()} />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Set Market price' }));
        });
        const select = await waitFor(() => {
            const element = screen.getByLabelText('Market') as HTMLSelectElement;
            expect(element.disabled).toBe(false);
            return element;
        });
        await act(async () => {
            fireEvent.change(select, { target: { value: marketId } });
        });
    }

    async function type(value: string) {
        const input = await waitFor(() => {
            const element = screen.getByLabelText(/^Price in/) as HTMLInputElement;
            expect(element.disabled).toBe(false);
            return element;
        });
        await act(async () => {
            fireEvent.change(input, { target: { value } });
        });
    }

    const saveButton = () => screen.getByRole('button', { name: 'Save Market price' }) as HTMLButtonElement;

    async function save() {
        await waitFor(() => expect(saveButton().disabled).toBe(false));
        await act(async () => {
            fireEvent.click(saveButton());
        });
    }

    it('saves a first price in a new public list at priority 1, and expects no entry', async () => {
        mutate.mockImplementation(async (document, variables) => {
            if (operation(document) === 'CreateMarketPriceList') {
                return { createPriceList: { ...ownList(), id: 'new' } };
            }
            return { savePriceListEntryChanges: { saved: true, entries: [], failures: [] } };
        });
        await open();
        expect(screen.getByTestId('market-price-reach').textContent).toContain('Only buyers in Austria');
        await type('109');
        await waitFor(() =>
            expect(lastPreview()?.newMarketPrices).toEqual([
                {
                    storeId: 's1',
                    marketId: 'at',
                    productVariantId: 'v1',
                    price: 10900,
                    pricesIncludeTax: true,
                },
            ]),
        );
        // Austria first, then the German Market, which keeps the shared price
        expect(lastPreview()?.selections.map((s: { marketId: string }) => s.marketId)).toEqual([
            'at',
            'de',
            'dach',
        ]);
        await save();

        await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Market price saved'));
        expect(calls(mutate, 'CreateMarketPriceList')).toEqual([
            { input: marketPriceListInput(target, 'Market price · at · EUR incl. tax') },
        ]);
        expect(calls(mutate, 'SaveMarketPrice')).toEqual([
            {
                input: {
                    upserts: [
                        {
                            priceListId: 'new',
                            entry: {
                                productVariantId: 'v1',
                                type: 'FIXED_PRICE',
                                price: 10900,
                                minQuantity: 1,
                            },
                            expected: { exists: false },
                        },
                    ],
                },
            },
        ]);
        // Only the list and its entry: never a Market, a sales channel or another list.
        expect(mutate.mock.calls.map(([document]) => operation(document))).toEqual([
            'CreateMarketPriceList',
            'SaveMarketPrice',
        ]);
    });

    it('saves on the click that also formats the amount', async () => {
        mutate.mockImplementation(async document =>
            operation(document) === 'CreateMarketPriceList'
                ? { createPriceList: { ...ownList(), id: 'new' } }
                : { savePriceListEntryChanges: { saved: true, entries: [], failures: [] } },
        );
        await open();
        await type('109');
        await waitFor(() => expect(saveButton().disabled).toBe(false));
        // A click on Save first blurs the field, which formats the amount as 109.00
        await act(async () => {
            fireEvent.focusOut(screen.getByLabelText(/^Price in/));
        });
        expect((screen.getByLabelText(/^Price in/) as HTMLInputElement).value).toBe('109.00');
        expect(saveButton().disabled).toBe(false);
        await act(async () => {
            fireEvent.click(saveButton());
        });
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Market price saved'));
    });

    it('uses the list that a concurrent first save created, and asks for a second save', async () => {
        mutate.mockImplementation(async document => {
            if (operation(document) === 'CreateMarketPriceList') {
                // The other save created the list, and then its entry
                lists = [ownList({ id: 'theirs' })];
                entries = [{ ...savedEntry, price: 10950 }];
                throw new Error('The price list code is already used by this owner');
            }
            return {
                savePriceListEntryChanges: {
                    saved: false,
                    entries: [],
                    failures: [
                        {
                            kind: 'UPSERT',
                            index: 0,
                            priceListId: 'theirs',
                            code: 'ENTRY_EXISTS',
                            message: 'exists',
                        },
                    ],
                },
            };
        });
        await open();
        await type('109');
        await save();

        await waitFor(() =>
            expect(screen.getByTestId('market-price-failure').textContent).toContain(
                'Someone else changed this Market price while you were editing',
            ),
        );
        expect(calls(mutate, 'SaveMarketPrice')[0].input.upserts[0]).toMatchObject({
            priceListId: 'theirs',
            expected: { exists: false },
        });
        expect(toast.success).not.toHaveBeenCalled();

        // The dialog reads the saved price again. The second save is based on it.
        mutate.mockResolvedValue({ savePriceListEntryChanges: { saved: true, entries: [], failures: [] } });
        await save();
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Market price saved'));
        expect(calls(mutate, 'SaveMarketPrice')[1].input.upserts[0]).toEqual({
            priceListId: 'theirs',
            entry: { productVariantId: 'v1', type: 'FIXED_PRICE', price: 10900, minQuantity: 1 },
            expected: {
                exists: true,
                id: 'e1',
                updatedAt: '2026-12-01T10:00:00.000Z',
                type: 'FIXED_PRICE',
                price: 10950,
            },
        });
        expect(calls(mutate, 'CreateMarketPriceList')).toHaveLength(1);
    });

    it('never writes into a list with its code that someone else set up', async () => {
        lists = [ownList({ priority: 5, validFrom: '2027-01-01T00:00:00.000Z' })];
        await open();
        await waitFor(() => expect(screen.getByTestId('market-price-foreign-list')).toBeTruthy());
        expect(screen.getByTestId('market-price-foreign-list').textContent).toContain('priority 5');
        expect((screen.getByLabelText(/^Price in/) as HTMLInputElement).disabled).toBe(true);
        expect(saveButton().disabled).toBe(true);
        expect(calls(query, 'MarketPriceEntry')).toEqual([]);
        await waitFor(() => expect(lastPreview()).toBeDefined());
        expect(lastPreview()).not.toHaveProperty('upserts');
        expect(lastPreview()).not.toHaveProperty('newMarketPrices');
    });

    it('tells a role that cannot create the list whom to ask, and previews only today’s price', async () => {
        granted.delete('CreatePriceList');
        await open();
        await type('109');
        await waitFor(() =>
            expect(screen.getByRole('dialog').textContent).toContain(
                'Your role cannot create price lists, and this Market has no price list of its own yet. Ask an administrator who manages prices in eu-store.',
            ),
        );
        await waitFor(() => expect(lastPreview()).toBeDefined());
        expect(lastPreview()).not.toHaveProperty('newMarketPrices');
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(saveButton().disabled).toBe(true);
    });

    it('refers a save the role may not make to the owner', async () => {
        mutate.mockRejectedValue(
            Object.assign(new Error('Forbidden'), { extensions: { code: 'FORBIDDEN' } }),
        );
        await open();
        await type('109');
        await save();
        await waitFor(() =>
            expect(screen.getByTestId('market-price-failure').textContent).toBe(
                'Your role cannot save prices for this Market. Ask an administrator who manages prices in eu-store.',
            ),
        );
    });

    it('points a Market of several countries to a separate Market', async () => {
        await open('dach');
        const alert = await waitFor(() => screen.getByTestId('market-price-shared-market'));
        expect(alert.textContent).toContain('dach sells to Germany, Austria');
        expect(alert.textContent).toContain('give that country its own Market first');
        expect(alert.textContent).toContain('Ask an administrator to set up a separate Market.');
    });

    it('shows the fallback before removing the Market price', async () => {
        lists = [ownList()];
        entries = [savedEntry];
        mutate.mockResolvedValue({ savePriceListEntryChanges: { saved: true, entries: [], failures: [] } });
        await open();
        await waitFor(() =>
            expect((screen.getByLabelText(/^Price in/) as HTMLInputElement).value).toBe('109.00'),
        );
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Remove Market price' }));
        });
        expect(screen.getByTestId('market-price-removal')).toBeTruthy();
        await waitFor(() =>
            expect(lastPreview()?.removals).toEqual([
                { priceListId: 'l1', productVariantId: 'v1', minQuantity: 1 },
            ]),
        );
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Remove Market price' }));
        });
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Market price removed'));
        expect(calls(mutate, 'SaveMarketPrice')).toEqual([
            {
                input: {
                    removals: [
                        {
                            priceListId: 'l1',
                            productVariantId: 'v1',
                            minQuantity: 1,
                            expected: {
                                exists: true,
                                id: 'e1',
                                updatedAt: '2026-12-01T10:00:00.000Z',
                                type: 'FIXED_PRICE',
                                price: 10900,
                            },
                        },
                    ],
                },
            },
        ]);
    });

    it('waits for unsaved price changes to be saved or cancelled', async () => {
        isDirty = true;
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <SetMarketPrice editor={editor()} />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
        expect((screen.getByRole('button', { name: 'Set Market price' }) as HTMLButtonElement).disabled).toBe(
            true,
        );
        expect(document.body.textContent).toContain('Save or cancel the price changes first.');
    });
});

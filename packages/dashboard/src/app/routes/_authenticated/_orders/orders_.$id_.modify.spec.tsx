import { keepPreviousData, QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { print } from 'graphql';
import { act, type ComponentType, type ReactNode, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { Route } from './orders_.$id_.modify.js';

const mocks = vi.hoisted(() => ({
    orderId: 'A',
    // The scope which the route loader gives the page, and the scope the page works in
    loaderScope: undefined as object | undefined,
    pageScope: undefined as object | undefined,
    // The page's scope, as useLocalScope gives it inside the page
    localScope: undefined as object | undefined,
    query: vi.fn(),
    // The order query of the order routes
    orderQuery: vi.fn(),
    orderTableProps: undefined as any,
    surchargeFormProps: undefined as any,
    summaryProps: undefined as any,
    previewDialogProps: undefined as any,
    // Every render of the preview dialog: whether it is open, the modification it previews and the order
    previewDialogRenders: [] as Array<{ open: boolean; modifyOrderInput: any; orderSnapshot: any }>,
    // The order of the page, by id. Without one, the page gets a new order object on each render.
    entities: {} as Record<string, object>,
    buttons: [] as any[],
    navigate: vi.fn(),
    transition: {
        transitionToPreModifyingState: vi.fn(),
        transitionToState: vi.fn(),
        selectNextState: vi.fn(),
    },
}));

vi.mock('@tanstack/react-router', async importOriginal => ({
    // The router plugin code-splits the page, so the real lazyRouteComponent loads it
    ...(await importOriginal()),
    createFileRoute: () => (options: object) => ({
        options,
        useParams: () => ({ id: mocks.orderId }),
        useLoaderData: () => ({ scope: mocks.loaderScope }),
    }),
    Link: () => null,
    useNavigate: () => mocks.navigate,
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: mocks.query } }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => mocks.localScope }));
vi.mock('@/vdb/components/shared/local-scope-provider.js', async importOriginal => ({
    ...(await importOriginal()),
    LocalScopeProvider: ({ scope, children }: { scope?: object; children: ReactNode }) => {
        mocks.pageScope = scope;
        return children;
    },
}));
vi.mock('@/vdb/framework/page/use-detail-page.js', () => ({
    getDetailQueryOptions: (
        _document: unknown,
        variables: { id: string },
        _options: unknown,
        scope?: { queryKey?: string },
    ) => ({
        queryKey: ['order', ...(scope?.queryKey ? [scope.queryKey] : [])],
        queryFn: () => mocks.orderQuery(variables.id),
    }),
    useDetailPage: ({ params }: { params: { id: string } }) => ({
        form: {},
        submitHandler: vi.fn(),
        entity: mocks.entities[params.id] ?? {
            id: params.id,
            shippingAddress: { streetLine1: '1 Street' },
            couponCodes: [],
            lines: [],
            lineGroups: [],
            nextStates: [],
        },
    }),
}));
vi.mock('@/vdb/framework/document-introspection/add-custom-fields.js', () => ({
    addCustomFields: (document: unknown) => document,
}));
vi.mock('@/vdb/framework/layout-engine/page-layout.js', () => {
    const Slot = ({ children }: any) => children;
    return {
        Page: Slot,
        PageActionBar: Slot,
        PageBlock: Slot,
        PageLayout: Slot,
        PageTitle: () => null,
    };
});
vi.mock('@/vdb/framework/layout-engine/action-bar-item-wrapper.js', () => ({
    ActionBarItem: ({ children }: any) => children,
}));
vi.mock('@/vdb/hooks/use-custom-field-config.js', () => ({ useCustomFieldConfig: () => [] }));
vi.mock('@/vdb/components/shared/error-page.js', () => ({ ErrorPage: () => null }));
vi.mock('@/vdb/components/ui/button.js', () => ({
    Button: (props: object) => {
        mocks.buttons.push(props);
        return null;
    },
}));
vi.mock('@/vdb/components/ui/state-views.js', () => ({ EmptyState: () => null }));
vi.mock('./components/edit-order-table.js', () => ({
    EditOrderTable: (props: object) => {
        mocks.orderTableProps = props;
        return null;
    },
}));
vi.mock('./components/add-surcharge-form.js', () => ({
    AddSurchargeForm: (props: object) => {
        mocks.surchargeFormProps = props;
        return null;
    },
}));
vi.mock('./components/customer-address-selector.js', () => ({ CustomerAddressSelector: () => null }));
vi.mock('./components/order-address.js', () => ({ OrderAddress: () => null }));
vi.mock('./components/order-modification-preview-dialog.js', () => ({
    OrderModificationPreviewDialog: (props: {
        open: boolean;
        modifyOrderInput: unknown;
        orderSnapshot: unknown;
    }) => {
        mocks.previewDialogProps = props;
        mocks.previewDialogRenders.push({
            open: props.open,
            modifyOrderInput: props.modifyOrderInput,
            orderSnapshot: props.orderSnapshot,
        });
        return null;
    },
}));
vi.mock('./components/order-modification-summary.js', () => ({
    OrderModificationSummary: (props: object) => {
        mocks.summaryProps = props;
        return null;
    },
}));
vi.mock('./components/use-transition-order-to-state.js', () => ({
    ManuallySelectNextState: () => null,
    useTransitionOrderToState: () => mocks.transition,
}));
vi.mock('./utils/order-detail-loaders.js', () => ({ loadModifyingOrder: vi.fn() }));
vi.mock('./utils/order-utils.js', async importOriginal => ({
    ...(await importOriginal()),
    computePendingOrder: (order: unknown) => order,
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('ModifyOrderPage', () => {
    let root: Root;
    let queryClient: QueryClient;
    const ModifyOrderPage = (Route as unknown as { options: { component: ComponentType } }).options.component;
    /**
     * What the dialog gives the page when the server saved this modification: order A with the saved
     * modification m1, which waits for a payment unless it is settled
     */
    const savedAs = (
        input: object,
        { couponCodes = [] as string[], settled = false, order = {} as object } = {},
    ) => ({
        input,
        order: { id: 'A', couponCodes, modifications: [{ id: 'm1', isSettled: settled }], ...order },
    });

    const page = () => (
        <QueryClientProvider client={queryClient}>
            <Suspense>
                <ModifyOrderPage />
            </Suspense>
        </QueryClientProvider>
    );

    async function renderOrder(orderId: string) {
        mocks.orderId = orderId;
        await act(async () => {
            root.render(page());
        });
        await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 0));
        });
    }

    beforeEach(async () => {
        await (ModifyOrderPage as ComponentType & { preload?: () => Promise<void> }).preload?.();
        // The app-wide default from app-providers.tsx
        queryClient = new QueryClient({ defaultOptions: { queries: { placeholderData: keepPreviousData } } });
        root = createRoot(document.createElement('div'));
        mocks.buttons = [];
        mocks.previewDialogRenders = [];
        mocks.entities = {};
        mocks.loaderScope = undefined;
        mocks.pageScope = undefined;
        mocks.localScope = undefined;
        vi.clearAllMocks();
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
    });

    // OSS-2005
    it("works in the order's Store and Market, which the route loader gives", async () => {
        mocks.query.mockResolvedValue({ eligibleShippingMethodsForDraftOrder: [] });
        mocks.loaderScope = { kind: 'STORE', storeId: '2', marketCode: 'eu' };

        await renderOrder('A');

        expect(mocks.pageScope).toEqual({ kind: 'STORE', storeId: '2', marketCode: 'eu' });
    });

    // OSS-2005
    it("gives the surcharge form the order's currency", async () => {
        mocks.query.mockResolvedValue({ eligibleShippingMethodsForDraftOrder: [] });
        mocks.entities.A = {
            id: 'A',
            currencyCode: 'EUR',
            shippingAddress: { streetLine1: '1 Street' },
            couponCodes: [],
            lines: [],
            lineGroups: [],
            nextStates: [],
        };

        await renderOrder('A');

        expect(mocks.surchargeFormProps.currencyCode).toBe('EUR');
    });

    // OSS-1785
    it("does not show one order's shipping methods on the next order while they load", async () => {
        mocks.query.mockImplementation((_document, { orderId }) =>
            orderId === 'A'
                ? Promise.resolve({ eligibleShippingMethodsForDraftOrder: [{ id: 'a-method' }] })
                : new Promise(() => {}),
        );

        await renderOrder('A');
        expect(mocks.orderTableProps.eligibleShippingMethods).toEqual([{ id: 'a-method' }]);

        await renderOrder('B');
        expect(mocks.orderTableProps.eligibleShippingMethods).toEqual([]);
        expect(mocks.orderTableProps.isLoadingShippingMethods).toBe(true);
    });

    // OSS-1989
    it('gives the table the saved order of the page, to tell which totals are pending', async () => {
        mocks.query.mockResolvedValue({ eligibleShippingMethodsForDraftOrder: [] });

        await renderOrder('A');
        expect(mocks.orderTableProps.savedOrder).toMatchObject({ id: 'A' });
        expect(mocks.orderTableProps.displayTotals).toBe(false);

        await renderOrder('B');
        expect(mocks.orderTableProps.savedOrder).toMatchObject({ id: 'B' });
    });

    // OSS-1801
    it('keeps pending changes for the same order only', async () => {
        mocks.query.mockResolvedValue({ eligibleShippingMethodsForDraftOrder: [] });
        const surcharge = { description: 'Fee', price: 1200, priceIncludesTax: false };

        await renderOrder('A');
        act(() => mocks.surchargeFormProps.onAddSurcharge(surcharge));

        // A refetch of the same order
        await renderOrder('A');
        expect(mocks.summaryProps.modifyOrderInput.surcharges).toEqual([surcharge]);

        await renderOrder('B');
        expect(mocks.summaryProps.modifyOrderInput.orderId).toBe('B');
        expect(mocks.summaryProps.modifyOrderInput.surcharges).toEqual([]);
    });

    // OSS-1815
    it('opens the state dialog with the error when cancelling the modification fails', async () => {
        mocks.query.mockResolvedValue({ eligibleShippingMethodsForDraftOrder: [] });
        mocks.transition.transitionToPreModifyingState.mockResolvedValue('Failed to fetch');
        await renderOrder('A');

        const cancelButton = mocks.buttons.find(props => props.variant === 'secondary');
        await act(() => cancelButton.onClick());

        expect(mocks.transition.selectNextState).toHaveBeenCalledWith(
            expect.objectContaining({ initialError: 'Failed to fetch' }),
        );
    });

    // OSS-1815
    it('opens the state dialog with the error when submitting the modification fails', async () => {
        mocks.query.mockResolvedValue({ eligibleShippingMethodsForDraftOrder: [] });
        mocks.transition.transitionToState.mockResolvedValue('Failed to fetch');
        await renderOrder('A');

        await act(() =>
            mocks.previewDialogProps.onResolve(savedAs(mocks.previewDialogProps.modifyOrderInput)),
        );

        expect(mocks.transition.transitionToState).toHaveBeenCalledWith('ArrangingAdditionalPayment');
        expect(mocks.transition.selectNextState).toHaveBeenCalledWith(
            expect.objectContaining({ initialError: 'Failed to fetch' }),
        );
    });

    describe('preview after a refetch of the order', () => {
        /** Order A in the Modifying state, with one line and these coupon codes */
        const orderA = (shirt: number, couponCodes: string[] = [], state = 'Modifying') => ({
            id: 'A',
            state,
            shippingAddress: { streetLine1: '1 Street' },
            couponCodes,
            lines: [{ id: 'shirt', quantity: shirt, group: null }],
            lineGroups: [],
            nextStates: [],
        });
        const previewButton = () => [...mocks.buttons].reverse().find(props => 'disabled' in props);
        const adjustShirt = (quantity: number) =>
            act(() =>
                mocks.orderTableProps.onAdjustLine({ lineId: 'shirt', quantity, customFields: undefined }),
            );
        const openPreview = () => act(() => previewButton().onClick());
        /** A refetch of order A, which returns this order */
        async function refetch(order: object) {
            mocks.entities.A = order;
            await renderOrder('A');
        }

        beforeEach(() => {
            mocks.query.mockResolvedValue({ eligibleShippingMethodsForDraftOrder: [] });
        });

        // OSS-2023 — a refetch which saved the last change left the preview open with nothing to preview
        it.each([[[]], [['SAVE']]])(
            'closes the preview when the refetch saves its last change (coupon codes %j)',
            async couponCodes => {
                await refetch(orderA(1, couponCodes));
                // A saved coupon code is no change
                expect(mocks.buttons.filter(props => 'disabled' in props).every(p => p.disabled)).toBe(true);
                adjustShirt(12);
                openPreview();
                expect(mocks.previewDialogProps.open).toBe(true);
                const renders = mocks.previewDialogRenders.length;

                await refetch(orderA(12, couponCodes));

                // Closed in the render of the refetch, so it never previews an empty modification
                expect(mocks.previewDialogRenders.slice(renders).filter(r => r.open)).toEqual([]);
                expect(previewButton().disabled).toBe(true);

                // A later change does not open it again, until the preview is asked for
                adjustShirt(5);
                expect(mocks.previewDialogProps.open).toBe(false);
                openPreview();
                expect(mocks.previewDialogProps.open).toBe(true);
                expect(mocks.previewDialogProps.modifyOrderInput.adjustOrderLines).toEqual([
                    { orderLineId: 'shirt', quantity: 5, customFields: undefined },
                ]);
            },
        );

        it('keeps the preview open for a coupon code change which the refetch did not save', async () => {
            await refetch(orderA(1, ['SAVE']));
            adjustShirt(12);
            act(() => mocks.orderTableProps.onRemoveCouponCode({ couponCode: 'SAVE' }));
            openPreview();

            await refetch(orderA(12, ['SAVE']));

            expect(mocks.previewDialogProps.open).toBe(true);
            expect(mocks.previewDialogProps.modifyOrderInput).toMatchObject({
                adjustOrderLines: [],
                couponCodes: [],
            });
        });

        it.each([
            { saved: [], change: () => mocks.orderTableProps.onApplyCouponCode({ couponCode: 'NEW' }) },
            {
                saved: ['SAVE'],
                change: () => mocks.orderTableProps.onRemoveCouponCode({ couponCode: 'SAVE' }),
            },
        ])('counts a coupon code change from $saved', async ({ saved, change }) => {
            await refetch(orderA(1, saved));
            expect(previewButton().disabled).toBe(true);

            act(change);

            expect(previewButton().disabled).toBe(false);
        });

        it('takes a coupon code which the refetch saved as no change', async () => {
            await refetch(orderA(1));
            adjustShirt(12);

            await refetch(orderA(1, ['NEW']));
            expect(mocks.summaryProps.modifyOrderInput.couponCodes).toEqual(['NEW']);
            expect(previewButton().disabled).toBe(false);

            await refetch(orderA(12, ['NEW']));
            expect(previewButton().disabled).toBe(true);
        });

        // OSS-2023 — each coupon code: saved before, kept here, saved by the refetch. The refetch
        // also adds OTHER, and spells X in lower case.
        it.each([
            { before: [], change: null, refreshed: [], input: ['OTHER'], previewable: false },
            { before: [], change: null, refreshed: ['x'], input: ['x', 'OTHER'], previewable: false },
            { before: [], change: 'apply', refreshed: [], input: ['OTHER', 'X'], previewable: true },
            { before: [], change: 'apply', refreshed: ['x'], input: ['x', 'OTHER'], previewable: false },
            { before: ['X'], change: null, refreshed: [], input: ['OTHER'], previewable: false },
            { before: ['X'], change: null, refreshed: ['x'], input: ['x', 'OTHER'], previewable: false },
            { before: ['X'], change: 'remove', refreshed: [], input: ['OTHER'], previewable: false },
            { before: ['X'], change: 'remove', refreshed: ['x'], input: ['OTHER'], previewable: true },
        ])(
            'saved $before, change $change, refetch $refreshed: input $input',
            async ({ before, change, refreshed, input, previewable }) => {
                await refetch(orderA(1, before));
                if (change === 'apply') {
                    act(() => mocks.orderTableProps.onApplyCouponCode({ couponCode: 'X' }));
                } else if (change === 'remove') {
                    act(() => mocks.orderTableProps.onRemoveCouponCode({ couponCode: 'X' }));
                }

                await refetch(orderA(1, [...refreshed, 'OTHER']));

                expect(mocks.summaryProps.modifyOrderInput.couponCodes).toEqual(input);
                expect(previewButton().disabled).toBe(!previewable);
            },
        );

        it('closes the preview when the refetch saved the same coupon change, spelled differently', async () => {
            await refetch(orderA(1, ['SAVE']));
            act(() => mocks.orderTableProps.onRemoveCouponCode({ couponCode: 'SAVE' }));
            act(() => mocks.orderTableProps.onApplyCouponCode({ couponCode: 'NEW' }));
            openPreview();
            expect(mocks.previewDialogProps.open).toBe(true);

            await refetch(orderA(1, ['new']));

            expect(mocks.previewDialogProps.open).toBe(false);
            expect(previewButton().disabled).toBe(true);
            expect(mocks.summaryProps.modifyOrderInput.couponCodes).toEqual(['new']);
            // Later refetches bring back neither change
            await refetch(orderA(1, ['new']));
            await refetch(orderA(1, ['new', 'OTHER']));
            expect(mocks.summaryProps.modifyOrderInput.couponCodes).toEqual(['new', 'OTHER']);
            expect(previewButton().disabled).toBe(true);
        });

        it('keeps the preview and its modification for a refetch of the same order', async () => {
            await refetch(orderA(1));
            adjustShirt(12);
            openPreview();
            const input = mocks.previewDialogProps.modifyOrderInput;

            await refetch(orderA(1));

            expect(mocks.previewDialogProps.open).toBe(true);
            expect(mocks.previewDialogProps.modifyOrderInput).toBe(input);
        });

        it('keeps the confirmed modification while the order is refetched after it', async () => {
            await refetch(orderA(1, ['SAVE']));
            adjustShirt(12);
            openPreview();
            const input = mocks.previewDialogProps.modifyOrderInput;
            const renders = mocks.previewDialogRenders.length;
            mocks.transition.transitionToState.mockResolvedValue(undefined);
            // The order, which holds the saved modification and moved on, is refetched while the page
            // leaves for it
            mocks.navigate.mockImplementationOnce(async () => {
                mocks.entities.A = orderA(12, ['SAVE'], 'ArrangingAdditionalPayment');
                root.render(page());
            });

            await act(() => mocks.previewDialogProps.onResolve(savedAs(input, { couponCodes: ['SAVE'] })));

            const after = mocks.previewDialogRenders.slice(renders);
            expect(after.map(r => r.modifyOrderInput).every(i => i === input)).toBe(true);
            // The page leaves for the order, with the preview still open and nothing to change
            expect(mocks.navigate).toHaveBeenCalledTimes(1);
            expect(after.at(-1)?.open).toBe(true);
        });

        it('closes the spent preview when leaving for the order fails', async () => {
            await refetch(orderA(1));
            adjustShirt(12);
            openPreview();
            const input = mocks.previewDialogProps.modifyOrderInput;
            mocks.transition.transitionToState.mockResolvedValue(undefined);
            vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
            mocks.navigate.mockRejectedValueOnce(new Error('Navigation failed'));

            await act(() => mocks.previewDialogProps.onResolve(savedAs(input)));

            expect(mocks.navigate).toHaveBeenCalledTimes(1);
            expect(mocks.previewDialogProps.open).toBe(false);
            // The saved changes are not offered again
            expect(previewButton().disabled).toBe(true);
            expect(mocks.transition.selectNextState).not.toHaveBeenCalled();
        });

        // OSS-2005
        it("leaves for the order in the page's Store", async () => {
            mocks.localScope = { scope: { kind: 'STORE', storeId: '2' } };
            await refetch(orderA(1));
            adjustShirt(12);
            openPreview();
            const input = mocks.previewDialogProps.modifyOrderInput;
            mocks.transition.transitionToState.mockResolvedValue(undefined);

            await act(() => mocks.previewDialogProps.onResolve(savedAs(input)));

            expect(mocks.navigate).toHaveBeenCalledWith({
                to: '/orders/$id',
                params: { id: 'A' },
                search: { store: '2' },
            });
        });

        describe('leaving for the order through the order routes', () => {
            /**
             * The order routes with their loaders, on the modify page of order A. After the save, the
             * server returns the order from `serverOrder`. Each route load is recorded. With a Store,
             * order A is in that Store, and the page works in it.
             */
            async function orderRoutes(
                serverOrder: () => Promise<object>,
                { storeId = undefined as string | undefined } = {},
            ) {
                const { loadModifyingOrder, loadRegularOrder } = await vi.importActual<
                    typeof import('./utils/order-detail-loaders.js')
                >('./utils/order-detail-loaders.js');
                const context = {
                    queryClient,
                    auth: {
                        isAuthenticated: true,
                        scopes: { global: ['SuperAdmin'], stores: [], sellers: [] },
                    },
                };
                // Each route load, and whether it loaded the page or redirected
                const loads: string[] = [];
                const recorded =
                    (
                        path: (id: string) => string,
                        load: (ctx: typeof context, params: { id: string }) => Promise<unknown>,
                    ) =>
                    async ({ params }: { params: { id: string } }) => {
                        try {
                            const result = await load(context, params);
                            loads.push(`${path(params.id)} loaded`);
                            return result;
                        } catch (error: any) {
                            loads.push(`${path(params.id)} redirected to ${error?.options?.to ?? error}`);
                            throw error;
                        }
                    };
                const rootRoute = createRootRoute();
                const orderRoute = createRoute({
                    getParentRoute: () => rootRoute,
                    path: '/orders/$id',
                    loader: recorded(id => `/orders/${id}`, loadRegularOrder),
                });
                const modifyRoute = createRoute({
                    getParentRoute: () => rootRoute,
                    path: '/orders/$id/modify',
                    loader: recorded(id => `/orders/${id}/modify`, loadModifyingOrder),
                });
                const router = createRouter({
                    routeTree: rootRoute.addChildren([orderRoute, modifyRoute]),
                    history: createMemoryHistory({ initialEntries: ['/orders/A/modify'] }),
                });
                // The server answers the loaders' read of the order's state as it answers the page's query
                mocks.query.mockImplementation(async (document, variables) => {
                    if (print(document).includes('activeScope')) {
                        return { activeScope: { isGlobal: false, store: null, market: null, seller: null } };
                    }
                    if (print(document).includes('query GetOrderScope(')) {
                        return mocks.orderQuery(variables.id);
                    }
                    return { eligibleShippingMethodsForDraftOrder: [] };
                });
                mocks.orderQuery.mockResolvedValue({ order: { ...orderA(1), storeId } });
                await router.load();
                // The modify page observes the order, as useDetailPage does
                const observer = new QueryObserver(queryClient, {
                    queryKey: ['order', ...(storeId ? [`local-scope:STORE:${storeId}::`] : [])],
                    queryFn: () => mocks.orderQuery('A'),
                    staleTime: Infinity,
                });
                onTestFinished(observer.subscribe(() => {}));
                mocks.orderQuery.mockImplementation(serverOrder);
                mocks.navigate.mockImplementation(options => router.navigate(options));
                onTestFinished(() => {
                    mocks.navigate.mockReset();
                    mocks.orderQuery.mockReset();
                });
                return { router, loads };
            }
            /** Saves a change to the shirt, which the transition moves on */
            async function saveShirtChange() {
                await refetch(orderA(1));
                adjustShirt(12);
                openPreview();
                const input = mocks.previewDialogProps.modifyOrderInput;
                mocks.transition.transitionToState.mockResolvedValue(undefined);
                act(() => {
                    void mocks.previewDialogProps.onResolve(savedAs(input));
                });
            }

            it('loads the order page once, with the order the server returns after the save', async () => {
                const { loads } = await orderRoutes(
                    () =>
                        new Promise(resolve =>
                            setTimeout(
                                () => resolve({ order: orderA(12, [], 'ArrangingAdditionalPayment') }),
                                20,
                            ),
                        ),
                );

                await saveShirtChange();
                await act(() =>
                    vi.waitFor(() => expect(loads.length).toBeGreaterThan(1), { timeout: 3_000 }),
                );

                // The order page takes the order from the server, which is no longer being modified
                expect(loads).toEqual(['/orders/A/modify loaded', '/orders/A loaded']);
            });

            // OSS-2005
            it("loads the order page with the order the server returns after the save, in the order's Store", async () => {
                const { loads } = await orderRoutes(
                    async () => ({
                        order: { ...orderA(12, [], 'ArrangingAdditionalPayment'), storeId: '2' },
                    }),
                    { storeId: '2' },
                );

                await saveShirtChange();
                await act(() =>
                    vi.waitFor(() => expect(loads.length).toBeGreaterThan(1), { timeout: 3_000 }),
                );

                expect(loads).toEqual(['/orders/A/modify loaded', '/orders/A loaded']);
                // The page's order in the Store is the server's, not the one which was being modified
                expect(queryClient.getQueryData(['order', 'local-scope:STORE:2::'])).toEqual({
                    order: expect.objectContaining({ state: 'ArrangingAdditionalPayment' }),
                });
            });

            it('leaves for the order while the order does not load', async () => {
                await orderRoutes(() => new Promise(() => {}));

                await saveShirtChange();
                await act(async () => {});

                expect(mocks.navigate).toHaveBeenCalledWith({ to: '/orders/$id', params: { id: 'A' } });
            });
        });

        // A saved modification leaves the pending changes, also when the order cannot move on
        describe('a saved modification', () => {
            const surcharge = { description: 'Fee', sku: '', price: 1200, priceIncludesTax: false };
            const variant = {
                productVariantId: 'mug-variant',
                productVariantName: 'Mug',
                sku: 'MUG',
                productAsset: { preview: '' },
            };
            /** Order A with a shirt line, which an item can be added to */
            const orderWithShirt = () => ({
                ...orderA(1),
                lines: [{ id: 'shirt', quantity: 1, group: null, productVariant: { id: 'shirt-variant' } }],
            });
            const pending = () => mocks.summaryProps.modifyOrderInput;
            /** Adds a surcharge and an item to this order, and opens the preview of them */
            async function previewSurchargeAndItem(order: object = orderWithShirt()) {
                await refetch(order);
                act(() => mocks.surchargeFormProps.onAddSurcharge(surcharge));
                act(() => mocks.orderTableProps.onAddItem(variant));
                openPreview();
                return mocks.previewDialogProps.modifyOrderInput;
            }
            /** "Apply changes" in the dialog: from here until the result, the modification is sent */
            const confirm = () => act(() => mocks.previewDialogProps.onConfirmingChange(true));
            /** A transition which returns only when the test settles it */
            function heldTransition(transition: ReturnType<typeof vi.fn>) {
                let settle!: (error?: string) => void;
                transition.mockReturnValue(new Promise(resolve => (settle = resolve)));
                return (error?: string) => act(async () => settle(error));
            }
            /** An invalidation which returns only when the test settles it, with this order */
            function heldRefetch() {
                let settle!: () => void;
                const invalidate = vi
                    .spyOn(queryClient, 'invalidateQueries')
                    .mockImplementation(() => new Promise<void>(resolve => (settle = resolve)));
                return {
                    invalidate,
                    finish: (order: object) =>
                        act(async () => {
                            mocks.entities.A = order;
                            root.render(page());
                            settle();
                        }),
                };
            }

            it.each([
                { settled: false, transition: () => mocks.transition.transitionToState },
                { settled: true, transition: () => mocks.transition.transitionToPreModifyingState },
            ])(
                'drops the saved changes and closes the preview when the order cannot move on (settled: $settled)',
                async ({ settled, transition }) => {
                    const sent = await previewSurchargeAndItem();
                    transition().mockResolvedValue('Failed to fetch');
                    // The refetch never returns
                    const refetchOrder = heldRefetch();

                    await act(async () => {
                        void mocks.previewDialogProps.onResolve(savedAs(sent, { settled }));
                        await vi.waitFor(() => expect(refetchOrder.invalidate).toHaveBeenCalled(), {
                            timeout: 5_000,
                        });
                    });

                    // The state dialog lets the administrator move the order on
                    expect(mocks.transition.selectNextState).toHaveBeenCalledWith(
                        expect.objectContaining({ initialError: 'Failed to fetch' }),
                    );
                    expect(refetchOrder.invalidate).toHaveBeenCalledWith({ queryKey: ['order'] });
                    expect(mocks.previewDialogProps.open).toBe(false);
                    expect(pending()).toMatchObject({ surcharges: [], addItems: [] });
                    expect(mocks.summaryProps.addedVariants.size).toBe(0);
                    expect(previewButton().disabled).toBe(true);
                },
            );

            it('previews the same surcharge again as a new change', async () => {
                const sent = await previewSurchargeAndItem();
                mocks.transition.transitionToState.mockResolvedValue('Failed to fetch');
                vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
                await act(() => mocks.previewDialogProps.onResolve(savedAs(sent)));

                act(() => mocks.surchargeFormProps.onAddSurcharge({ ...surcharge }));

                expect(previewButton().disabled).toBe(false);
                openPreview();
                expect(mocks.previewDialogProps.open).toBe(true);
                expect(mocks.previewDialogProps.modifyOrderInput).toMatchObject({
                    surcharges: [surcharge],
                    addItems: [],
                });
            });

            it('keeps the saved modification in the preview while the order moves on, until the page leaves', async () => {
                const sent = await previewSurchargeAndItem();
                const settleTransition = heldTransition(mocks.transition.transitionToState);
                const renders = mocks.previewDialogRenders.length;

                act(() => {
                    void mocks.previewDialogProps.onResolve(savedAs(sent));
                });
                // The dialog keeps the preview it confirmed. The saved changes are no longer pending.
                expect(mocks.previewDialogProps.open).toBe(true);
                expect(
                    mocks.previewDialogRenders.slice(renders).every(r => r.modifyOrderInput === sent),
                ).toBe(true);
                expect(pending()).toMatchObject({ surcharges: [], addItems: [] });
                expect(previewButton().disabled).toBe(true);

                // Escape cannot close it until the order moved on
                act(() => mocks.previewDialogProps.onOpenChange(false));
                expect(mocks.previewDialogProps.open).toBe(true);
                expect(previewButton().disabled).toBe(true);

                // The order, which moved on, is refetched while the page leaves for it
                mocks.navigate.mockImplementationOnce(async () => {
                    mocks.entities.A = { ...orderWithShirt(), state: 'ArrangingAdditionalPayment' };
                    root.render(page());
                });
                await settleTransition(undefined);

                expect(mocks.navigate).toHaveBeenCalledWith({ to: '/orders/$id', params: { id: 'A' } });
                expect(
                    mocks.previewDialogRenders.slice(renders).every(r => r.modifyOrderInput === sent),
                ).toBe(true);
                // Until the page leaves, nothing can be changed and lost
                expect(mocks.previewDialogProps.open).toBe(true);
                expect(mocks.previewDialogProps.modifyOrderInput).toBe(sent);
                expect(previewButton().disabled).toBe(true);
            });

            it('keeps a change made while the failed transition and its refetch are pending', async () => {
                const sent = await previewSurchargeAndItem();
                const settleTransition = heldTransition(mocks.transition.transitionToState);
                const refetchOrder = heldRefetch();
                act(() => {
                    void mocks.previewDialogProps.onResolve(savedAs(sent));
                });

                await settleTransition('Failed to fetch');
                await vi.waitFor(() => expect(refetchOrder.invalidate).toHaveBeenCalled(), {
                    timeout: 5_000,
                });
                // The preview closed. Changes made while the refetch is pending.
                expect(mocks.previewDialogProps.open).toBe(false);
                adjustShirt(5);
                act(() => mocks.summaryProps.onNoteChange('Later'));
                await refetchOrder.finish(orderWithShirt());

                expect(pending()).toMatchObject({
                    surcharges: [],
                    addItems: [],
                    note: 'Later',
                    adjustOrderLines: [{ orderLineId: 'shirt', quantity: 5, customFields: undefined }],
                });
                expect(previewButton().disabled).toBe(false);
                openPreview();
                expect(mocks.previewDialogProps.modifyOrderInput).toBe(pending());
            });

            it('keeps the preview open from "Apply changes" until the modification is rejected', async () => {
                await refetch(orderWithShirt());
                adjustShirt(12);
                openPreview();
                confirm();

                // Escape, the backdrop and Cancel cannot close it while the modification is sent
                act(() => mocks.previewDialogProps.onOpenChange(false));
                expect(mocks.previewDialogProps.open).toBe(true);
                await act(() => mocks.previewDialogProps.onResolve());
                expect(mocks.previewDialogProps.open).toBe(true);
                expect(previewButton().disabled).toBe(true);

                // Rejected: the preview stays open, and Escape closes it
                act(() => mocks.previewDialogProps.onConfirmingChange(false));
                expect(mocks.previewDialogProps.open).toBe(true);
                expect(previewButton().disabled).toBe(false);
                act(() => mocks.previewDialogProps.onOpenChange(false));
                expect(mocks.previewDialogProps.open).toBe(false);
                expect(pending().adjustOrderLines).toEqual([
                    { orderLineId: 'shirt', quantity: 12, customFields: undefined },
                ]);
            });

            it('keeps the preview open while the modification is sent, when a refetch saved its last change', async () => {
                await refetch(orderWithShirt());
                adjustShirt(12);
                openPreview();
                confirm();
                const renders = mocks.previewDialogRenders.length;

                await refetch({
                    ...orderWithShirt(),
                    lines: [{ ...orderWithShirt().lines[0], quantity: 12 }],
                });

                expect(mocks.previewDialogRenders.slice(renders).every(r => r.open)).toBe(true);
                // Rejected, with nothing left to preview: it closes
                act(() => mocks.previewDialogProps.onConfirmingChange(false));
                expect(mocks.previewDialogProps.open).toBe(false);
                expect(previewButton().disabled).toBe(true);
            });

            // 1000 → saved 2200 → next 1700 is a refund of 500; 2200 → saved 1000 → next 1300 is 300 more
            it.each([
                {
                    before: 1000,
                    after: 2200,
                    settled: false,
                    transition: () => mocks.transition.transitionToState,
                },
                {
                    before: 2200,
                    after: 1000,
                    settled: true,
                    transition: () => mocks.transition.transitionToPreModifyingState,
                },
            ])(
                'works from the saved order ($before → $after) until the order of the page holds its modification',
                async ({ before, after, settled, transition }) => {
                    const detail = (totalWithTax: number, modifications: object[] = []) => ({
                        ...orderWithShirt(),
                        totalWithTax,
                        modifications,
                        payments: [{ id: 'p1', amount: 2200 }],
                        // A field which an extension adds to the order query
                        customFields: { extension: 'kept' },
                    });
                    const lines = [
                        ...orderWithShirt().lines,
                        { id: 'mug', quantity: 1, group: null, productVariant: { id: 'mug-variant' } },
                    ];
                    const stale = detail(before);
                    const sent = await previewSurchargeAndItem(stale);
                    expect(mocks.previewDialogProps.orderSnapshot).toBe(stale);
                    const settleTransition = heldTransition(transition());
                    const refetchOrder = heldRefetch();
                    const saved = savedAs(sent, {
                        settled,
                        order: { totalWithTax: after, lines },
                    });

                    act(() => {
                        void mocks.previewDialogProps.onResolve(saved);
                    });

                    // The preview keeps the order it priced, the page works from the saved one
                    expect(mocks.previewDialogProps.orderSnapshot).toBe(stale);
                    expect(mocks.orderTableProps.savedOrder).toMatchObject({
                        totalWithTax: after,
                        lines,
                        modifications: [{ id: 'm1', isSettled: settled }],
                        customFields: { extension: 'kept' },
                    });
                    expect(mocks.summaryProps.originalOrder).toBe(mocks.orderTableProps.savedOrder);
                    expect(pending()).toMatchObject({ surcharges: [], addItems: [] });

                    await settleTransition('Failed to fetch');
                    expect(transition()).toHaveBeenCalledTimes(1);
                    // A refetch which has not caught up with the saved modification
                    await refetchOrder.finish(detail(before));
                    expect(mocks.orderTableProps.savedOrder).toMatchObject({ totalWithTax: after, lines });
                    expect(pending()).toMatchObject({ surcharges: [], addItems: [] });

                    // The next change is priced from the saved order
                    adjustShirt(2);
                    openPreview();
                    expect(mocks.previewDialogProps.orderSnapshot).toMatchObject({
                        totalWithTax: after,
                        customFields: { extension: 'kept' },
                    });

                    // The order of the page holds the modification: the page works from it
                    const caughtUp = { ...detail(after, [{ id: 'm1', isSettled: settled }]), lines };
                    await refetch(caughtUp);
                    expect(mocks.orderTableProps.savedOrder).toBe(caughtUp);
                    expect(mocks.previewDialogProps.orderSnapshot).toBe(caughtUp);
                },
            );

            it('works from a refetch which holds the saved modification and a newer one', async () => {
                const sent = await previewSurchargeAndItem();
                confirm();
                // Another change was saved after this one, and the refetch returned before the result
                const newer = {
                    ...orderWithShirt(),
                    totalWithTax: 2500,
                    modifications: [
                        { id: 'm1', isSettled: false },
                        { id: 'm2', isSettled: false },
                    ],
                };
                await refetch(newer);
                mocks.transition.transitionToState.mockResolvedValue('Failed to fetch');
                vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);

                await act(() =>
                    mocks.previewDialogProps.onResolve(savedAs(sent, { order: { totalWithTax: 2200 } })),
                );

                expect(mocks.orderTableProps.savedOrder).toBe(newer);
                expect(pending()).toMatchObject({ surcharges: [], addItems: [] });
            });

            it('arranges the payment of an earlier modification, although this one is a refund', async () => {
                const sent = await previewSurchargeAndItem();
                mocks.transition.transitionToState.mockResolvedValue(undefined);
                mocks.transition.transitionToPreModifyingState.mockResolvedValue(undefined);
                vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
                const saved = savedAs(sent, {
                    order: {
                        modifications: [
                            { id: 'm0', isSettled: false },
                            { id: 'm1', isSettled: true },
                        ],
                    },
                });

                await act(() => mocks.previewDialogProps.onResolve(saved));

                expect(mocks.transition.transitionToState).toHaveBeenCalledWith('ArrangingAdditionalPayment');
                expect(mocks.transition.transitionToPreModifyingState).not.toHaveBeenCalled();
            });

            it('takes the saved coupon codes as no change before the refetch', async () => {
                await refetch(orderA(1, ['SAVE']));
                act(() => mocks.orderTableProps.onApplyCouponCode({ couponCode: 'NEW' }));
                openPreview();
                const sent = mocks.previewDialogProps.modifyOrderInput;
                mocks.transition.transitionToState.mockResolvedValue('Failed to fetch');
                vi.spyOn(queryClient, 'invalidateQueries').mockReturnValue(new Promise(() => {}));

                act(() => {
                    void mocks.previewDialogProps.onResolve(savedAs(sent, { couponCodes: ['SAVE', 'NEW'] }));
                });
                await act(async () => {});

                expect(pending().couponCodes).toEqual(['SAVE', 'NEW']);
                expect(previewButton().disabled).toBe(true);
            });

            it('keeps the coupon codes of a refetch while the modification was sent as a pending change', async () => {
                await refetch(orderA(1, ['SAVE']));
                act(() => mocks.orderTableProps.onApplyCouponCode({ couponCode: 'NEW' }));
                openPreview();
                const sent = mocks.previewDialogProps.modifyOrderInput;
                // Another administrator adds OTHER, and the refetch returns before the result
                await refetch(orderA(1, ['SAVE', 'OTHER']));
                expect(pending().couponCodes).toEqual(['SAVE', 'OTHER', 'NEW']);
                mocks.transition.transitionToState.mockResolvedValue('Failed to fetch');
                vi.spyOn(queryClient, 'invalidateQueries').mockReturnValue(new Promise(() => {}));

                // The server saved the codes that were sent
                act(() => {
                    void mocks.previewDialogProps.onResolve(savedAs(sent, { couponCodes: ['SAVE', 'NEW'] }));
                });
                await act(async () => {});

                // NEW is saved. OTHER, which the save removed, waits for an explicit preview.
                expect(pending().couponCodes).toEqual(['SAVE', 'NEW', 'OTHER']);
                expect(previewButton().disabled).toBe(false);
                openPreview();
                expect(mocks.previewDialogProps.modifyOrderInput.couponCodes).toEqual([
                    'SAVE',
                    'NEW',
                    'OTHER',
                ]);
            });
        });
    });
});

import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ComponentType, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Route } from './orders_.$id_.modify.js';

const mocks = vi.hoisted(() => ({
    orderId: 'A',
    query: vi.fn(),
    orderTableProps: undefined as any,
    surchargeFormProps: undefined as any,
    summaryProps: undefined as any,
    previewDialogProps: undefined as any,
    // Every render of the preview dialog: whether it is open, and the modification it previews
    previewDialogRenders: [] as Array<{ open: boolean; modifyOrderInput: any }>,
    // The order of the page, by id. Without one, the page gets a new order object on each render.
    entities: {} as Record<string, object>,
    buttons: [] as any[],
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
    }),
    Link: () => null,
    useNavigate: () => vi.fn(),
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: mocks.query } }));
vi.mock('@/vdb/framework/page/use-detail-page.js', () => ({
    getDetailQueryOptions: () => ({ queryKey: ['order'] }),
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
    OrderModificationPreviewDialog: (props: { open: boolean; modifyOrderInput: unknown }) => {
        mocks.previewDialogProps = props;
        mocks.previewDialogRenders.push({ open: props.open, modifyOrderInput: props.modifyOrderInput });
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
        vi.clearAllMocks();
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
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

        await act(() => mocks.previewDialogProps.onResolve(100));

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
            // The refetch returns the saved modification, no longer in the Modifying state
            vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(async () => {
                mocks.entities.A = orderA(12, ['SAVE'], 'ArrangingAdditionalPayment');
                root.render(page());
            });

            await act(() => mocks.previewDialogProps.onResolve(100));

            const after = mocks.previewDialogRenders.slice(renders);
            expect(after.map(r => r.modifyOrderInput).every(i => i === input)).toBe(true);
            expect(after.at(-1)?.open).toBe(false);
        });
    });
});

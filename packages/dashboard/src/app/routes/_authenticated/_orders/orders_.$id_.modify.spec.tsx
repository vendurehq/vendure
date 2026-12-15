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
    getDetailQueryOptions: vi.fn(),
    useDetailPage: ({ params }: { params: { id: string } }) => ({
        form: {},
        submitHandler: vi.fn(),
        entity: { id: params.id, shippingAddress: { streetLine1: '1 Street' }, lines: [], nextStates: [] },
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
    OrderModificationPreviewDialog: (props: object) => {
        mocks.previewDialogProps = props;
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
vi.mock('./utils/order-utils.js', () => ({ computePendingOrder: (order: unknown) => order }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('ModifyOrderPage', () => {
    let root: Root;
    let queryClient: QueryClient;
    const ModifyOrderPage = (Route as unknown as { options: { component: ComponentType } }).options.component;

    async function renderOrder(orderId: string) {
        mocks.orderId = orderId;
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <Suspense>
                        <ModifyOrderPage />
                    </Suspense>
                </QueryClientProvider>,
            );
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
});

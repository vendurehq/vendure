import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { Button } from '@/vdb/components/ui/button.js';
import { EmptyState } from '@/vdb/components/ui/state-views.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import {
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { getDetailQueryOptions, useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { type CreateAddressInput } from '@/vdb/graphql/common-operations.js';
import { useCustomFieldConfig } from '@/vdb/hooks/use-custom-field-config.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { getCustomerName } from '@/vdb/utils/customer-name.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { User } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { AddSurchargeForm } from './components/add-surcharge-form.js';
import { CustomerAddressSelector } from './components/customer-address-selector.js';
import { EditOrderTable } from './components/edit-order-table.js';
import { OrderAddress } from './components/order-address.js';
import {
    type ModifyOrderInput,
    OrderModificationPreviewDialog,
    type OrderFragment,
    type SavedModification,
} from './components/order-modification-preview-dialog.js';
import { OrderModificationSummary } from './components/order-modification-summary.js';
import {
    ManuallySelectNextState,
    useTransitionOrderToState,
} from './components/use-transition-order-to-state.js';
import { draftOrderEligibleShippingMethodsDocument, orderDetailDocument } from './orders.graphql.js';
import { loadModifyingOrder } from './utils/order-detail-loaders.js';
import { useOrderSearch, validateOrderSearch } from './utils/order-scope.js';
import { AddressFragment } from './utils/order-types.js';
import { computePendingOrder, hasUnsettledModifications } from './utils/order-utils.js';
import { useModifyOrder } from './utils/use-modify-order.js';

const pageId = 'order-modify';

export const Route = createFileRoute('/_authenticated/_orders/orders_/$id_/modify')({
    component: ModifyOrderPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'order-lines', content: 'list', rows: 4, title: true },
                { column: 'main', blockId: 'add-surcharge', rows: 1, title: true },
                { column: 'side', blockId: 'modification-summary', content: 'list', rows: 3, title: true },
                { column: 'side', blockId: 'customer', content: 'list', rows: 3, title: true },
                { column: 'side', blockId: 'addresses', content: 'list', rows: 4, title: true },
            ],
        },
    },
    validateSearch: validateOrderSearch,
    loaderDeps: ({ search }) => ({ store: search.store }),
    loader: async ({ context, params, deps }) => loadModifyingOrder(context, params, deps.store),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function ModifyOrderPage() {
    const params = Route.useParams();
    const { scope } = Route.useLoaderData();
    // The router reuses the page when only the order ID changes. The key makes the pending
    // modifications, and all other state on the page, belong to one order.
    return (
        <LocalScopeProvider scope={scope}>
            <ModifyOrder key={params.id} />
        </LocalScopeProvider>
    );
}

function ModifyOrder() {
    const scopedApi = useScopedApi();
    const orderSearch = useOrderSearch();
    const params = Route.useParams();
    const navigate = useNavigate({ from: '/orders/$id/modify' });
    const { t } = useLingui();
    const queryClient = useQueryClient();
    const {
        form,
        submitHandler,
        entity: detailEntity,
    } = useDetailPage({
        pageId,
        queryDocument: addCustomFields(orderDetailDocument, {
            includeNestedFragments: ['OrderLine', 'Fulfillment', 'OrderAddress'],
        }),
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                customFields: entity.customFields,
            };
        },
        params: { id: params.id },
        onSuccess: async () => {
            toast(t`Successfully updated order`);
            form.reset(form.getValues());
        },
        onError: err => {
            toast(t`Failed to update order`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });

    // The order a saved modification returned, while the order page cannot move the order on. The
    // page works from it until the order query holds that modification, so a refetch which has not
    // caught up neither brings back the saved changes nor prices the next ones from before them.
    const [savedOrder, setSavedOrder] = useState<SavedModification['order'] | null>(null);
    const entity = useMemo(() => withSavedOrder(detailEntity, savedOrder), [detailEntity, savedOrder]);

    const {
        data: eligibleShippingMethods,
        isLoading: isLoadingShippingMethods,
        error: shippingMethodsError,
        refetch: refetchShippingMethods,
    } = useQuery({
        queryKey: ['eligibleShippingMethods', entity?.id],
        queryFn: () =>
            scopedApi.query(draftOrderEligibleShippingMethodsDocument, { orderId: entity?.id ?? '' }),
        enabled: !!entity?.shippingAddress?.streetLine1,
        // The key carries the order id, so the app-wide keepPreviousData default would
        // show one order's shipping methods on another. An explicit undefined is needed
        // to override that default; omitting the option is not the same thing.
        placeholderData: undefined,
    });

    const { transitionToPreModifyingState, nextStateDialogProps, selectNextState, transitionToState } =
        useTransitionOrderToState(entity?.id ?? '');

    const orderLineCustomFields = useCustomFieldConfig('OrderLine');

    const {
        modifyOrderInput,
        addedVariants,
        addItem,
        adjustLine,
        removeLine,
        adjustLineGroup,
        setShippingMethod,
        applyCouponCode,
        removeCouponCode,
        updateShippingAddress: updateShippingAddressInInput,
        updateBillingAddress: updateBillingAddressInInput,
        updateShippingAddressRaw: updateShippingAddressRawInInput,
        updateBillingAddressRaw: updateBillingAddressRawInInput,
        addSurcharge,
        setNote,
        setRecalculateShipping,
        setRecalculateTax,
        discardSavedChanges,
        hasModifications,
    } = useModifyOrder(entity);

    // Tax lines already in play. Includes the surcharges added earlier in this modification
    // session, which are not yet on the order. Empty descriptions would render a blank
    // suggestion row, so they are dropped.
    const taxDescriptions = useMemo(() => {
        const byDescription = new Map<string, number>();
        const taxLines = [
            ...(entity?.taxSummary ?? []),
            ...(modifyOrderInput.surcharges ?? []).map(surcharge => ({
                description: surcharge.taxDescription,
                taxRate: surcharge.taxRate ?? 0,
            })),
        ];
        for (const { description, taxRate } of taxLines) {
            // One rate per description, first one wins. The same description at two rates is
            // two tax lines, but a suggestion has to resolve to a single rate.
            if (description && !byDescription.has(description)) {
                byDescription.set(description, taxRate);
            }
        }
        return Array.from(byDescription, ([description, taxRate]) => ({ description, taxRate }));
    }, [entity?.taxSummary, modifyOrderInput.surcharges]);

    // --- Address editing state ---
    const [editingShippingAddress, setEditingShippingAddress] = useState(false);
    const [editingBillingAddress, setEditingBillingAddress] = useState(false);

    // --- Address selection handlers ---
    function handleSelectShippingAddress(address: AddressFragment) {
        updateShippingAddressInInput(address);
        setEditingShippingAddress(false);
    }

    function handleSelectBillingAddress(address: AddressFragment) {
        updateBillingAddressInInput(address);
        setEditingBillingAddress(false);
    }

    function handleSubmitNewShippingAddress({ customFields, ...input }: CreateAddressInput) {
        // `customFields` is not part of `UpdateOrderAddressInput`, so modifyOrder rejects it
        updateShippingAddressRawInInput(input);
        setEditingShippingAddress(false);
    }

    function handleSubmitNewBillingAddress({ customFields, ...input }: CreateAddressInput) {
        updateBillingAddressRawInInput(input);
        setEditingBillingAddress(false);
    }

    const [previewOpen, setPreviewOpen] = useState(false);
    // From "Apply changes" until the result. The preview stays open, so no change is made on the page meanwhile.
    const [confirming, setConfirming] = useState(false);
    // The modification the server saved, and the order it was previewed against, while the page moves
    // the order on. Its changes have left the pending ones. The preview keeps showing it and stays
    // open, so it is neither previewed nor sent again, and no change is made on the page meanwhile.
    const [submission, setSubmission] = useState<{ input: ModifyOrderInput; order: OrderFragment } | null>(
        null,
    );
    const locked = confirming || !!submission;
    // A refetch of the order can save the last change while the preview is open. Nothing is left to
    // preview then, so it closes in the same render, before it could request an empty preview, and a
    // later change does not open it again.
    if (previewOpen && !hasModifications && !locked) {
        setPreviewOpen(false);
    }

    if (!entity) {
        return null;
    }

    const pendingOrder = computePendingOrder(
        entity,
        modifyOrderInput,
        addedVariants,
        eligibleShippingMethods?.eligibleShippingMethodsForDraftOrder,
        orderLineCustomFields.map(f => f.name),
    );

    // On successful state transition, invalidate the order detail query and navigate to the order detail page
    const onSuccess = async () => {
        const queryKey = getDetailQueryOptions(orderDetailDocument, { id: entity.id }).queryKey;
        await queryClient.invalidateQueries({ queryKey });
        await navigate({ to: `/orders/$id`, params: { id: entity?.id }, search: orderSearch });
    };

    const handleCancelModificationClick = async () => {
        const transitionError = await transitionToPreModifyingState();
        if (!transitionError) {
            onSuccess();
        } else {
            selectNextState({ onSuccess, initialError: transitionError });
        }
    };

    const handleModificationSubmit = async (saved?: SavedModification) => {
        if (!saved) {
            // the preview was cancelled, which the dialog allows only before "Apply changes"
            if (!locked) setPreviewOpen(false);
        } else {
            setSubmission({ input: saved.input, order: entity });
            setConfirming(false);
            setSavedOrder(saved.order);
            discardSavedChanges(saved.input, { couponCodes: saved.order.couponCodes });
            // A modification which still waits for its payment, this one or an earlier one which
            // could not move the order on, needs the order to arrange the payment
            const needsPayment = hasUnsettledModifications(saved.order);
            const transitionError = needsPayment
                ? await transitionToState('ArrangingAdditionalPayment')
                : await transitionToPreModifyingState();
            if (!transitionError) {
                // The order route takes the order's details from the cache when it holds them. The
                // cached order is still in Modifying, so it is dropped in each scope which holds it, and
                // the route fetches the order. Leaving waits for no refetch on this page.
                const queryKey = getDetailQueryOptions(orderDetailDocument, { id: entity.id }).queryKey;
                queryClient.removeQueries({ queryKey });
                setPreviewOpen(false);
                try {
                    await navigate({ to: `/orders/$id`, params: { id: entity?.id }, search: orderSearch });
                } catch {
                    // The page stays. The saved modification spent its preview, so the dialog closes.
                    setSubmission(null);
                }
            } else {
                // The modification stays saved although the order did not move on. Its preview closes,
                // and the changes made since stay pending.
                setPreviewOpen(false);
                setSubmission(null);
                selectNextState({ onSuccess, initialError: transitionError });
                const queryKey = getDetailQueryOptions(orderDetailDocument, { id: entity.id }).queryKey;
                await queryClient.invalidateQueries({ queryKey });
            }
        }
    };

    const shippingAddress = modifyOrderInput.updateShippingAddress ?? entity.shippingAddress;
    const billingAddress = modifyOrderInput.updateBillingAddress ?? entity.billingAddress;

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={detailEntity}>
            <PageTitle>
                <Trans>Modify order</Trans>
            </PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="cancel-modification-button">
                    <Button type="button" variant="secondary" onClick={handleCancelModificationClick}>
                        <Trans>Cancel modification</Trans>
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                <PageBlock column="main" blockId="order-lines" title={<Trans>Order lines</Trans>}>
                    <EditOrderTable
                        order={pendingOrder}
                        savedOrder={entity}
                        eligibleShippingMethods={
                            eligibleShippingMethods?.eligibleShippingMethodsForDraftOrder ?? []
                        }
                        isLoadingShippingMethods={isLoadingShippingMethods}
                        shippingMethodsError={shippingMethodsError}
                        onRetryShippingMethods={() => void refetchShippingMethods()}
                        onAddItem={addItem}
                        onAdjustLine={adjustLine}
                        onRemoveLine={removeLine}
                        onAdjustLineGroup={adjustLineGroup}
                        onSetShippingMethod={setShippingMethod}
                        onApplyCouponCode={applyCouponCode}
                        onRemoveCouponCode={removeCouponCode}
                        displayTotals={false}
                    />
                </PageBlock>

                <PageBlock column="main" blockId="add-surcharge" title={<Trans>Add surcharge</Trans>}>
                    <AddSurchargeForm
                        onAddSurcharge={addSurcharge}
                        taxDescriptions={taxDescriptions}
                        currencyCode={entity.currencyCode}
                    />
                </PageBlock>

                <PageBlock
                    column="side"
                    blockId="modification-summary"
                    title={<Trans>Summary of modifications</Trans>}
                >
                    <OrderModificationSummary
                        originalOrder={entity}
                        modifyOrderInput={modifyOrderInput}
                        addedVariants={addedVariants}
                        eligibleShippingMethods={
                            eligibleShippingMethods?.eligibleShippingMethodsForDraftOrder?.map(m => ({
                                id: m.id,
                                name: m.name,
                                options: m.options,
                            })) ?? []
                        }
                        onNoteChange={setNote}
                        onRecalculateShippingChange={setRecalculateShipping}
                        onRecalculateTaxChange={setRecalculateTax}
                    />
                    <div className="mt-4 flex justify-end">
                        <Button
                            type="button"
                            onClick={() => setPreviewOpen(true)}
                            disabled={!hasModifications || locked}
                        >
                            <Trans>Preview changes</Trans>
                        </Button>
                    </div>
                    <OrderModificationPreviewDialog
                        open={previewOpen || locked}
                        onOpenChange={open => {
                            if (open || !locked) setPreviewOpen(open);
                        }}
                        orderSnapshot={submission?.order ?? entity}
                        modifyOrderInput={submission?.input ?? modifyOrderInput}
                        onConfirmingChange={setConfirming}
                        onResolve={handleModificationSubmit}
                    />
                </PageBlock>
                <PageBlock column="side" blockId="customer" title={<Trans>Customer</Trans>}>
                    {entity.customer ? (
                        <Button
                            variant="outline"
                            render={<Link to={`/customers/${entity?.customer?.id}`} search={orderSearch} />}
                        >
                            <User className="w-4 h-4" />
                            {getCustomerName(entity.customer)}
                        </Button>
                    ) : (
                        <EmptyState size="sm" icon={<User />} title={<Trans>No customer</Trans>} />
                    )}
                </PageBlock>
                <PageBlock column="side" blockId="addresses" title={<Trans>Addresses</Trans>}>
                    <div className="mb-4">
                        <div className="mb-1 flex items-center">
                            <Trans>Shipping address</Trans>:
                            {editingShippingAddress ? (
                                <CustomerAddressSelector
                                    customerId={entity.customer?.id}
                                    onSelect={handleSelectShippingAddress}
                                    onSubmitNew={handleSubmitNewShippingAddress}
                                    onCancel={() => setEditingShippingAddress(false)}
                                    initialAddress={shippingAddress}
                                    currentAddress={shippingAddress}
                                    submitLabel={<Trans>Update address</Trans>}
                                    defaultOpen
                                />
                            ) : (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="ml-2"
                                    onClick={() => setEditingShippingAddress(true)}
                                >
                                    <Trans>Edit</Trans>
                                </Button>
                            )}
                        </div>
                        {shippingAddress ? (
                            <OrderAddress address={shippingAddress} />
                        ) : (
                            <div className="text-muted-foreground text-xs font-medium">
                                <Trans>No shipping address</Trans>
                            </div>
                        )}
                    </div>
                    <div>
                        <div className="mb-1 flex items-center">
                            <Trans>Billing address</Trans>:
                            {editingBillingAddress ? (
                                <CustomerAddressSelector
                                    customerId={entity.customer?.id}
                                    onSelect={handleSelectBillingAddress}
                                    onSubmitNew={handleSubmitNewBillingAddress}
                                    onCancel={() => setEditingBillingAddress(false)}
                                    initialAddress={billingAddress}
                                    currentAddress={billingAddress}
                                    submitLabel={<Trans>Update address</Trans>}
                                    defaultOpen
                                />
                            ) : (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="ml-2"
                                    onClick={() => setEditingBillingAddress(true)}
                                >
                                    <Trans>Edit</Trans>
                                </Button>
                            )}
                        </div>
                        {billingAddress ? (
                            <OrderAddress address={billingAddress} />
                        ) : (
                            <div className="text-muted-foreground text-xs font-medium">
                                <Trans>No billing address</Trans>
                            </div>
                        )}
                    </div>
                </PageBlock>
            </PageLayout>
            <ManuallySelectNextState {...nextStateDialogProps} availableStates={entity.nextStates} />
        </Page>
    );
}

/**
 * The order to work from: the order which a saved modification returned, over the order of the
 * page, until the order of the page holds that modification. Its other fields, those which
 * extensions add among them, stay those of the order of the page.
 */
function withSavedOrder<T extends { id: string; modifications?: Array<{ id: string }> }>(
    detail: T | undefined,
    saved: SavedModification['order'] | null,
): T | undefined {
    if (!detail || saved?.id !== detail.id) {
        return detail;
    }
    const caughtUp = saved.modifications.every(modification =>
        detail.modifications?.some(m => m.id === modification.id),
    );
    return caughtUp ? detail : { ...detail, ...saved };
}

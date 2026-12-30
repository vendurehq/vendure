import { CustomFieldsForm } from '@/vdb/components/shared/custom-fields-form.js';
import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { Button } from '@/vdb/components/ui/button.js';
import { DropdownMenuItem } from '@/vdb/components/ui/dropdown-menu.js';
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
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { useCustomFieldConfig } from '@/vdb/hooks/use-custom-field-config.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { useIsMobile } from '@/vdb/hooks/use-mobile.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { getCustomerName } from '@/vdb/utils/customer-name.js';
import { isDestructiveTransition, orderStateDictionary } from '@/vdb/utils/state-type.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ResultOf } from 'gql.tada';
import { Ban, CreditCard, Pencil, RotateCcw, Truck, User } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
    orderDetailDocument,
    setOrderCustomFieldsDocument,
    transitionOrderToStateDocument,
} from '../orders.graphql.js';
import { useOrderSearch } from '../utils/order-scope.js';
import {
    canAddFulfillment,
    canCancelOrderWithoutRefund,
    canRefundOrder,
    shouldShowAddManualPaymentButton,
    withoutLinesRefundedBySellers,
    withoutSellerLines,
} from '../utils/order-utils.js';

import { AddManualPaymentDialog } from './add-manual-payment-dialog.js';
import { CancelOrderDialog } from './cancel-order-dialog.js';
import { FulfillOrderDialog } from './fulfill-order-dialog.js';
import { FulfillmentDetails } from './fulfillment-details.js';
import { OrderAddress } from './order-address.js';
import { OrderHistoryContainer } from './order-history/order-history-container.js';
import { orderHistoryQueryKey } from './order-history/use-order-history.js';
import { hasPricingStatus, OrderPricingStatus } from './order-pricing-status.js';
import { OrderProcessDialog } from './order-process-dialog.js';
import { OrderTable } from './order-table.js';
import { OrderTaxSummary } from './order-tax-summary.js';
import { PaymentDetails } from './payment-details.js';
import { RefundOrderDialog, RefundOrderDialogRef } from './refund-order-dialog.js';
import { StateTransitionControl } from './state-transition-control.js';
import { useTransitionOrderToState } from './use-transition-order-to-state.js';

export type OrderDetail = NonNullable<ResultOf<typeof orderDetailDocument>['order']>;

export interface OrderDetailSharedProps {
    // Required props
    pageId: string;
    orderId: string;
    // Title customization
    titleSlot?: (order: OrderDetail) => React.ReactNode;
    // Optional content slots
    beforeOrderTable?: (order: OrderDetail) => React.ReactNode;
}

function DefaultOrderTitle({ entity }: { entity: any }) {
    return <>{entity?.code ?? ''}</>;
}

/**
 * @description
 * Shared functionality between the order and seller order detail pages.
 */
export function OrderDetailShared({
    pageId,
    orderId,
    titleSlot,
    beforeOrderTable,
}: Readonly<OrderDetailSharedProps>) {
    const scopedApi = useScopedApi();
    const orderSearch = useOrderSearch();
    const { t } = useLingui();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { getTranslatedOrderState } = useDynamicTranslations();
    const isMobile = useIsMobile();

    const { form, submitHandler, entity, refreshEntity } = useDetailPage({
        pageId,
        queryDocument: addCustomFields(orderDetailDocument, {
            includeNestedFragments: ['OrderLine', 'Fulfillment', 'OrderAddress'],
        }),
        updateDocument: setOrderCustomFieldsDocument,
        setValuesForUpdate: (entity: any) => {
            return {
                id: entity.id,
                customFields: entity.customFields,
            };
        },
        params: { id: orderId },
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

    const { transitionToState } = useTransitionOrderToState(entity?.id);
    const transitionOrderToStateMutation = useMutation({
        mutationFn: scopedApi.mutate(transitionOrderToStateDocument),
    });

    const customFieldConfig = useCustomFieldConfig('Order');
    const refundDialogRef = useRef<RefundOrderDialogRef>(null);
    const [cancelDialogOpen, setCancelDialogOpen] = useState(false);

    const refreshPage = useCallback(async () => {
        if (!entity) return;
        await Promise.all([
            refreshEntity(),
            queryClient.refetchQueries({ queryKey: orderHistoryQueryKey(entity.id) }),
        ]);
    }, [refreshEntity, entity, queryClient]);

    const stateTransitionActions = useMemo(() => {
        if (!entity) {
            return [];
        }
        return entity.nextStates
            .filter((state: string) => state !== 'Modifying')
            .map((state: string) => ({
                label: t`Transition to ${getTranslatedOrderState(state)}`,
                tone: orderStateDictionary.toneFor(state),
                icon: orderStateDictionary.iconFor(state),
                destructive: isDestructiveTransition(state),
                onClick: async () => {
                    const transitionError = await transitionToState(state);
                    if (transitionError) {
                        toast(t`Failed to transition order to state`, {
                            description: transitionError,
                        });
                    } else {
                        void refreshPage();
                    }
                },
            }));
    }, [entity, transitionToState, t, refreshPage]);

    const handleModifyClick = useCallback(async () => {
        if (!entity) return;
        try {
            await transitionOrderToStateMutation.mutateAsync({
                id: entity.id,
                state: 'Modifying',
            });
            await refreshPage();
            await navigate({ to: `/orders/$id/modify`, params: { id: entity.id }, search: orderSearch });
        } catch (error) {
            toast(t`Failed to modify order`, {
                description: error instanceof Error ? error.message : 'Unknown error',
            });
        }
    }, [entity, transitionOrderToStateMutation, refreshPage, navigate, orderSearch, t]);

    const ModifyMenuItem = useCallback(
        () => (
            <DropdownMenuItem onClick={handleModifyClick}>
                <Pencil className="w-4 h-4" />
                <Trans>Modify</Trans>
            </DropdownMenuItem>
        ),
        [handleModifyClick],
    );

    const RefundMenuItem = useCallback(
        () => (
            <PermissionGuard requires={['UpdateOrder']}>
                <DropdownMenuItem onClick={() => refundDialogRef.current?.open()}>
                    <RotateCcw className="w-4 h-4" />
                    <Trans>Refund order</Trans>
                </DropdownMenuItem>
            </PermissionGuard>
        ),
        [],
    );

    const CancelMenuItem = useCallback(
        () => (
            <PermissionGuard requires={['UpdateOrder']}>
                <DropdownMenuItem onClick={() => setCancelDialogOpen(true)}>
                    <Ban className="w-4 h-4" />
                    <Trans>Cancel order</Trans>
                </DropdownMenuItem>
            </PermissionGuard>
        ),
        [],
    );

    // The dialogs reset when they get another object
    const ownPart = useMemo(() => (entity ? withoutSellerLines(entity) : entity), [entity]);

    const refundablePart = useMemo(() => (entity ? withoutLinesRefundedBySellers(entity) : entity), [entity]);

    if (!entity || !ownPart || !refundablePart) {
        return null;
    }

    const nextStates = entity.nextStates;
    const showAddPaymentButton = shouldShowAddManualPaymentButton(entity);
    const showFulfillButton = canAddFulfillment(entity);
    const showRefundOption = canRefundOrder(entity);
    const showCancelOption = canCancelOrderWithoutRefund(entity);
    const orderStateControl = (
        <div data-testid="order-state-control">
            <StateTransitionControl
                currentState={entity.state}
                statesTranslationFunction={getTranslatedOrderState}
                actions={stateTransitionActions}
                isLoading={transitionOrderToStateMutation.isPending}
            >
                <OrderProcessDialog currentState={entity.state} />
            </StateTransitionControl>
        </div>
    );

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{titleSlot?.(entity) || <DefaultOrderTitle entity={entity} />}</PageTitle>
            <PageActionBar
                dropdownMenuItems={[
                    ...(nextStates.includes('Modifying') ? [{ component: ModifyMenuItem }] : []),
                    ...(showRefundOption ? [{ component: RefundMenuItem }] : []),
                    ...(showCancelOption ? [{ component: CancelMenuItem }] : []),
                ]}
            >
                {!isMobile && <ActionBarItem itemId="order-state-control">{orderStateControl}</ActionBarItem>}
                {showAddPaymentButton && (
                    <ActionBarItem itemId="add-payment-button" requiresPermission={['UpdateOrder']}>
                        <AddManualPaymentDialog
                            order={entity}
                            onSuccess={() => {
                                refreshEntity();
                            }}
                        />
                    </ActionBarItem>
                )}
                {showFulfillButton && (
                    <ActionBarItem itemId="fulfill-order-button" requiresPermission={['UpdateOrder']}>
                        <FulfillOrderDialog
                            order={ownPart}
                            onSuccess={() => {
                                void refreshPage();
                            }}
                        />
                    </ActionBarItem>
                )}
            </PageActionBar>
            {showRefundOption && (
                <RefundOrderDialog
                    ref={refundDialogRef}
                    order={refundablePart}
                    onSuccess={() => {
                        void refreshPage();
                    }}
                />
            )}
            {showCancelOption && (
                <CancelOrderDialog
                    orderId={entity.id}
                    hasSellerOrders={!!entity.sellerOrders?.length}
                    open={cancelDialogOpen}
                    onOpenChange={setCancelDialogOpen}
                    onSettled={() => {
                        void refreshPage();
                    }}
                />
            )}
            <PageLayout>
                {isMobile && (
                    <PageBlock column="side" blockId="state">
                        {orderStateControl}
                    </PageBlock>
                )}
                {/* Main Column Blocks */}
                {beforeOrderTable?.(entity)}
                {hasPricingStatus(entity) && (
                    <PageBlock column="main" blockId="order-pricing-status" layout="bare">
                        <OrderPricingStatus order={entity} />
                    </PageBlock>
                )}
                <PageBlock column="main" blockId="order-table" layout="bare">
                    <OrderTable order={entity} pageId={pageId} />
                </PageBlock>
                {customFieldConfig?.length ? (
                    <PageBlock column="main" blockId="custom-fields">
                        <CustomFieldsForm entityType="Order" control={form.control} />
                        <div className="flex justify-end">
                            <Button
                                type="submit"
                                disabled={!form.formState.isDirty || !form.formState.isValid}
                            >
                                <Trans>Save</Trans>
                            </Button>
                        </div>
                    </PageBlock>
                ) : null}
                <PageBlock column="main" blockId="payment-details" title={<Trans>Payment details</Trans>}>
                    {entity?.payments?.length ? (
                        <div className="divide-y [&>*]:py-4 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
                            {entity.payments.map((payment: any) => (
                                <div key={payment.id}>
                                    <PaymentDetails
                                        payment={payment}
                                        currencyCode={entity.currencyCode}
                                        onSuccess={refreshPage}
                                    />
                                </div>
                            ))}
                        </div>
                    ) : (
                        <EmptyState size="sm" icon={<CreditCard />} title={<Trans>No payments</Trans>} />
                    )}
                </PageBlock>
                <PageBlock
                    column="main"
                    blockId="fulfillment-details"
                    title={<Trans>Fulfillment details</Trans>}
                >
                    {entity.fulfillments?.length ? (
                        <div className="divide-y [&>*]:py-4 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
                            {entity.fulfillments.map((fulfillment: any) => (
                                <div key={fulfillment.id}>
                                    <FulfillmentDetails
                                        order={entity}
                                        fulfillment={fulfillment}
                                        onSuccess={() => {
                                            void refreshPage();
                                        }}
                                    />
                                </div>
                            ))}
                        </div>
                    ) : (
                        <EmptyState
                            size="sm"
                            icon={<Truck />}
                            title={<Trans>No fulfillments</Trans>}
                            description={<Trans>Fulfillments appear here once items are shipped.</Trans>}
                        />
                    )}
                </PageBlock>
                <PageBlock column="main" blockId="order-history" title={<Trans>Order history</Trans>}>
                    <OrderHistoryContainer orderId={orderId} />
                </PageBlock>
                {/* Side Column Blocks */}
                <PageBlock column="side" blockId="customer" title={<Trans>Customer</Trans>}>
                    {entity?.customer ? (
                        <Button
                            variant="outline"
                            render={<Link to={`/customers/${entity.customer.id}`} search={orderSearch} />}
                        >
                            <User className="w-4 h-4" />
                            {getCustomerName(entity.customer)}
                        </Button>
                    ) : (
                        <EmptyState size="sm" icon={<User />} title={<Trans>No customer</Trans>} />
                    )}
                    <div className="mt-4 divide-y">
                        {entity?.shippingAddress && (
                            <div className="pb-6">
                                <div className="font-medium mb-6">
                                    <Trans>Shipping address</Trans>
                                </div>
                                <OrderAddress address={entity.shippingAddress} />
                            </div>
                        )}
                        {entity?.billingAddress && (
                            <div className="pt-4">
                                <div className="font-medium mb-6">
                                    <Trans>Billing address</Trans>
                                </div>
                                <OrderAddress address={entity.billingAddress} />
                            </div>
                        )}
                    </div>
                </PageBlock>
                <PageBlock column="side" blockId="tax-summary" title={<Trans>Tax summary</Trans>}>
                    <OrderTaxSummary order={entity} />
                </PageBlock>
            </PageLayout>
        </Page>
    );
}

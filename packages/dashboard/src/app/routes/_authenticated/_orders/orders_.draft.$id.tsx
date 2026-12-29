import { ConfirmationDialog } from '@/vdb/components/shared/confirmation-dialog.js';
import { CustomFieldsForm } from '@/vdb/components/shared/custom-fields-form.js';
import { CustomerSelector } from '@/vdb/components/shared/customer-selector.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Form } from '@/vdb/components/ui/form.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { useGeneratedForm } from '@/vdb/framework/form-engine/use-generated-form.js';
import { pickChangedCustomFields } from '@/vdb/framework/form-engine/utils.js';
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
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { getCustomerName } from '@/vdb/utils/customer-name.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { ResultOf } from 'gql.tada';
import { User } from 'lucide-react';
import { toast } from 'sonner';

import { addressFragment } from '../_customers/customers.graphql.js';

import { CustomerAddressSelector } from './components/customer-address-selector.js';
import { DraftOrderStatus } from './components/draft-order-status.js';
import { EditOrderTable } from './components/edit-order-table.js';
import { OrderAddress } from './components/order-address.js';
import { hasPricingStatus, OrderPricingStatus } from './components/order-pricing-status.js';
import {
    addItemToDraftOrderDocument,
    adjustDraftOrderLineDocument,
    adjustDraftOrderLineGroupDocument,
    applyCouponCodeToDraftOrderDocument,
    deleteDraftOrderDocument,
    draftOrderEligibleShippingMethodsDocument,
    getCustomerAddressesDocument,
    orderDetailDocument,
    removeCouponCodeFromDraftOrderDocument,
    removeDraftOrderLineDocument,
    setBillingAddressForDraftOrderDocument,
    setCustomerForDraftOrderDocument,
    setDraftOrderCustomFieldsDocument,
    setDraftOrderShippingMethodDocument,
    setShippingAddressForDraftOrderDocument,
    transitionOrderToStateDocument,
    unsetBillingAddressForDraftOrderDocument,
    unsetShippingAddressForDraftOrderDocument,
} from './orders.graphql.js';
import { loadDraftOrder } from './utils/order-detail-loaders.js';
import { useOrderSearch, validateOrderSearch } from './utils/order-scope.js';
import {
    DraftCompletionState,
    getDraftCompletionBlocker,
    toAddressCustomFieldsInput,
    toCustomFieldsInput,
} from './utils/order-utils.js';

export const Route = createFileRoute('/_authenticated/_orders/orders_/draft/$id')({
    component: DraftOrderPage,
    staticData: {
        pendingSkeleton: {
            pageId: 'draft-order-detail',
            blocks: [
                { column: 'side', blockId: 'draft-order-status', content: 'list', rows: 2, title: true },
                { column: 'main', blockId: 'order-table', content: 'list', rows: 4 },
                { column: 'main', blockId: 'order-custom-fields', content: 'list', rows: 2, title: true },
                { column: 'side', blockId: 'customer', content: 'list', rows: 3, title: true },
                { column: 'side', blockId: 'shipping-address', content: 'list', rows: 3, title: true },
                { column: 'side', blockId: 'billing-address', content: 'list', rows: 3, title: true },
            ],
        },
    },
    validateSearch: validateOrderSearch,
    loaderDeps: ({ search }) => ({ store: search.store }),
    loader: ({ context, params, deps }) => loadDraftOrder(context, params, deps.store),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function DraftOrderPage() {
    const { scope } = Route.useLoaderData();
    return (
        <LocalScopeProvider scope={scope}>
            <DraftOrder />
        </LocalScopeProvider>
    );
}

function DraftOrder() {
    const scopedApi = useScopedApi();
    const orderSearch = useOrderSearch();
    const params = Route.useParams();
    const { t } = useLingui();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const orderLineCustomFields = useCustomFieldConfig('OrderLine');
    const addressCustomFields = useCustomFieldConfig('Address');

    const { entity, refreshEntity, form } = useDetailPage({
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
    });

    // Shipping eligibility is recomputed server-side from the whole order, so any
    // change to the order makes the cached quote list invalid.
    const refreshOrderAndShippingMethods = () => {
        refreshEntity();
        void queryClient.invalidateQueries({ queryKey: ['eligibleShippingMethods', entity?.id] });
    };

    const { form: orderCustomFieldsForm } = useGeneratedForm({
        document: setDraftOrderCustomFieldsDocument,
        varName: undefined,
        entity,
        setValues: entity => {
            return {
                orderId: entity.id,
                input: {
                    id: entity.id,
                    customFields: entity.customFields,
                },
            };
        },
    });

    const { mutate: setDraftOrderCustomFields } = useMutation({
        mutationFn: scopedApi.mutate(setDraftOrderCustomFieldsDocument),
        onSuccess: (result: ResultOf<typeof setDraftOrderCustomFieldsDocument>) => {
            toast.success(t`Order custom fields updated`);
            refreshOrderAndShippingMethods();
        },
        onError: error => {
            toast.error(t`Failed to update order custom fields: ${error.message}`);
        },
    });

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

    const { mutate: addItemToDraftOrder } = useMutation({
        mutationFn: scopedApi.mutate(addItemToDraftOrderDocument),
        onSuccess: (result: ResultOf<typeof addItemToDraftOrderDocument>) => {
            const order = result.addItemToDraftOrder;
            switch (order.__typename) {
                case 'Order':
                    toast.success(t`Item added to order`);
                    refreshOrderAndShippingMethods();
                    break;
                default:
                    toast.error(order.message);
                    break;
            }
        },
        onError: error => {
            if ((error as any).extensions?.code === 'ENTITY_NOT_FOUND') {
                toast.error(t`The variant could not be added. Ensure the parent product is enabled.`);
            }
        },
    });

    const { mutate: adjustDraftOrderLine } = useMutation({
        mutationFn: scopedApi.mutate(adjustDraftOrderLineDocument),
        onSuccess: (result: ResultOf<typeof adjustDraftOrderLineDocument>) => {
            const order = result.adjustDraftOrderLine;
            switch (order.__typename) {
                case 'Order':
                    toast.success(t`Order line updated`);
                    refreshOrderAndShippingMethods();
                    break;
                default:
                    toast.error(order.message);
                    break;
            }
        },
        onError: error => {
            toast.error(t`Failed to update order line: ${error.message}`);
        },
    });

    const { mutate: adjustDraftOrderLineGroup } = useMutation({
        mutationFn: scopedApi.mutate(adjustDraftOrderLineGroupDocument),
        onSuccess: (result: ResultOf<typeof adjustDraftOrderLineGroupDocument>) => {
            const order = result.adjustDraftOrderLineGroup;
            switch (order.__typename) {
                case 'Order':
                    toast.success(t`Kit updated`);
                    refreshOrderAndShippingMethods();
                    break;
                default:
                    toast.error(order.message);
                    break;
            }
        },
        onError: error => {
            toast.error(t`Failed to update kit: ${error.message}`);
        },
    });

    const { mutate: removeDraftOrderLine } = useMutation({
        mutationFn: scopedApi.mutate(removeDraftOrderLineDocument),
        onSuccess: (result: ResultOf<typeof removeDraftOrderLineDocument>) => {
            const order = result.removeDraftOrderLine;
            switch (order.__typename) {
                case 'Order':
                    toast.success(t`Order line removed`);
                    refreshOrderAndShippingMethods();
                    break;
                default:
                    toast.error(order.message);
                    break;
            }
        },
        onError: error => {
            toast.error(t`Failed to remove order line: ${error.message}`);
        },
    });

    const { mutateAsync: setCustomerForDraftOrder } = useMutation({
        mutationFn: scopedApi.mutate(setCustomerForDraftOrderDocument),
        onSuccess: async (result: ResultOf<typeof setCustomerForDraftOrderDocument>) => {
            const order = result.setCustomerForDraftOrder;
            switch (order.__typename) {
                case 'Order': {
                    toast.success(t`Customer set for order`);

                    // When the customer changes, populate the shipping/billing
                    // addresses from the customer's default addresses, or clear
                    // any previously selected address if there is no default
                    let addresses: Array<ResultOf<typeof addressFragment>> = [];
                    if (order.customer) {
                        const { customer } = await scopedApi.query(
                            addCustomFields(getCustomerAddressesDocument, {
                                includeNestedFragments: ['Address'],
                            }),
                            { customerId: order.customer.id },
                        );
                        addresses = customer?.addresses ?? [];
                    }
                    const defaultShippingAddress = addresses.find(address => address.defaultShippingAddress);
                    const defaultBillingAddress = addresses.find(address => address.defaultBillingAddress);
                    // Sequence the address mutations: they all mutate the same
                    // version-tracked Order, so firing them concurrently makes
                    // the second read a stale version and fail with an
                    // optimistic-lock error ("Record has changed since last
                    // read"). Await each in turn, then refresh once at the end.
                    try {
                        if (defaultShippingAddress) {
                            await scopedApi.mutate(setShippingAddressForDraftOrderDocument)({
                                orderId: order.id,
                                input: mapToAddressInput(defaultShippingAddress, addressCustomFields),
                            });
                        } else if (entity?.shippingAddress?.streetLine1) {
                            await scopedApi.mutate(unsetShippingAddressForDraftOrderDocument)({
                                orderId: order.id,
                            });
                        }
                        if (defaultBillingAddress) {
                            await scopedApi.mutate(setBillingAddressForDraftOrderDocument)({
                                orderId: order.id,
                                input: mapToAddressInput(defaultBillingAddress, addressCustomFields),
                            });
                        } else if (entity?.billingAddress?.streetLine1) {
                            await scopedApi.mutate(unsetBillingAddressForDraftOrderDocument)({
                                orderId: order.id,
                            });
                        }
                    } catch (e) {
                        toast.error(
                            t`Failed to set address for order: ${e instanceof Error ? e.message : String(e)}`,
                        );
                    }
                    refreshOrderAndShippingMethods();
                    break;
                }
                default:
                    toast.error(order.message);
                    break;
            }
        },
        onError: error => {
            toast.error(t`Failed to set customer for order: ${error.message}`);
        },
    });

    const { mutateAsync: setShippingAddressForDraftOrder } = useMutation({
        mutationFn: scopedApi.mutate(setShippingAddressForDraftOrderDocument),
        onSuccess: (result: ResultOf<typeof setShippingAddressForDraftOrderDocument>) => {
            toast.success(t`Shipping address set for order`);
            refreshOrderAndShippingMethods();
        },
        onError: error => {
            toast.error(t`Failed to set shipping address for order: ${error.message}`);
        },
    });

    const { mutateAsync: setBillingAddressForDraftOrder } = useMutation({
        mutationFn: scopedApi.mutate(setBillingAddressForDraftOrderDocument),
        onSuccess: (result: ResultOf<typeof setBillingAddressForDraftOrderDocument>) => {
            toast.success(t`Billing address set for order`);
            refreshOrderAndShippingMethods();
        },
        onError: error => {
            toast.error(t`Failed to set billing address for order: ${error.message}`);
        },
    });

    const { mutate: unsetShippingAddressForDraftOrder } = useMutation({
        mutationFn: scopedApi.mutate(unsetShippingAddressForDraftOrderDocument),
        onSuccess: (result: ResultOf<typeof unsetShippingAddressForDraftOrderDocument>) => {
            toast.success(t`Shipping address unset for order`);
            refreshOrderAndShippingMethods();
        },
        onError: error => {
            toast.error(t`Failed to unset shipping address for order: ${error.message}`);
        },
    });

    const { mutate: unsetBillingAddressForDraftOrder } = useMutation({
        mutationFn: scopedApi.mutate(unsetBillingAddressForDraftOrderDocument),
        onSuccess: (result: ResultOf<typeof unsetBillingAddressForDraftOrderDocument>) => {
            toast.success(t`Billing address unset for order`);
            refreshOrderAndShippingMethods();
        },
        onError: error => {
            toast.error(t`Failed to unset billing address for order: ${error.message}`);
        },
    });

    const { mutate: setShippingMethodForDraftOrder } = useMutation({
        mutationFn: scopedApi.mutate(setDraftOrderShippingMethodDocument),
        onSuccess: (result: ResultOf<typeof setDraftOrderShippingMethodDocument>) => {
            const order = result.setDraftOrderShippingMethod;
            switch (order.__typename) {
                case 'Order':
                    toast.success(t`Shipping method set for order`);
                    refreshOrderAndShippingMethods();
                    break;
                default:
                    toast.error(order.message);
                    break;
            }
        },
        onError: error => {
            toast.error(t`Failed to set shipping method for order: ${error.message}`);
        },
    });

    const { mutate: setCouponCodeForDraftOrder } = useMutation({
        mutationFn: scopedApi.mutate(applyCouponCodeToDraftOrderDocument),
        onSuccess: (result: ResultOf<typeof applyCouponCodeToDraftOrderDocument>) => {
            const order = result.applyCouponCodeToDraftOrder;
            switch (order.__typename) {
                case 'Order':
                    toast.success(t`Coupon code set for order`);
                    refreshOrderAndShippingMethods();
                    break;
                default:
                    toast.error(order.message);
                    break;
            }
        },
        onError: error => {
            toast.error(t`Failed to set coupon code for order: ${error.message}`);
        },
    });

    const { mutate: removeCouponCodeForDraftOrder } = useMutation({
        mutationFn: scopedApi.mutate(removeCouponCodeFromDraftOrderDocument),
        onSuccess: (result: ResultOf<typeof removeCouponCodeFromDraftOrderDocument>) => {
            toast.success(t`Coupon code removed from order`);
            refreshOrderAndShippingMethods();
        },
        onError: error => {
            toast.error(t`Failed to remove coupon code from order: ${error.message}`);
        },
    });

    const { mutate: completeDraftOrder } = useMutation({
        mutationFn: scopedApi.mutate(transitionOrderToStateDocument),
        onSuccess: async (result: ResultOf<typeof transitionOrderToStateDocument>) => {
            const order = result.transitionOrderToState;
            switch (order?.__typename) {
                case 'Order':
                    toast.success(t`Draft order completed`);
                    refreshOrderAndShippingMethods();
                    setTimeout(() => {
                        navigate({ to: `/orders/$id`, params: { id: order.id }, search: orderSearch });
                    }, 500);
                    break;
                default:
                    toast.error(order ? order.message : 'Unknown error');
                    break;
            }
        },
        onError: error => {
            toast.error(t`Failed to complete draft order: ${error.message}`);
        },
    });

    const { mutate: deleteDraftOrder } = useMutation({
        mutationFn: scopedApi.mutate(deleteDraftOrderDocument),
        onSuccess: (result: ResultOf<typeof deleteDraftOrderDocument>) => {
            if (result.deleteDraftOrder.result === 'DELETED') {
                toast.success(t`Draft order deleted`);
                navigate({ to: '/orders' });
            } else {
                toast.error(result.deleteDraftOrder.message);
            }
        },
        onError: error => {
            toast.error(t`Failed to delete draft order: ${error.message}`);
        },
    });

    if (!entity) {
        return null;
    }

    const onSaveCustomFields = (values: any) => {
        setDraftOrderCustomFields({
            input: {
                id: entity.id,
                customFields: pickChangedCustomFields(
                    values.input?.customFields,
                    orderCustomFieldsForm.formState.defaultValues?.input?.customFields,
                ),
            },
            orderId: entity.id,
        });
    };

    const completionState: DraftCompletionState = {
        hasCustomer: !!entity.customer,
        hasLines: entity.lines.length > 0,
        hasShippingMethod: entity.shippingLines.length > 0,
        isDraftState: entity.state === 'Draft',
        isEstimate: entity.pricingStatus === 'ESTIMATE',
    };
    const isCompleteDraftDisabled = getDraftCompletionBlocker(completionState) !== undefined;

    return (
        <Page pageId="draft-order-detail" form={form} entity={entity}>
            <PageTitle>
                <Trans>Draft order</Trans>: {entity?.code ?? ''}
            </PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="delete-button" requiresPermission={['DeleteOrder']}>
                    <ConfirmationDialog
                        title={t`Delete draft order`}
                        description={t`This cannot be undone.`}
                        confirmText={t`Delete draft`}
                        destructive
                        onConfirm={() => {
                            deleteDraftOrder({ orderId: entity.id });
                        }}
                    >
                        <Button variant="destructive" type="button">
                            <Trans>Delete draft</Trans>
                        </Button>
                    </ConfirmationDialog>
                </ActionBarItem>
                <ActionBarItem itemId="complete-draft-button" requiresPermission={['UpdateOrder']}>
                    <Button
                        type="button"
                        disabled={isCompleteDraftDisabled}
                        onClick={() => completeDraftOrder({ id: entity.id, state: 'ArrangingPayment' })}
                    >
                        <Trans>Complete draft</Trans>
                    </Button>
                </ActionBarItem>
            </PageActionBar>

            <PageLayout>
                <PageBlock
                    column="side"
                    blockId="draft-order-status"
                    title={<Trans>Draft order status</Trans>}
                >
                    <DraftOrderStatus {...completionState} />
                </PageBlock>
                {hasPricingStatus(entity) && (
                    <PageBlock column="main" blockId="order-pricing-status" layout="bare">
                        <OrderPricingStatus order={entity} />
                    </PageBlock>
                )}
                <PageBlock column="main" blockId="order-table">
                    <EditOrderTable
                        order={entity}
                        eligibleShippingMethods={
                            eligibleShippingMethods?.eligibleShippingMethodsForDraftOrder ?? []
                        }
                        isLoadingShippingMethods={isLoadingShippingMethods}
                        shippingMethodsError={shippingMethodsError}
                        onRetryShippingMethods={() => void refetchShippingMethods()}
                        onSetShippingMethod={e =>
                            setShippingMethodForDraftOrder({
                                orderId: entity.id,
                                shippingMethods: [
                                    {
                                        shippingMethodId: e.shippingMethodId,
                                        shippingOptionCode: e.shippingOptionCode,
                                    },
                                ],
                            })
                        }
                        onAddItem={e =>
                            addItemToDraftOrder({
                                orderId: entity.id,
                                input: { productVariantId: e.productVariantId, quantity: 1 },
                            })
                        }
                        onAdjustLine={e =>
                            adjustDraftOrderLine({
                                orderId: entity.id,
                                input: {
                                    orderLineId: e.lineId,
                                    quantity: e.quantity,
                                    customFields: toCustomFieldsInput(e.customFields, orderLineCustomFields),
                                } as any,
                            })
                        }
                        onRemoveLine={e =>
                            removeDraftOrderLine({
                                orderId: entity.id,
                                orderLineId: e.lineId,
                            })
                        }
                        onAdjustLineGroup={e =>
                            adjustDraftOrderLineGroup({
                                orderId: entity.id,
                                input: { orderLineGroupId: e.groupId, quantity: e.quantity },
                            })
                        }
                        onApplyCouponCode={e =>
                            setCouponCodeForDraftOrder({
                                orderId: entity.id,
                                couponCode: e.couponCode,
                            })
                        }
                        onRemoveCouponCode={e =>
                            removeCouponCodeForDraftOrder({
                                orderId: entity.id,
                                couponCode: e.couponCode,
                            })
                        }
                    />
                </PageBlock>
                <PageBlock column="main" blockId="order-custom-fields" title={<Trans>Custom fields</Trans>}>
                    <Form {...orderCustomFieldsForm}>
                        <CustomFieldsForm
                            entityType="Order"
                            control={orderCustomFieldsForm.control}
                            formPathPrefix="input"
                        />
                        <div className="mt-4">
                            <Button
                                type="submit"
                                className=""
                                disabled={
                                    !orderCustomFieldsForm.formState.isValid ||
                                    !orderCustomFieldsForm.formState.isDirty
                                }
                                onClick={e => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    onSaveCustomFields(orderCustomFieldsForm.getValues());
                                }}
                            >
                                <Trans>Set custom fields</Trans>
                            </Button>
                        </div>
                    </Form>
                </PageBlock>
                <PageBlock column="side" blockId="customer" title={<Trans>Customer</Trans>}>
                    {entity?.customer?.id ? (
                        <Button
                            variant="outline"
                            render={<Link to={`/customers/${entity?.customer?.id}`} search={orderSearch} />}
                            className="mb-4"
                        >
                            <User className="w-4 h-4" />
                            {getCustomerName(entity.customer)}
                        </Button>
                    ) : null}
                    <CustomerSelector
                        allowCreateNew
                        onSelect={customer => {
                            setCustomerForDraftOrder({ orderId: entity.id, customerId: customer.id });
                        }}
                        onCreateNew={async input => {
                            const result = await setCustomerForDraftOrder({ orderId: entity.id, input });
                            if (result.setCustomerForDraftOrder.__typename !== 'Order') {
                                // ErrorResult, not a transport error — mutateAsync resolves, so throw to
                                // keep the popover open with the entered values.
                                throw new Error(result.setCustomerForDraftOrder.message);
                            }
                        }}
                    />
                </PageBlock>
                <PageBlock column="side" blockId="shipping-address" title={<Trans>Shipping address</Trans>}>
                    <div className="flex flex-col">
                        <OrderAddress address={entity.shippingAddress ?? undefined} />
                        <div className="mt-2 flex items-center gap-2">
                            <CustomerAddressSelector
                                customerId={entity.customer?.id}
                                onSelect={address => {
                                    setShippingAddressForDraftOrder({
                                        orderId: entity.id,
                                        input: mapToAddressInput(address, addressCustomFields),
                                    });
                                }}
                                onSubmitNew={async input => {
                                    await setShippingAddressForDraftOrder({
                                        orderId: entity.id,
                                        input,
                                    });
                                }}
                                initialAddress={entity.shippingAddress}
                                currentAddress={entity.shippingAddress}
                                submitLabel={<Trans>Okay</Trans>}
                            />
                            {entity.shippingAddress?.streetLine1 && (
                                <RemoveAddressButton
                                    onClick={() => unsetShippingAddressForDraftOrder({ orderId: entity.id })}
                                />
                            )}
                        </div>
                    </div>
                </PageBlock>
                <PageBlock column="side" blockId="billing-address" title={<Trans>Billing address</Trans>}>
                    <div className="flex flex-col">
                        <OrderAddress address={entity.billingAddress ?? undefined} />
                        <div className="mt-2 flex items-center gap-2">
                            <CustomerAddressSelector
                                customerId={entity.customer?.id}
                                onSelect={address => {
                                    setBillingAddressForDraftOrder({
                                        orderId: entity.id,
                                        input: mapToAddressInput(address, addressCustomFields),
                                    });
                                }}
                                onSubmitNew={async input => {
                                    await setBillingAddressForDraftOrder({
                                        orderId: entity.id,
                                        input,
                                    });
                                }}
                                initialAddress={entity.billingAddress}
                                currentAddress={entity.billingAddress}
                                submitLabel={<Trans>Okay</Trans>}
                            />
                            {entity.billingAddress?.streetLine1 && (
                                <RemoveAddressButton
                                    onClick={() => unsetBillingAddressForDraftOrder({ orderId: entity.id })}
                                />
                            )}
                        </div>
                    </div>
                </PageBlock>
            </PageLayout>
        </Page>
    );
}

function mapToAddressInput(
    address: ResultOf<typeof addressFragment> & { customFields?: Record<string, any> | null },
    addressCustomFields: Parameters<typeof toAddressCustomFieldsInput>[1],
) {
    return {
        fullName: address.fullName,
        company: address.company,
        streetLine1: address.streetLine1,
        streetLine2: address.streetLine2,
        city: address.city,
        province: address.province,
        postalCode: address.postalCode,
        countryCode: address.country.code,
        phoneNumber: address.phoneNumber,
        defaultShippingAddress: address.defaultShippingAddress,
        defaultBillingAddress: address.defaultBillingAddress,
        customFields: toAddressCustomFieldsInput(address.customFields, addressCustomFields),
    };
}

function RemoveAddressButton(props: { onClick: () => void }) {
    return (
        <Button variant="outline" size="sm" onClick={props.onClick}>
            <Trans>Remove</Trans>
        </Button>
    );
}

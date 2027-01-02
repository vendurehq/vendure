import { CustomerGroupChip } from '@/vdb/components/shared/customer-group-chip.js';
import { CustomerGroupSelector } from '@/vdb/components/shared/customer-group-selector.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { Alert, AlertDescription } from '@/vdb/components/ui/alert.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/vdb/components/ui/dialog.js';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
import { V3_DEFAULT_CHANNEL_CODE, NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import {
    CustomFieldsPageBlock,
    DetailFormGrid,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { detailPageRouteLoader } from '@/vdb/framework/page/detail-page-route-loader.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { getUserFacingErrorMessage } from '@/vdb/utils/api-error.js';
import { getCustomerName } from '@/vdb/utils/customer-name.js';
import { canSwitchScope } from '@/vdb/utils/scope.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { LogIn, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { NewEntityOwnerPicker } from '../../../common/owner/new-entity-owner-picker.js';
import { NewEntityOwnerScope } from '../../../common/owner/new-entity-owner-scope.js';
import { NewEntityOwner } from '../../../common/owner/use-new-entity-owner.js';
import { getLocationStoreScope, storeSearchRouteOptions } from '../../../common/store-search.js';

import { CustomerAddressCard } from './components/customer-address-card.js';
import { CustomerAddressForm } from './components/customer-address-form.js';
import { CustomerHistoryContainer } from './components/customer-history/customer-history-container.js';
import { customerHistoryQueryKey } from './components/customer-history/use-customer-history.js';
import { CustomerOrderTable } from './components/customer-order-table.js';
import { CustomerPoolBadge } from './components/customer-pool-badge.js';
import { CustomerStatusBadge } from './components/customer-status-badge.js';
import {
    addCustomerToGroupDocument,
    createCustomerAddressDocument,
    createCustomerDocument,
    createCustomerImpersonationCodeDocument,
    customerDetailDocument,
    removeCustomerFromGroupDocument,
    requestCustomerPasswordResetDocument,
    updateCustomerDocument,
    verifyCustomerAccountDocument,
} from './customers.graphql.js';

const pageId = 'customer-detail';

/**
 * The `message` of a PasswordValidationError is the generic "Password is invalid"; the configured
 * policy that the password actually broke is in `validationErrorMessage`.
 */
function errorResultDescription(result: { message: string; validationErrorMessage?: string }): string {
    return result.validationErrorMessage ?? result.message;
}

export const Route = createFileRoute('/_authenticated/_customers/customers_/$id')({
    component: CustomerDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'main-form', rows: 3 },
                {
                    column: 'main',
                    blockId: 'custom-fields',
                    content: 'custom-fields',
                    entityType: 'Customer',
                },
                { column: 'main', blockId: 'addresses', content: 'list', rows: 7, title: true },
                { column: 'main', blockId: 'orders', content: 'table' },
                { column: 'main', blockId: 'history', content: 'list', rows: 4, title: true },
                { column: 'side', blockId: 'status', content: 'list', rows: 1, title: true },
                { column: 'side', blockId: 'groups', content: 'list', rows: 1, title: true },
            ],
        },
    },
    // A customer is in the customer pool of a Store. A link from a page of another Store, such as
    // an order's, gives that Store, so that the page reads the customer in its pool.
    ...storeSearchRouteOptions,
    loader: detailPageRouteLoader({
        pageId,
        localScope: getLocationStoreScope,
        queryDocument: () =>
            addCustomFields(customerDetailDocument, {
                includeNestedFragments: ['Address'],
            }),
        breadcrumb: (isNew, entity) => [
            { path: '/customers', label: <Trans>Customers</Trans> },
            isNew ? <Trans>New customer</Trans> : getCustomerName(entity),
        ],
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

/** A new Customer is created in a Store: it joins the Store's customer pool and is linked to it. */
const CUSTOMER_STORE_KINDS = ['STORE'] as const;

function CustomerDetailPage() {
    return (
        <NewEntityOwnerScope kinds={CUSTOMER_STORE_KINDS}>
            {newOwner => <CustomerDetail newOwner={newOwner} />}
        </NewEntityOwnerScope>
    );
}

function CustomerDetail({ newOwner }: Readonly<{ newOwner: NewEntityOwner }>) {
    const params = Route.useParams();
    const search = Route.useSearch();
    const scopedApi = useScopedApi();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const hasSeveralCustomerPools = (useServerConfig()?.customerPoolCount ?? 1) > 1;
    const { store, coverage } = useScope();
    // With several customer pools, a Customer belongs to the pool of the Store it is created in.
    // Creating one in the default Store is rarely what is meant. A global administrator picks the
    // Store on the page instead.
    const creatingInDefaultCustomerBase =
        creatingNewEntity &&
        !newOwner.canPickOwner &&
        hasSeveralCustomerPools &&
        store?.code === V3_DEFAULT_CHANNEL_CODE;
    const { t } = useLingui();
    const queryClient = useQueryClient();
    const [newAddressOpen, setNewAddressOpen] = useState(false);
    const [newCustomerPassword, setNewCustomerPassword] = useState('');

    const { form, submitHandler, entity, isPending, refreshEntity, resetForm } = useDetailPage({
        pageId,
        queryDocument: addCustomFields(customerDetailDocument, {
            includeNestedFragments: ['Address'],
        }),
        createDocument: createCustomerDocument,
        updateDocument: updateCustomerDocument,
        // The password is a `createCustomer` argument of its own rather than a field of
        // `CreateCustomerInput`, so it is held outside the generated form and attached here.
        transformCreateVariables: variables => ({
            ...variables,
            password: newCustomerPassword || undefined,
        }),
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                title: entity.title,
                emailAddress: entity.emailAddress,
                firstName: entity.firstName,
                lastName: entity.lastName,
                phoneNumber: entity.phoneNumber,
                addresses: entity.addresses,
                customFields: entity.customFields,
            };
        },
        params: { id: params.id },
        onSuccess: async data => {
            if (data.__typename === 'Customer') {
                toast.success(
                    creatingNewEntity ? t`Successfully created customer` : t`Successfully updated customer`,
                );
                resetForm();
                if (creatingNewEntity) {
                    await navigate({
                        to: `../$id`,
                        params: { id: data.id },
                        search: newOwner.createdSearch ?? search,
                    });
                } else {
                    await queryClient.invalidateQueries({ queryKey: customerHistoryQueryKey(data.id) });
                }
            } else {
                toast.error(creatingNewEntity ? t`Failed to create customer` : t`Failed to update customer`, {
                    description: errorResultDescription(data),
                });
            }
        },
        onError: err => {
            toast.error(creatingNewEntity ? t`Failed to create customer` : t`Failed to update customer`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });

    const { mutate: createAddress } = useMutation({
        mutationFn: scopedApi.mutate(createCustomerAddressDocument),
        onSuccess: () => {
            setNewAddressOpen(false);
            refreshEntity();
        },
        onError: error => {
            toast.error(t`Failed to create address`, { description: getUserFacingErrorMessage(error) });
        },
    });

    const { mutate: addCustomerToGroup } = useMutation({
        mutationFn: scopedApi.mutate(addCustomerToGroupDocument),
        onSuccess: () => {
            refreshEntity();
        },
        onError: error => {
            toast(t`Failed to add customer to group`, { description: getUserFacingErrorMessage(error) });
        },
    });

    const { mutate: removeCustomerFromGroup } = useMutation({
        mutationFn: scopedApi.mutate(removeCustomerFromGroupDocument),
        onSuccess: () => {
            refreshEntity();
        },
        onError: () => {
            toast(t`Failed to remove customer from group`);
        },
    });

    const customerName = getCustomerName(entity);

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{creatingNewEntity ? <Trans>New customer</Trans> : customerName}</PageTitle>
            <PageActionBar>
                {entity?.user && !entity.user.verified && (
                    <ActionBarItem itemId="verify-button" requiresPermission={['UpdateCustomer']}>
                        <VerifyAccountDialog customerId={entity.id} onVerified={refreshEntity} />
                    </ActionBarItem>
                )}
                {entity?.user && (
                    <ActionBarItem itemId="reset-password-button" requiresPermission={['UpdateCustomer']}>
                        <ResetPasswordDialog
                            customerId={entity.id}
                            onSent={() =>
                                queryClient.invalidateQueries({
                                    queryKey: customerHistoryQueryKey(entity.id),
                                })
                            }
                        />
                    </ActionBarItem>
                )}
                {entity?.user && (
                    <ActionBarItem itemId="log-in-as-button" requiresPermission={['ImpersonateCustomer']}>
                        <LogInAsCustomerDialog customerId={entity.id} customerName={customerName} />
                    </ActionBarItem>
                )}
                <ActionBarItem itemId="save-button" requiresPermission={['UpdateCustomer']}>
                    <Button
                        type="submit"
                        disabled={
                            !newOwner.isComplete ||
                            !form.formState.isDirty ||
                            !form.formState.isValid ||
                            isPending
                        }
                    >
                        {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                {newOwner.canPickOwner && (
                    <PageBlock column="side" blockId="store" title={<Trans>Store</Trans>}>
                        <NewEntityOwnerPicker newOwner={newOwner} />
                        {hasSeveralCustomerPools && (
                            <p className="text-sm text-muted-foreground mt-2">
                                <Trans>The customer joins the customer pool of this Store.</Trans>
                            </p>
                        )}
                    </PageBlock>
                )}
                <PageBlock column="main" blockId="main-form">
                    {creatingInDefaultCustomerBase && (
                        <Alert className="mb-4">
                            <AlertDescription>
                                {canSwitchScope(coverage) ? (
                                    <Trans>
                                        This customer will belong to the default Store's customer pool. To
                                        create a customer for another storefront, pick its Store under
                                        "Working as" in the sidebar first.
                                    </Trans>
                                ) : (
                                    <Trans>
                                        This customer will belong to the default Store's customer pool.
                                    </Trans>
                                )}
                            </AlertDescription>
                        </Alert>
                    )}
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="title"
                            label={<Trans context="customer">Title</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <div></div>
                        <FormFieldWrapper
                            control={form.control}
                            name="firstName"
                            label={<Trans>First name</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="lastName"
                            label={<Trans>Last name</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="emailAddress"
                            label={<Trans>Email address</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="phoneNumber"
                            label={<Trans>Phone number</Trans>}
                            render={({ field }) => (
                                <Input type="tel" dir="ltr" className="text-left rtl:text-right" {...field} />
                            )}
                        />
                        {/* Not a FormFieldWrapper: the generated form is built from
                            CreateCustomerInput, which has no password field. */}
                        {creatingNewEntity && (
                            <div className="flex flex-col gap-2">
                                <Label htmlFor="new-customer-password">
                                    <Trans>Password</Trans>
                                </Label>
                                <Input
                                    id="new-customer-password"
                                    type="password"
                                    autoComplete="new-password"
                                    value={newCustomerPassword}
                                    onChange={e => setNewCustomerPassword(e.target.value)}
                                />
                                <p className="text-muted-foreground text-sm">
                                    <Trans>
                                        Setting a password here verifies the account immediately. Left empty,
                                        the customer has no password and cannot log in until they set one.
                                    </Trans>
                                </p>
                            </div>
                        )}
                    </DetailFormGrid>
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="Customer" control={form.control} />

                {entity && (
                    <>
                        <PageBlock column="main" blockId="addresses" title={<Trans>Addresses</Trans>}>
                            <DetailFormGrid>
                                {entity?.addresses?.map(address => (
                                    <CustomerAddressCard
                                        key={address.id}
                                        address={address}
                                        editable
                                        deletable
                                        onUpdate={() => {
                                            refreshEntity();
                                        }}
                                        onDelete={() => {
                                            refreshEntity();
                                        }}
                                    />
                                ))}
                            </DetailFormGrid>

                            <Dialog open={newAddressOpen} onOpenChange={setNewAddressOpen}>
                                <DialogTrigger render={<Button variant="outline" />}>
                                    <Plus className="w-4 h-4" /> <Trans>Add new address</Trans>
                                </DialogTrigger>
                                <DialogContent className="max-h-[90vh] overflow-y-auto">
                                    <DialogHeader>
                                        <DialogTitle>
                                            <Trans>Add new address</Trans>
                                        </DialogTitle>
                                        <DialogDescription>
                                            <Trans>Add a new address to the customer.</Trans>
                                        </DialogDescription>
                                    </DialogHeader>
                                    <CustomerAddressForm
                                        onSubmit={values => {
                                            const { id, ...input } = values;
                                            createAddress({
                                                customerId: entity.id,
                                                input,
                                            });
                                        }}
                                    />
                                </DialogContent>
                            </Dialog>
                        </PageBlock>

                        <PageBlock column="main" blockId="orders" layout="bare">
                            <CustomerOrderTable customerId={entity.id} title={<Trans>Orders</Trans>} />
                        </PageBlock>
                        <PageBlock column="main" blockId="history" title={<Trans>Customer history</Trans>}>
                            <CustomerHistoryContainer customerId={entity.id} />
                        </PageBlock>
                        <PageBlock column="side" blockId="status" title={<Trans>Status</Trans>}>
                            <CustomerStatusBadge user={entity.user} />
                        </PageBlock>
                        {hasSeveralCustomerPools && (
                            <PageBlock column="side" blockId="pool" title={<Trans>Customer pool</Trans>}>
                                <CustomerPoolBadge pool={entity.pool} />
                            </PageBlock>
                        )}
                        <PageBlock column="side" blockId="groups" title={<Trans>Customer groups</Trans>}>
                            <div
                                className={`flex flex-col gap-2 ${entity?.groups?.length > 0 ? 'mb-2' : ''}`}
                            >
                                {entity?.groups?.map(group => (
                                    <CustomerGroupChip
                                        key={group.id}
                                        group={group}
                                        onRemove={groupId =>
                                            removeCustomerFromGroup({ customerId: entity.id, groupId })
                                        }
                                    />
                                ))}
                            </div>
                            <CustomerGroupSelector
                                onSelect={group =>
                                    addCustomerToGroup({ customerId: entity.id, groupId: group.id })
                                }
                            />
                        </PageBlock>
                    </>
                )}
            </PageLayout>
        </Page>
    );
}

/**
 * Verifies a Customer's account without the customer having to use a verification email.
 *
 * The `Customer` type has no field for whether a password is already set, which is what decides
 * whether one has to be supplied here. So the field is optional, and the server returns a
 * `MissingPasswordError` or a `PasswordAlreadySetError`, which the dialog shows next to the field
 * with itself still open.
 */
function VerifyAccountDialog({ customerId, onVerified }: { customerId: string; onVerified: () => void }) {
    const { t } = useLingui();
    const scopedApi = useScopedApi();
    const [open, setOpen] = useState(false);
    const [password, setPassword] = useState('');
    const [error, setError] = useState<string>();

    function reset() {
        setPassword('');
        setError(undefined);
    }

    const { mutate: verifyCustomer, isPending } = useMutation({
        mutationFn: scopedApi.mutate(verifyCustomerAccountDocument),
        onSuccess: ({ verifyCustomerAccount: result }: ResultOf<typeof verifyCustomerAccountDocument>) => {
            if (result.__typename !== 'Customer') {
                setError(errorResultDescription(result));
                return;
            }
            toast.success(t`Customer account verified`);
            setOpen(false);
            reset();
            onVerified();
        },
        onError: err => {
            setError(err instanceof Error ? err.message : t`Unknown error`);
        },
    });

    return (
        <Dialog
            open={open}
            onOpenChange={nextOpen => {
                setOpen(nextOpen);
                if (!nextOpen) {
                    reset();
                }
            }}
        >
            <DialogTrigger render={<Button type="button" variant="secondary" />}>
                <Trans>Verify account</Trans>
            </DialogTrigger>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Verify account</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>
                            Marks the account as verified without the customer having to use a verification
                            email.
                        </Trans>
                    </DialogDescription>
                </DialogHeader>
                <Field data-invalid={!!error || undefined}>
                    <FieldLabel htmlFor="verify-password">
                        <Trans>Password</Trans>
                    </FieldLabel>
                    <Input
                        id="verify-password"
                        type="password"
                        autoComplete="new-password"
                        value={password}
                        aria-invalid={!!error || undefined}
                        onChange={e => {
                            setPassword(e.target.value);
                            setError(undefined);
                        }}
                    />
                    <FieldDescription>
                        <Trans>
                            Needed only for a customer who has no password yet, since that account cannot be
                            logged into. Leave empty for a customer who already has one.
                        </Trans>
                    </FieldDescription>
                    {error && <FieldError data-testid="verify-account-error">{error}</FieldError>}
                </Field>
                <DialogFooter>
                    <DialogClose render={<Button type="button" variant="secondary" />}>
                        <Trans>Cancel</Trans>
                    </DialogClose>
                    <Button
                        type="button"
                        disabled={isPending}
                        onClick={() => verifyCustomer({ id: customerId, password: password || undefined })}
                    >
                        <Trans>Verify</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function ResetPasswordDialog({ customerId, onSent }: { customerId: string; onSent: () => void }) {
    const { t } = useLingui();
    const scopedApi = useScopedApi();
    const [open, setOpen] = useState(false);

    const { mutate: requestPasswordReset, isPending } = useMutation({
        mutationFn: scopedApi.mutate(requestCustomerPasswordResetDocument),
        onSuccess: () => {
            toast.success(t`Password reset requested`);
            setOpen(false);
            onSent();
        },
        onError: err => {
            toast.error(err instanceof Error ? err.message : t`Unknown error`);
        },
    });

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button type="button" variant="secondary" />}>
                <Trans>Reset password</Trans>
            </DialogTrigger>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Reset password</Trans>
                    </DialogTitle>
                </DialogHeader>
                <DialogFooter>
                    <DialogClose render={<Button type="button" variant="secondary" />}>
                        <Trans>Cancel</Trans>
                    </DialogClose>
                    <Button
                        type="button"
                        disabled={isPending}
                        onClick={() => requestPasswordReset({ id: customerId })}
                    >
                        <Trans>Send reset link</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/**
 * Opens the storefront in a new tab, logged in as the Customer. The tab is opened before the
 * one-time code is created, because a browser blocks a tab that is not opened in the click
 * handler. The storefront URL contains the code, so the tab does not get a reference to the
 * Dashboard (`opener`).
 */
function LogInAsCustomerDialog({ customerId, customerName }: { customerId: string; customerName: string }) {
    const { t } = useLingui();
    const scopedApi = useScopedApi();
    const [open, setOpen] = useState(false);
    const { mutateAsync: createCode, isPending } = useMutation({
        mutationFn: scopedApi.mutate(createCustomerImpersonationCodeDocument),
    });

    async function logIn() {
        const tab = window.open('', '_blank');
        if (tab) {
            tab.opener = null;
        }
        try {
            const { createCustomerImpersonationCode: result } = await createCode({ customerId });
            if (result.__typename !== 'CustomerImpersonationCode') {
                tab?.close();
                toast.error(t`Failed to log in as customer`, {
                    description: 'message' in result ? result.message : undefined,
                });
                return;
            }
            if (!result.storefrontUrl) {
                tab?.close();
                toast.error(t`No storefront URL is configured`, {
                    description: t`Pass a getStorefrontUrl function to the customer impersonation strategy in the auth options.`,
                });
                return;
            }
            if (tab) {
                tab.location.href = result.storefrontUrl;
            } else {
                window.open(result.storefrontUrl, '_blank', 'noopener');
            }
            setOpen(false);
        } catch (err) {
            tab?.close();
            toast.error(t`Failed to log in as customer`, {
                description: err instanceof Error ? err.message : t`Unknown error`,
            });
        }
    }

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button type="button" variant="secondary" />}>
                <LogIn className="w-4 h-4" />
                <Trans>Log in as customer</Trans>
            </DialogTrigger>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Log in as {customerName}</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>
                            Opens the storefront in a new tab, logged in as this customer. You can place
                            orders for the customer, but you cannot change their password or email address.
                            The session ends after a time limit, when you log out in the storefront, or when
                            it is ended in the impersonation sessions list.
                        </Trans>
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <DialogClose render={<Button type="button" variant="secondary" />}>
                        <Trans>Cancel</Trans>
                    </DialogClose>
                    <Button type="button" disabled={isPending} onClick={() => void logIn()}>
                        <Trans>Open storefront</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

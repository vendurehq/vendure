import { AddressFormValues, CustomerAddressForm } from '@/vdb/components/shared/customer-address-form.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Popover, PopoverContent, PopoverTrigger } from '@/vdb/components/ui/popover.js';
import { ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/vdb/components/ui/tabs.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { type CreateAddressInput } from '@/vdb/graphql/common-operations.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { useCustomFieldConfig } from '@/vdb/hooks/use-custom-field-config.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import {
    ChoiceCard,
    ChoiceCardContent,
    ChoiceCardDescription,
    ChoiceCardGroup,
    ChoiceCardTitle,
} from '@vendure-io/ui/components/molecules/choice-card';
import { MapPin, Plus } from 'lucide-react';
import { useState } from 'react';

import { addressFragment } from '../../_customers/customers.graphql.js';
import { getCustomerAddressesDocument } from '../orders.graphql.js';
import { toAddressCustomFieldsInput } from '../utils/order-utils.js';

type CustomerAddressesQuery = ResultOf<typeof getCustomerAddressesDocument>;

/**
 * A loose address shape that both `Order['shippingAddress']` (OrderAddress) and
 * `UpdateOrderAddressInput` satisfy. Using a structural type here avoids a type
 * error on the modify page where the address can come from either source.
 */
type InitialAddressValues = Partial<
    Record<
        | 'fullName'
        | 'company'
        | 'streetLine1'
        | 'streetLine2'
        | 'city'
        | 'province'
        | 'postalCode'
        | 'countryCode'
        | 'phoneNumber',
        string | null
    >
> & { customFields?: Record<string, any> | null };

interface CustomerAddressSelectorProps {
    customerId: string | undefined;
    onSelect: (address: ResultOf<typeof addressFragment>) => void;
    /**
     * @description
     * Called when a new, ad-hoc address is entered via the "New address" tab. Receives a
     * {@link CreateAddressInput} ready to be passed to the draft order address mutations.
     */
    onSubmitNew: (input: CreateAddressInput) => void | Promise<void>;
    onCancel?: () => void;
    defaultOpen?: boolean;
    /**
     * @description
     * Pre-populates the "New address" form with the given values. Used on the order modify page
     * so that editing an address doesn't require retyping all fields from scratch.
     */
    initialAddress?: InitialAddressValues | null;
    /**
     * @description
     * The current address on the order, used to highlight the matching saved address
     * in the "Existing address" tab (matched by streetLine1 + postalCode).
     */
    currentAddress?: InitialAddressValues | null;
    /**
     * @description
     * Custom label for the submit button in the "New address" form.
     */
    submitLabel?: React.ReactNode;
}

export function CustomerAddressSelector({
    customerId,
    onSelect,
    onSubmitNew,
    onCancel,
    defaultOpen = false,
    initialAddress,
    currentAddress,
    submitLabel,
}: Readonly<CustomerAddressSelectorProps>) {
    const scopedApi = useScopedApi();
    const { t } = useLingui();
    const [open, setOpen] = useState(defaultOpen);
    const [activeTab, setActiveTab] = useState<string>('existing');
    // The card the arrow keys moved to. Only a click, Space or Enter applies it.
    const [highlighted, setHighlighted] = useState<string | null>(null);
    const addressCustomFields = useCustomFieldConfig('Address');

    const { data, isPending, isError, fetchStatus, refetch } = useQuery<CustomerAddressesQuery>({
        queryKey: ['customerAddresses', customerId],
        queryFn: () =>
            scopedApi.query(
                addCustomFields(getCustomerAddressesDocument, { includeNestedFragments: ['Address'] }),
                { customerId: customerId ?? '' },
            ),
        enabled: !!customerId,
        placeholderData: undefined,
    });

    const addresses: Array<ResultOf<typeof addressFragment>> = data?.customer?.addresses || [];
    // Existing addresses are only selectable when a customer with saved addresses is present.
    // Otherwise, the admin can only enter a new ad-hoc address (matching the Angular admin-ui).
    const canSelectExisting = !!customerId && addresses.length > 0;
    // The request has no answer yet: the first try, its automatic retries (paused while the
    // browser tab is hidden) or a "Try again" after a failure
    const isLoadingAddresses = !!customerId && !data && (isPending || fetchStatus !== 'idle');
    // Addresses already loaded stay on screen when a later refetch fails
    const failed = !!customerId && !data && isError && fetchStatus === 'idle';
    // Only force the "new" tab once we know the customer has no selectable addresses. While the
    // query is loading or has failed we honour the chosen tab, so the selection doesn't jump and
    // a failure shows its error in place of looking like a customer without addresses.
    const existingTabAvailable = canSelectExisting || isLoadingAddresses || failed;
    const effectiveTab = existingTabAvailable ? activeTab : 'new';

    // Match saved addresses against the current order address (Angular used streetLine1 + postalCode)
    const isMatchingAddress = (address: ResultOf<typeof addressFragment>) =>
        currentAddress?.streetLine1 === address.streetLine1 &&
        currentAddress?.postalCode === address.postalCode;
    const selectedAddressId = highlighted ?? addresses.find(isMatchingAddress)?.id ?? null;

    const close = () => {
        setOpen(false);
        setHighlighted(null);
    };

    const applyAddress = (address: ResultOf<typeof addressFragment>) => {
        onSelect(address);
        close();
    };

    return (
        <Popover
            open={open}
            onOpenChange={(value, eventDetails) => {
                // While the form tab is open, only our own submit/cancel may close the popover
                if (!value && effectiveTab === 'new') {
                    return eventDetails.cancel();
                }
                setOpen(value);
                if (!value) {
                    setActiveTab('existing');
                    setHighlighted(null);
                    onCancel?.();
                }
            }}
        >
            <PopoverTrigger render={<Button variant="outline" size="sm" type="button" />}>
                <Plus className="h-4 w-4" />
                <Trans>Select address</Trans>
            </PopoverTrigger>
            <PopoverContent className="w-[520px] p-0">
                <div className="p-4">
                    <Tabs value={effectiveTab} onValueChange={setActiveTab}>
                        <TabsList className="grid w-full grid-cols-2">
                            <TabsTrigger value="existing" disabled={!existingTabAvailable}>
                                <MapPin className="mr-2 h-4 w-4" />
                                <Trans>Existing address</Trans>
                            </TabsTrigger>
                            <TabsTrigger value="new">
                                <Plus className="mr-2 h-4 w-4" />
                                <Trans>New address</Trans>
                            </TabsTrigger>
                        </TabsList>
                        <TabsContent value="existing">
                            <div className="space-y-2 mt-2">
                                {failed ? (
                                    <ErrorState
                                        size="sm"
                                        title={t`Something went wrong`}
                                        onRetry={() => refetch()}
                                        retryLabel={t`Try again`}
                                    />
                                ) : isLoadingAddresses ? (
                                    <LoadingState
                                        variant="spinner"
                                        label={<Trans>Loading addresses...</Trans>}
                                    />
                                ) : addresses.length === 0 ? null : (
                                    <ChoiceCardGroup
                                        aria-label={t`Saved addresses`}
                                        value={selectedAddressId}
                                        // Arrow keys move the selection; the card's click applies it
                                        onValueChange={value => setHighlighted(value as string)}
                                        className="gap-2"
                                    >
                                        {addresses.map(address => (
                                            <ChoiceCard
                                                key={address.id}
                                                value={address.id}
                                                size="sm"
                                                // A pointer click or Space
                                                onClick={() => applyAddress(address)}
                                                onKeyDown={event => {
                                                    if (event.key === 'Enter') applyAddress(address);
                                                }}
                                            >
                                                <ChoiceCardContent>
                                                    <ChoiceCardTitle>{address.fullName}</ChoiceCardTitle>
                                                    <ChoiceCardDescription className="flex flex-col gap-1 text-foreground">
                                                        {address.company && <span>{address.company}</span>}
                                                        <span>
                                                            <bdi>{address.streetLine1}</bdi>
                                                        </span>
                                                        {address.streetLine2 && (
                                                            <span>
                                                                <bdi>{address.streetLine2}</bdi>
                                                            </span>
                                                        )}
                                                        <span>
                                                            {address.city}
                                                            {address.province && `, ${address.province}`}
                                                        </span>
                                                        <span>
                                                            <bdi>{address.postalCode}</bdi>
                                                        </span>
                                                        <span>{address.country.name}</span>
                                                        {address.phoneNumber && (
                                                            <span>
                                                                <bdi dir="ltr">{address.phoneNumber}</bdi>
                                                            </span>
                                                        )}
                                                    </ChoiceCardDescription>
                                                </ChoiceCardContent>
                                            </ChoiceCard>
                                        ))}
                                    </ChoiceCardGroup>
                                )}
                            </div>
                        </TabsContent>
                        <TabsContent value="new">
                            <div className="mt-2 max-h-[60vh] overflow-y-auto">
                                <CustomerAddressForm
                                    hideDefaultAddressFlags
                                    address={initialAddress}
                                    setValuesForUpdate={mapOrderAddressToFormValues}
                                    submitLabel={submitLabel}
                                    onCancel={() => {
                                        close();
                                        onCancel?.();
                                    }}
                                    onSubmit={async values => {
                                        await onSubmitNew(mapFormValuesToInput(values, addressCustomFields));
                                        close();
                                    }}
                                />
                            </div>
                        </TabsContent>
                    </Tabs>
                </div>
            </PopoverContent>
        </Popover>
    );
}

function mapOrderAddressToFormValues(address: InitialAddressValues | null | undefined): AddressFormValues {
    return {
        id: '',
        fullName: address?.fullName || '',
        company: address?.company || '',
        streetLine1: address?.streetLine1 || '',
        streetLine2: address?.streetLine2 || '',
        city: address?.city || '',
        province: address?.province || '',
        postalCode: address?.postalCode || '',
        countryCode: address?.countryCode || '',
        phoneNumber: address?.phoneNumber || '',
        defaultShippingAddress: false,
        defaultBillingAddress: false,
        customFields: address?.customFields ?? {},
    };
}

function mapFormValuesToInput(
    values: AddressFormValues,
    addressCustomFields: Parameters<typeof toAddressCustomFieldsInput>[1],
): CreateAddressInput {
    return {
        fullName: values.fullName,
        company: values.company,
        streetLine1: values.streetLine1,
        streetLine2: values.streetLine2,
        city: values.city,
        province: values.province,
        postalCode: values.postalCode,
        countryCode: values.countryCode,
        phoneNumber: values.phoneNumber,
        customFields: toAddressCustomFieldsInput(values.customFields, addressCustomFields),
    };
}

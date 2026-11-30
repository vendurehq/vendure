import { AddressFormValues, CustomerAddressForm } from '@/vdb/components/shared/customer-address-form.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Popover, PopoverContent, PopoverTrigger } from '@/vdb/components/ui/popover.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/vdb/components/ui/tabs.js';
import { api } from '@/vdb/graphql/api.js';
import { type CreateAddressInput } from '@/vdb/graphql/common-operations.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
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

type CustomerAddressesQuery = ResultOf<typeof getCustomerAddressesDocument>;

/**
 * A loose address shape that both `Order['shippingAddress']` (OrderAddress) and
 * `UpdateOrderAddressInput` satisfy. Using a structural type here avoids a type
 * error on the modify page where the address can come from either source.
 */
type InitialAddressValues = Partial<
    Record<
        | 'fullName' | 'company' | 'streetLine1' | 'streetLine2' | 'city'
        | 'province' | 'postalCode' | 'countryCode' | 'phoneNumber',
        string | null
    >
>;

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
    const { t } = useLingui();
    const [open, setOpen] = useState(defaultOpen);
    const [activeTab, setActiveTab] = useState<string>('existing');
    // The card the arrow keys moved to. Only a click, Space or Enter applies it.
    const [highlighted, setHighlighted] = useState<string | null>(null);

    const { data, isLoading } = useQuery<CustomerAddressesQuery>({
        queryKey: ['customerAddresses', customerId],
        queryFn: () => api.query(getCustomerAddressesDocument, { customerId: customerId ?? '' }),
        enabled: !!customerId,
        placeholderData: undefined,
    });

    const addresses: Array<ResultOf<typeof addressFragment>> = data?.customer?.addresses || [];
    // Existing addresses are only selectable when a customer with saved addresses is present.
    // Otherwise, the admin can only enter a new ad-hoc address (matching the Angular admin-ui).
    const canSelectExisting = !!customerId && addresses.length > 0;
    // Only force the "new" tab once we know the customer has no selectable addresses. While the
    // query is still loading we honour the explicitly chosen tab so the selection doesn't jump
    // when the addresses transition from loading to loaded.
    const effectiveTab = canSelectExisting || (!!customerId && isLoading) ? activeTab : 'new';

    // Match saved addresses against the current order address (Angular used streetLine1 + postalCode)
    const isMatchingAddress = (address: ResultOf<typeof addressFragment>) =>
        currentAddress?.streetLine1 === address.streetLine1 &&
        currentAddress?.postalCode === address.postalCode;
    const selectedAddressId = highlighted ?? addresses.find(isMatchingAddress)?.id ?? null;

    const applyAddress = (address: ResultOf<typeof addressFragment>) => {
        onSelect(address);
        setOpen(false);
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
            <PopoverTrigger render={<div className="flex items-center gap-2" />}>
                <Button variant="outline" size="sm" type="button">
                    <Plus className="h-4 w-4" />
                    <Trans>Select address</Trans>
                </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[520px] p-0">
                <div className="p-4">
                    <Tabs value={effectiveTab} onValueChange={setActiveTab}>
                        <TabsList className="grid w-full grid-cols-2">
                            <TabsTrigger value="existing" disabled={!canSelectExisting}>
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
                                {isLoading ? (
                                    <div className="text-sm text-muted-foreground">
                                        <Trans>Loading addresses...</Trans>
                                    </div>
                                ) : addresses.length === 0 ? (
                                    <div className="text-sm text-muted-foreground">
                                        <Trans>No addresses found</Trans>
                                    </div>
                                ) : (
                                    <ChoiceCardGroup
                                        aria-label={t`Saved addresses`}
                                        value={selectedAddressId}
                                        onValueChange={(value, eventDetails) => {
                                            const address = addresses.find(a => a.id === value);
                                            if (!address) return;
                                            const event = eventDetails.event;
                                            // Arrow keys move through the cards; Enter or Space applies one (onKeyDown)
                                            if (event instanceof KeyboardEvent) {
                                                setHighlighted(address.id);
                                                return;
                                            }
                                            applyAddress(address);
                                        }}
                                        className="gap-2"
                                    >
                                        {addresses.map(address => (
                                            <ChoiceCard
                                                key={address.id}
                                                value={address.id}
                                                size="sm"
                                                // A click on the selected card fires no value change
                                                onClick={() => {
                                                    if (address.id === selectedAddressId) applyAddress(address);
                                                }}
                                                onKeyDown={event => {
                                                    if (event.key === 'Enter' || event.key === ' ') {
                                                        event.preventDefault();
                                                        applyAddress(address);
                                                    }
                                                }}
                                            >
                                                <ChoiceCardContent>
                                                    <ChoiceCardTitle>{address.fullName}</ChoiceCardTitle>
                                                    <ChoiceCardDescription className="flex flex-col gap-1 text-foreground">
                                                        {address.company && <span>{address.company}</span>}
                                                        <span>{address.streetLine1}</span>
                                                        {address.streetLine2 && <span>{address.streetLine2}</span>}
                                                        <span>
                                                            {address.city}
                                                            {address.province && `, ${address.province}`}
                                                        </span>
                                                        <span>{address.postalCode}</span>
                                                        <span>{address.country.name}</span>
                                                        {address.phoneNumber && <span>{address.phoneNumber}</span>}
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
                                        setOpen(false);
                                        onCancel?.();
                                    }}
                                    onSubmit={async values => {
                                        await onSubmitNew(mapFormValuesToInput(values));
                                        setOpen(false);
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
        customFields: {},
    };
}

function mapFormValuesToInput(values: AddressFormValues): CreateAddressInput {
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
        customFields: values.customFields,
    };
}

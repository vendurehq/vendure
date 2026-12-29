import { ConfirmationDialog } from '@/vdb/components/shared/confirmation-dialog.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/vdb/components/ui/dialog.js';
import { pickChangedCustomFields } from '@/vdb/framework/form-engine/utils.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { getUserFacingErrorMessage } from '@/vdb/utils/api-error.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import {
    addressFragment,
    deleteCustomerAddressDocument,
    updateCustomerAddressDocument,
} from '../customers.graphql.js';

import { AddressFormValues, CustomerAddressForm } from './customer-address-form.js';

export function CustomerAddressCard({
    address,
    editable = false,
    deletable = false,
    onUpdate,
    onDelete,
}: {
    address: ResultOf<typeof addressFragment>;
    editable?: boolean;
    deletable?: boolean;
    onUpdate?: () => void;
    onDelete?: () => void;
}) {
    const [open, setOpen] = useState(false);
    const { t } = useLingui();
    const scopedApi = useScopedApi();
    const { mutate: deleteAddress } = useMutation({
        mutationFn: scopedApi.mutate(deleteCustomerAddressDocument),
        onSuccess: () => {
            toast.success(t`Address deleted successfully`);
            onDelete?.();
        },
        onError: error => {
            toast.error(t`Failed to delete address`, { description: getUserFacingErrorMessage(error) });
        },
    });

    // Set up mutation for updating address
    const { mutate: updateAddress } = useMutation({
        mutationFn: scopedApi.mutate(updateCustomerAddressDocument),
        onSuccess: () => {
            toast.success(t`Address updated successfully`);
            onUpdate?.();
        },
        onError: error => {
            toast.error(t`Failed to update address`, { description: getUserFacingErrorMessage(error) });
            console.error('Error updating address:', error);
        },
    });

    // Form submission handler
    const onSubmit = (values: AddressFormValues) => {
        // Type assertion to handle the mutation parameters
        updateAddress({
            input: {
                id: values.id,
                fullName: values.fullName,
                company: values.company,
                streetLine1: values.streetLine1,
                streetLine2: values.streetLine2,
                city: values.city,
                province: values.province,
                postalCode: values.postalCode,
                countryCode: values.countryCode,
                phoneNumber: values.phoneNumber,
                defaultShippingAddress: values.defaultShippingAddress,
                defaultBillingAddress: values.defaultBillingAddress,
                customFields: pickChangedCustomFields(values.customFields, (address as any).customFields),
            },
        } as any);
        setOpen(false);
    };

    return (
        <div className="rounded-xl border p-4 text-sm">
            {(address.defaultShippingAddress || address.defaultBillingAddress) && (
                <div className="mb-3 flex flex-wrap gap-1">
                    {address.defaultShippingAddress && (
                        <Badge>
                            <Trans>Default shipping</Trans>
                        </Badge>
                    )}
                    {address.defaultBillingAddress && (
                        <Badge>
                            <Trans>Default billing</Trans>
                        </Badge>
                    )}
                </div>
            )}

            <div className="flex flex-col gap-1">
                <div className="font-medium">{address.fullName}</div>
                {address.company && <div>{address.company}</div>}
                <div>
                    <bdi>{address.streetLine1}</bdi>
                </div>
                {address.streetLine2 && (
                    <div>
                        <bdi>{address.streetLine2}</bdi>
                    </div>
                )}
                <div>
                    {address.city}
                    {address.province && `, ${address.province}`}
                </div>
                <div>
                    <bdi>{address.postalCode}</bdi>
                </div>
                <div>{address.country.name}</div>
                {address.phoneNumber && (
                    <div>
                        <bdi dir="ltr">{address.phoneNumber}</bdi>
                    </div>
                )}
            </div>

            {(editable || deletable) && (
                <div className="-ms-2 mt-3 flex gap-1">
                    {editable && (
                        <Dialog open={open} onOpenChange={setOpen}>
                            <DialogTrigger render={<Button variant="ghost" size="sm" />}>
                                <Pencil />
                                <Trans>Edit</Trans>
                            </DialogTrigger>
                            <DialogContent className="max-h-[90vh] overflow-y-auto">
                                <DialogHeader>
                                    <DialogTitle>
                                        <Trans>Edit Address</Trans>
                                    </DialogTitle>
                                    <DialogDescription>
                                        <Trans>Edit the address details below.</Trans>
                                    </DialogDescription>
                                </DialogHeader>
                                <CustomerAddressForm address={address} onSubmit={onSubmit} />
                            </DialogContent>
                        </Dialog>
                    )}
                    {deletable && (
                        <ConfirmationDialog
                            title={t`Delete Address`}
                            description={t`This cannot be undone.`}
                            confirmText={t`Delete`}
                            destructive
                            onConfirm={() => {
                                deleteAddress({ id: address.id });
                                onDelete?.();
                            }}
                        >
                            <Button variant="ghost" size="sm">
                                <Trash2 />
                                <Trans>Delete</Trans>
                            </Button>
                        </ConfirmationDialog>
                    )}
                </div>
            )}
        </div>
    );
}

import { z, zodResolver } from '@/vdb/lib/zod.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Controller, useForm } from 'react-hook-form';

import { Button } from '../ui/button.js';
import { Checkbox } from '../ui/checkbox.js';
import { FieldDescription, FieldLabel } from '../ui/field.js';
import { Form } from '../ui/form.js';
import { Input } from '../ui/input.js';

import { AddressCountrySelect } from './address-country-select.js';
import { CustomFieldsForm } from './custom-fields-form.js';
import { FormFieldWrapper } from './form-field-wrapper.js';

const addressFormSchema = z.object({
    id: z.string(),
    fullName: z.string().optional(),
    company: z.string().optional(),
    streetLine1: z.string().min(1, { message: 'Street address is required' }),
    streetLine2: z.string().optional(),
    city: z.string().min(1, { message: 'City is required' }),
    province: z.string().optional(),
    postalCode: z.string().optional(),
    countryCode: z.string().min(1, { message: 'Country is required' }),
    phoneNumber: z.string().optional(),
    defaultShippingAddress: z.boolean(),
    defaultBillingAddress: z.boolean(),
    customFields: z.any().optional(),
});

export type AddressFormValues = z.infer<typeof addressFormSchema>;

interface CustomerAddressFormProps<T = any> {
    address?: T;
    setValuesForUpdate?: (values: T) => AddressFormValues;
    onSubmit?: (values: AddressFormValues) => void;
    onCancel?: () => void;
    /**
     * @description
     * Hides the "Default Shipping Address" / "Default Billing Address" checkboxes. Used in contexts
     * such as draft order creation where the default-address flags are not applicable.
     */
    hideDefaultAddressFlags?: boolean;
    /**
     * @description
     * Custom label for the submit button. Defaults to "Save Address".
     */
    submitLabel?: React.ReactNode;
}

export function CustomerAddressForm<T>({
    address,
    setValuesForUpdate,
    onSubmit,
    onCancel,
    hideDefaultAddressFlags = false,
    submitLabel,
}: CustomerAddressFormProps<T>) {
    const { t } = useLingui();
    const form = useForm<AddressFormValues>({
        resolver: zodResolver(addressFormSchema),
        defaultValues: {
            id: '',
            fullName: '',
            company: '',
            streetLine1: '',
            streetLine2: '',
            city: '',
            province: '',
            postalCode: '',
            countryCode: '',
            phoneNumber: '',
            defaultShippingAddress: false,
            defaultBillingAddress: false,
            customFields: {},
        },
        values: address ? setValuesForUpdate?.(address) : undefined,
    });

    return (
        <Form {...form}>
            <form
                onSubmit={e => {
                    e.stopPropagation();
                    onSubmit && form.handleSubmit(onSubmit)(e);
                }}
                className="space-y-4"
            >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Full Name */}
                    <FormFieldWrapper
                        control={form.control}
                        name="fullName"
                        label={<Trans>Full Name</Trans>}
                        render={({ field }) => (
                            <Input placeholder={t`John Doe`} {...field} value={field.value || ''} />
                        )}
                    />

                    {/* Company */}
                    <FormFieldWrapper
                        control={form.control}
                        name="company"
                        label={<Trans>Company</Trans>}
                        render={({ field }) => (
                            <Input placeholder={t`Company (optional)`} {...field} value={field.value || ''} />
                        )}
                    />

                    {/* Street Line 1 */}
                    <FormFieldWrapper
                        control={form.control}
                        name="streetLine1"
                        label={<Trans>Street Address</Trans>}
                        render={({ field }) => (
                            <Input
                                dir="auto"
                                className="rtl:text-right"
                                placeholder={t`123 Main St`}
                                {...field}
                                value={field.value || ''}
                            />
                        )}
                    />

                    {/* Street Line 2 */}
                    <FormFieldWrapper
                        control={form.control}
                        name="streetLine2"
                        label={<Trans>Apartment, suite, etc.</Trans>}
                        render={({ field }) => (
                            <Input
                                dir="auto"
                                className="rtl:text-right"
                                placeholder={t`Apt 4B (optional)`}
                                {...field}
                                value={field.value || ''}
                            />
                        )}
                    />

                    {/* City */}
                    <FormFieldWrapper
                        control={form.control}
                        name="city"
                        label={<Trans>City</Trans>}
                        render={({ field }) => (
                            <Input placeholder={t`City`} {...field} value={field.value || ''} />
                        )}
                    />

                    {/* Province/State */}
                    <FormFieldWrapper
                        control={form.control}
                        name="province"
                        label={<Trans>State/Province</Trans>}
                        render={({ field }) => (
                            <Input
                                placeholder={t`State/Province (optional)`}
                                {...field}
                                value={field.value || ''}
                            />
                        )}
                    />

                    {/* Postal Code */}
                    <FormFieldWrapper
                        control={form.control}
                        name="postalCode"
                        label={<Trans>Postal Code</Trans>}
                        render={({ field }) => (
                            <Input
                                dir={field.value ? 'ltr' : undefined}
                                className="text-left rtl:text-right"
                                placeholder={t`Postal Code (optional)`}
                                {...field}
                                value={field.value || ''}
                            />
                        )}
                    />

                    {/* Country */}
                    <FormFieldWrapper
                        control={form.control}
                        name="countryCode"
                        label={<Trans>Country</Trans>}
                        renderFormControl={false}
                        render={({ field }) => (
                            <AddressCountrySelect value={field.value} onChange={field.onChange} />
                        )}
                    />

                    {/* Phone Number */}
                    <FormFieldWrapper
                        control={form.control}
                        name="phoneNumber"
                        label={<Trans>Phone Number</Trans>}
                        render={({ field }) => (
                            <Input
                                type="tel"
                                dir="ltr"
                                className="text-left rtl:text-right"
                                placeholder={t`Phone (optional)`}
                                {...field}
                                value={field.value || ''}
                            />
                        )}
                    />
                </div>

                {/* Custom Fields */}
                <CustomFieldsForm entityType="Address" control={form.control} />
                {/* Default Address Checkboxes */}
                {!hideDefaultAddressFlags && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                        <Controller
                            control={form.control}
                            name="defaultShippingAddress"
                            render={({ field }) => (
                                <div className="flex flex-row items-start space-x-3">
                                    <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                                    <div className="space-y-1 leading-none">
                                        <FieldLabel>
                                            <Trans>Default Shipping Address</Trans>
                                        </FieldLabel>
                                        <FieldDescription>
                                            <Trans>Use as the default shipping address</Trans>
                                        </FieldDescription>
                                    </div>
                                </div>
                            )}
                        />

                        <Controller
                            control={form.control}
                            name="defaultBillingAddress"
                            render={({ field }) => (
                                <div className="flex flex-row items-start space-x-3">
                                    <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                                    <div className="space-y-1 leading-none">
                                        <FieldLabel>
                                            <Trans>Default Billing Address</Trans>
                                        </FieldLabel>
                                        <FieldDescription>
                                            <Trans>Use as the default billing address</Trans>
                                        </FieldDescription>
                                    </div>
                                </div>
                            )}
                        />
                    </div>
                )}

                {/* Form Actions */}
                <div className="flex justify-end gap-2 pt-4">
                    {onCancel && (
                        <Button type="button" variant="outline" onClick={onCancel}>
                            <Trans>Cancel</Trans>
                        </Button>
                    )}
                    <Button type="submit">{submitLabel ?? <Trans>Save Address</Trans>}</Button>
                </div>
            </form>
        </Form>
    );
}

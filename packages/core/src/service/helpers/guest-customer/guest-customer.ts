import { CreateCustomerInput } from '@vendure/common/lib/generated-shop-types';
import { ID } from '@vendure/common/lib/shared-types';

import { normalizeEmailAddress } from '../../../common/utils';
import { CustomFieldConfig } from '../../../config/custom-field/custom-field-types';
import { Customer } from '../../../entity/customer/customer.entity';
import { Order } from '../../../entity/order/order.entity';

/**
 * The key of the {@link SettingsStoreEntry} which holds the details entered in a guest checkout. Its
 * scope is the id of the Order.
 *
 * The details are not a column on `Order`, because v3 patch releases do not require a database
 * migration. The key is not registered as a settings field, so the Admin API does not expose it.
 */
export const GUEST_CUSTOMER_DETAILS_KEY = 'vendure.guestCustomerDetails';

/** The customer details entered in a guest checkout. */
export interface GuestCustomerDetails {
    /** The Customer of the Order when the details were entered. They do not apply to another one. */
    customerId: ID;
    emailAddress: string;
    title?: string | null;
    firstName: string;
    lastName: string;
    phoneNumber?: string | null;
    customFields?: Record<string, any>;
}

/**
 * The Customer which the Shop API returns to an anonymous session. It has the id of the Customer of
 * the Order and the details entered in that checkout, so nothing may be loaded by its id.
 */
export class GuestCustomer extends Customer {}

/**
 * Returns the details to store for the Order. The input adds to the previous details if it has the
 * same Customer and email address.
 */
export function mergeGuestCustomerDetails(
    previous: GuestCustomerDetails | null | undefined,
    customerId: ID,
    input: CreateCustomerInput & { customFields?: Record<string, any> | null },
    customFieldConfig: CustomFieldConfig[],
): GuestCustomerDetails {
    const emailAddress = normalizeEmailAddress(input.emailAddress);
    const base = previous?.emailAddress === emailAddress ? previous : undefined;
    const customFields = { ...base?.customFields };
    for (const field of customFieldConfig.filter(isStoredCustomField)) {
        const value = input.customFields?.[field.name];
        if (value !== undefined) {
            customFields[field.name] = value;
        }
    }
    return {
        customerId,
        emailAddress,
        title: input.title === undefined ? base?.title : input.title,
        firstName: input.firstName,
        lastName: input.lastName,
        phoneNumber: input.phoneNumber === undefined ? base?.phoneNumber : input.phoneNumber,
        customFields,
    };
}

export function createGuestCustomer(
    order: Order,
    details: GuestCustomerDetails,
    customFieldConfig: CustomFieldConfig[],
): GuestCustomer {
    const { customerId, ...enteredDetails } = details;
    const customFields: Record<string, any> = {};
    for (const field of customFieldConfig.filter(isStoredCustomField)) {
        customFields[field.name] = details.customFields?.[field.name] ?? null;
    }
    return new GuestCustomer({
        ...enteredDetails,
        id: customerId,
        // The dates of the Customer are not part of this checkout
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        customFields,
    });
}

function isStoredCustomField(field: CustomFieldConfig): boolean {
    return (
        field.type !== 'relation' &&
        field.public !== false &&
        field.internal !== true &&
        field.readonly !== true &&
        field.secret !== true
    );
}

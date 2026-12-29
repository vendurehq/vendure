import { CreateCustomerInput } from '@vendure/common/lib/generated-shop-types';

import { normalizeEmailAddress } from '../../../common/utils';
import { CustomFieldConfig } from '../../../config/custom-field/custom-field-types';
import { Customer } from '../../../entity/customer/customer.entity';
import { GuestCustomerDetails, Order } from '../../../entity/order/order.entity';

/**
 * @description
 * The Customer which the Shop API returns for an Order placed as a guest. It has the id of the
 * Customer of the Order and the details entered in that checkout, so nothing may be loaded by its id.
 *
 * A resolver on the `Customer` type of the Shop API recognizes it with `instanceof GuestCustomer`.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export class GuestCustomer extends Customer {}

/**
 * Returns the details to store on the Order. The input adds to the previous details if it has the
 * same email address.
 */
export function mergeGuestCustomerDetails(
    previous: GuestCustomerDetails | null | undefined,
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
    // Every field has a value, so that the Store-scoped ones are not loaded by the Customer id
    const customFields: Record<string, any> = {};
    for (const field of customFieldConfig) {
        if (field.type === 'relation') {
            if (!field.list) {
                customFields[`${field.name}Id`] = null;
            }
            continue;
        }
        const value = isStoredCustomField(field) ? details.customFields?.[field.name] : undefined;
        customFields[field.name] = value ?? null;
    }
    return new GuestCustomer({
        ...details,
        id: order.customer?.id ?? order.customerId,
        // The dates of the Customer are not part of this checkout
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        customFields,
    });
}

/** A secret field is encrypted in its own column, so its value is not copied to the Order. */
function isStoredCustomField(field: CustomFieldConfig): boolean {
    return (
        field.type !== 'relation' &&
        field.public !== false &&
        field.internal !== true &&
        field.readonly !== true &&
        field.secret !== true
    );
}

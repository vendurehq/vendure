/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { ID } from '@vendure/common/lib/shared-types';
import { PaymentMethodHandler } from '@vendure/core';
import { SimpleGraphQLClient } from '@vendure/testing';

import { ResultOf } from '../graphql/graphql-shop';
import {
    addItemDocument,
    addPaymentDocument,
    getEligibleShippingMethodsDocument,
    setCustomerResultDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    transitionToStateDocument,
} from '../graphql/shop-definitions';

export async function proceedToArrangingPayment(
    shopClient: SimpleGraphQLClient,
    shippingMethodIdx = 1,
): Promise<ID> {
    const result = await checkOutActiveOrder(shopClient, shippingMethodIdx);
    return (result as Extract<typeof result, { id: string }>).id;
}

/** Returns the result of the transition to ArrangingPayment, which can be an ErrorResult. */
async function checkOutActiveOrder(shopClient: SimpleGraphQLClient, shippingMethodIdx: number) {
    await shopClient.query(setShippingAddressDocument, {
        input: {
            fullName: 'name',
            streetLine1: '12 the street',
            city: 'foo',
            postalCode: '123456',
            countryCode: 'US',
        },
    });

    const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);

    await shopClient.query(setShippingMethodDocument, {
        shippingMethods: [{ shippingMethodId: eligibleShippingMethods[shippingMethodIdx].id }],
    });

    const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
        state: 'ArrangingPayment',
    });

    return transitionOrderToState;
}

export async function addPaymentToOrder(
    shopClient: SimpleGraphQLClient,
    handler: PaymentMethodHandler,
): Promise<
    Extract<NonNullable<ResultOf<typeof addPaymentDocument>['addPaymentToOrder']>, { __typename?: 'Order' }>
> {
    const result = await shopClient.query(addPaymentDocument, {
        input: {
            method: handler.code,
            metadata: {
                baz: 'quux',
            },
        },
    });
    return result.addPaymentToOrder as any;
}

/**
 * Takes the Order of a new guest to ArrangingPayment, in the client's current SalesChannel, and
 * returns its id. Throws if a step is refused, so use it only where the Order is not under test.
 */
export async function startGuestOrder(
    shopClient: SimpleGraphQLClient,
    productVariantId: string,
    quantity: number,
): Promise<string> {
    await shopClient.asAnonymousUser();
    const { addItemToOrder } = await shopClient.query(addItemDocument, { productVariantId, quantity });
    if (!('lines' in addItemToOrder)) {
        throw new Error(`addItemToOrder failed: ${JSON.stringify(addItemToOrder)}`);
    }
    await shopClient.query(setCustomerResultDocument, {
        input: { emailAddress: 'guest@test.com', firstName: 'Test', lastName: 'Guest' },
    });
    const result = await checkOutActiveOrder(shopClient, 0);
    if (!result || !('id' in result)) {
        throw new Error(`The transition to ArrangingPayment failed: ${JSON.stringify(result)}`);
    }
    return result.id;
}

/**
 * Pays for the client's active Order with a handler which settles the payment at once, and returns
 * the Order's id. Throws if the Order is not settled by it.
 */
export async function settleActiveOrder(
    shopClient: SimpleGraphQLClient,
    handler: PaymentMethodHandler,
): Promise<string> {
    const order = await addPaymentToOrder(shopClient, handler);
    if (order.state !== 'PaymentSettled') {
        throw new Error(`addPaymentToOrder failed: ${JSON.stringify(order)}`);
    }
    return order.id;
}

/** Places and pays for the Order of a new guest: `startGuestOrder()`, then `settleActiveOrder()`. */
export async function placeGuestOrder(
    shopClient: SimpleGraphQLClient,
    handler: PaymentMethodHandler,
    productVariantId: string,
    quantity: number,
): Promise<string> {
    await startGuestOrder(shopClient, productVariantId, quantity);
    return settleActiveOrder(shopClient, handler);
}

/**
 * Sorts an array of entities by the id key. Useful for compensating for the fact that different DBs
 * return arrays in different orders.
 */
export function sortById<T extends { id: string | number }>(a: T, b: T): 1 | -1 {
    return a.id < b.id ? -1 : 1;
}

import { ID } from '@vendure/common/lib/shared-types';
import {
    Customer,
    CustomerService,
    Fulfillment,
    FulfillmentState,
    isGraphQlErrorResult,
    Logger,
    manualFulfillmentHandler,
    Order,
    OrderService,
    RequestContext,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';

import { ScenarioContext } from '../types';

export async function createNamedCustomer(
    scenario: ScenarioContext,
    storeId: ID,
    input: {
        firstName: string;
        lastName: string;
        emailAddress: string;
        password?: string;
        countryCode?: string;
        city?: string;
    },
): Promise<Customer> {
    const customerService = scenario.app.get(CustomerService);
    const storeCtx = await scenario.createAdminCtx({ storeId });
    const customer = await customerService.create(
        storeCtx,
        {
            firstName: input.firstName,
            lastName: input.lastName,
            emailAddress: input.emailAddress,
        },
        input.password ?? 'test',
    );
    if (isGraphQlErrorResult(customer)) {
        throw new Error(`Failed to create customer ${input.emailAddress}: ${customer.message}`);
    }
    await customerService.createAddress(storeCtx, customer.id, {
        fullName: `${input.firstName} ${input.lastName}`,
        streetLine1: '100 Market Street',
        city: input.city ?? 'Berlin',
        postalCode: '10115',
        countryCode: input.countryCode ?? 'DE',
        defaultShippingAddress: true,
        defaultBillingAddress: true,
    });
    return customer;
}

export async function placeScenarioOrder(
    scenario: ScenarioContext,
    input: {
        salesChannelToken: string;
        marketCode?: string;
        customer: Customer;
        countryCode: string;
        lines: Array<{ productVariantId: ID; quantity: number; sellerId?: ID }>;
        paymentMethodCode: string;
        /** Leave open in AddingItems instead of settling payment */
        leaveAsCart?: boolean;
        /** Explicitly settle payment after addPaymentToOrder (needed when automaticSettle is false) */
        settlePayment?: boolean;
        /** Select shipping method IDs explicitly (defaults to all eligible methods) */
        shippingMethodIds?: ID[];
        /** Optional coupon codes to apply before shipping/payment */
        couponCodes?: string[];
    },
): Promise<Order> {
    const requestContextService = scenario.app.get(RequestContextService);
    const orderService = scenario.app.get(OrderService);
    const connection = scenario.app.get(TransactionalConnection);

    const customerWithUser = await connection.getRepository(scenario.globalCtx, Customer).findOneOrFail({
        where: { id: input.customer.id },
        relations: { user: true },
    });
    const customerUser = customerWithUser.user;
    if (!customerUser) {
        throw new Error(`Customer ${input.customer.emailAddress} has no user`);
    }

    const shopCtx = await requestContextService.create({
        apiType: 'shop',
        salesChannelToken: input.salesChannelToken,
        marketCode: input.marketCode,
        user: customerUser,
        ctx: scenario.globalCtx,
    });

    const placedOrder = await connection.withTransaction(shopCtx, async txCtx => {
        const order = await orderService.create(txCtx, customerUser.id);
        if (!order.customer) {
            const addCustRes = await orderService.addCustomerToOrder(txCtx, order.id, input.customer);
            if (isGraphQlErrorResult(addCustRes)) {
                throw new Error(`addCustomerToOrder failed: ${addCustRes.message}`);
            }
        }

        for (const line of input.lines) {
            const res = await orderService.addItemToOrder(
                txCtx,
                order.id,
                line.productVariantId,
                line.quantity,
                undefined,
                undefined,
                line.sellerId != null ? { sellerId: line.sellerId } : undefined,
            );
            if (isGraphQlErrorResult(res)) {
                throw new Error(`addItemToOrder failed: ${res.message}`);
            }
        }

        await orderService.setShippingAddress(txCtx, order.id, {
            fullName: `${customerWithUser.firstName} ${customerWithUser.lastName}`,
            streetLine1: '100 Market Street',
            city: 'Sample City',
            postalCode: '10115',
            countryCode: input.countryCode,
        });

        for (const couponCode of input.couponCodes ?? []) {
            const couponRes = await orderService.applyCouponCode(txCtx, order.id, couponCode);
            if (isGraphQlErrorResult(couponRes)) {
                throw new Error(`applyCouponCode(${couponCode}) failed: ${couponRes.message}`);
            }
        }

        if (input.leaveAsCart) {
            return (await orderService.findOne(txCtx, order.id)) ?? order;
        }

        const eligibleShipping = await orderService.getEligibleShippingMethods(txCtx, order.id);
        if (!eligibleShipping.length) {
            throw new Error(
                `No eligible shipping methods for order ${order.code} in ${input.marketCode ?? 'default'}`,
            );
        }
        const chosenShippingIds = input.shippingMethodIds ?? [eligibleShipping[0].id];
        const shipRes = await orderService.setShippingMethod(txCtx, order.id, chosenShippingIds);
        if (isGraphQlErrorResult(shipRes)) {
            throw new Error(`setShippingMethod failed: ${shipRes.message}`);
        }

        const transitionRes = await orderService.transitionToState(txCtx, order.id, 'ArrangingPayment');
        if (isGraphQlErrorResult(transitionRes)) {
            const detail =
                'transitionError' in transitionRes
                    ? `${transitionRes.message} (${String(transitionRes.transitionError)})`
                    : JSON.stringify(transitionRes);
            throw new Error(`transitionToState(ArrangingPayment) failed: ${detail}`);
        }

        const payRes = await orderService.addPaymentToOrder(txCtx, order.id, {
            method: input.paymentMethodCode,
            metadata: {},
        });
        if (isGraphQlErrorResult(payRes)) {
            Logger.error(`addPaymentToOrder failed: ${payRes.message}`);
            throw new Error(`addPaymentToOrder failed: ${payRes.message}`);
        }

        return payRes;
    });

    if (input.settlePayment && !input.leaveAsCart && placedOrder.state === 'PaymentAuthorized') {
        const adminCtx = await scenario.createAdminCtx({
            storeId: placedOrder.storeId,
            marketCode: input.marketCode,
        });
        const withPayments = await orderService.findOne(adminCtx, placedOrder.id, ['payments']);
        const payment = withPayments?.payments?.[0];
        if (payment && payment.state === 'Authorized') {
            await connection.withTransaction(adminCtx, txCtx =>
                orderService.settlePayment(txCtx, payment.id),
            );
        }
        return (await orderService.findOne(adminCtx, placedOrder.id, ['lines', 'payments'])) ?? placedOrder;
    }

    return placedOrder;
}

export async function fulfillOrderLines(
    scenario: ScenarioContext,
    adminCtx: RequestContext,
    orderId: ID,
    options: {
        lines?: Array<{ orderLineId: ID; quantity: number }>;
        targetState?: FulfillmentState;
        trackingCode?: string;
    } = {},
): Promise<Fulfillment> {
    const orderService = scenario.app.get(OrderService);
    const connection = scenario.app.get(TransactionalConnection);

    const order = await orderService.findOne(adminCtx, orderId, ['lines']);
    if (!order) {
        throw new Error(`Order ${String(orderId)} not found for fulfillment`);
    }
    const selection =
        options.lines ??
        order.lines.map(l => ({
            orderLineId: l.id,
            quantity: l.quantity,
        }));

    return connection.withTransaction(adminCtx, async txCtx => {
        const res = await orderService.createFulfillment(txCtx, {
            lines: selection,
            handler: {
                code: manualFulfillmentHandler.code,
                arguments: [
                    { name: 'method', value: 'Standard Carrier' },
                    { name: 'trackingCode', value: options.trackingCode ?? `TRK-${order.code}` },
                ],
            },
        });
        if (isGraphQlErrorResult(res)) {
            throw new Error(`createFulfillment failed: ${res.message}`);
        }
        if (options.targetState && options.targetState !== 'Pending') {
            const transition = await orderService.transitionFulfillmentToState(
                txCtx,
                res.id,
                options.targetState,
            );
            if (isGraphQlErrorResult(transition)) {
                throw new Error(`transitionFulfillmentToState failed: ${transition.message}`);
            }
            return transition;
        }
        return res;
    });
}

export async function createDraftScenarioOrder(
    scenario: ScenarioContext,
    input: {
        storeId: ID;
        marketCode?: string;
        customer: Customer;
        countryCode: string;
        lines: Array<{ productVariantId: ID; quantity: number; sellerId?: ID }>;
    },
): Promise<Order> {
    const orderService = scenario.app.get(OrderService);
    const connection = scenario.app.get(TransactionalConnection);
    const adminCtx = await scenario.createAdminCtx({
        storeId: input.storeId,
        marketCode: input.marketCode,
    });

    return connection.withTransaction(adminCtx, async txCtx => {
        const draft = await orderService.createDraft(txCtx);
        const withCustomer = await orderService.addCustomerToOrder(txCtx, draft.id, input.customer);
        if (isGraphQlErrorResult(withCustomer)) {
            throw new Error(`createDraft addCustomerToOrder failed: ${withCustomer.message}`);
        }
        for (const line of input.lines) {
            const added = await orderService.addItemToOrder(
                txCtx,
                draft.id,
                line.productVariantId,
                line.quantity,
                undefined,
                undefined,
                line.sellerId != null ? { sellerId: line.sellerId } : undefined,
            );
            if (isGraphQlErrorResult(added)) {
                throw new Error(`createDraft addItemToOrder failed: ${added.message}`);
            }
        }
        await orderService.setShippingAddress(txCtx, draft.id, {
            fullName: `${input.customer.firstName} ${input.customer.lastName}`,
            streetLine1: '100 Market Street',
            city: 'Sample City',
            postalCode: '10115',
            countryCode: input.countryCode,
        });
        return (await orderService.findOne(txCtx, draft.id, ['lines', 'lineGroups'])) ?? draft;
    });
}

import {
    assetFragment,
    configurableOperationDefFragment,
    errorResultFragment,
} from '@/vdb/graphql/fragments.js';
import { graphql } from '@/vdb/graphql/graphql.js';

import { addressFragment } from '../_customers/customers.graphql.js';

export const orderListDocument = graphql(`
    query GetOrders($options: OrderListOptions) {
        orders(options: $options) {
            items {
                id
                createdAt
                updatedAt
                type
                code
                state
                customer {
                    id
                    firstName
                    lastName
                    emailAddress
                }
                orderPlacedAt
                total
                totalWithTax
                currencyCode
                storeId
                store {
                    id
                    code
                }
                market {
                    id
                    code
                }
                salesChannelId
                sellerId
                seller {
                    id
                    name
                }
                shippingLines {
                    shippingMethod {
                        name
                    }
                    shippingOptionName
                }
            }
            totalItems
        }
    }
`);

export const discountFragment = graphql(`
    fragment Discount on Discount {
        adjustmentSource
        amount
        amountWithTax
        description
        type
    }
`);

export const chargeFragment = graphql(`
    fragment Charge on Charge {
        description
        amountWithTax
    }
`);

export const paymentFragment = graphql(`
    fragment Payment on Payment {
        id
        createdAt
        transactionId
        amount
        method
        state
        metadata
    }
`);

export const orderAddressFragment = graphql(`
    fragment OrderAddress on OrderAddress {
        fullName
        company
        streetLine1
        streetLine2
        city
        province
        postalCode
        country
        countryCode
        phoneNumber
    }
`);

export const fulfillmentFragment = graphql(`
    fragment Fulfillment on Fulfillment {
        id
        state
        nextStates
        createdAt
        updatedAt
        method
        lines {
            orderLineId
            quantity
        }
        trackingCode
        customFields
    }
`);

export const paymentWithRefundsFragment = graphql(`
    fragment PaymentWithRefunds on Payment {
        id
        createdAt
        transactionId
        amount
        method
        state
        nextStates
        errorMessage
        metadata
        refunds {
            id
            createdAt
            state
            items
            adjustment
            total
            paymentId
            reason
            transactionId
            method
            destination
            metadata
            lines {
                orderLineId
                quantity
            }
        }
    }
`);

export const orderLineFragment = graphql(
    `
        fragment OrderLine on OrderLine {
            id
            createdAt
            updatedAt
            featuredAsset {
                ...Asset
            }
            productVariant {
                id
                name
                sku
                trackInventory
                tracksInventory
                stockOnHand
                product {
                    id
                    owner {
                        sellerId
                    }
                }
            }
            discounts {
                ...Discount
            }
            fulfillmentLines {
                fulfillmentId
                quantity
            }
            unitPrice
            unitPriceWithTax
            proratedUnitPrice
            proratedUnitPriceWithTax
            quantity
            orderPlacedQuantity
            linePrice
            lineTax
            linePriceWithTax
            discountedLinePrice
            discountedLinePriceWithTax
            charges {
                ...Charge
            }
            group {
                id
            }
            groupQuantity
            sellerId
        }
    `,
    [assetFragment, discountFragment, chargeFragment],
);

export const orderLineGroupFragment = graphql(
    `
        fragment OrderLineGroup on OrderLineGroup {
            id
            name
            sku
            quantity
            featuredAsset {
                ...Asset
            }
            productVariant {
                id
            }
            unitPrice
            unitPriceWithTax
            linePrice
            linePriceWithTax
            discountedLinePrice
            discountedLinePriceWithTax
        }
    `,
    [assetFragment],
);

export const orderDetailFragment = graphql(
    `
        fragment OrderDetail on Order {
            id
            createdAt
            updatedAt
            type
            aggregateOrder {
                id
                code
            }
            sellerOrders {
                id
                code
                seller {
                    id
                    name
                }
                shippingLines {
                    discountedPriceWithTax
                    shippingMethod {
                        id
                    }
                }
                payments {
                    id
                    state
                }
            }
            sellerId
            seller {
                id
                name
            }
            storeId
            market {
                id
                code
            }
            code
            state
            nextStates
            active
            couponCodes
            customer {
                id
                firstName
                lastName
                emailAddress
            }
            lines {
                ...OrderLine
            }
            lineGroups {
                ...OrderLineGroup
            }
            surcharges {
                id
                sku
                description
                price
                priceWithTax
                taxRate
            }
            discounts {
                ...Discount
            }
            promotions {
                id
                couponCode
                name
            }
            subTotal
            subTotalWithTax
            surchargeTotal
            surchargeTotalWithTax
            total
            totalWithTax
            currencyCode
            shipping
            shippingWithTax
            pricingStatus
            pricingProblems {
                code
                message
                orderLineId
                shippingLineId
            }
            shippingLines {
                id
                discountedPriceWithTax
                shippingMethod {
                    id
                    code
                    name
                    fulfillmentHandlerCode
                    description
                }
                shippingOptionCode
                shippingOptionName
            }
            taxSummary {
                description
                taxBase
                taxRate
                taxTotal
            }
            shippingAddress {
                ...OrderAddress
            }
            billingAddress {
                ...OrderAddress
            }
            payments {
                ...PaymentWithRefunds
            }
            fulfillments {
                ...Fulfillment
            }
            modifications {
                id
                createdAt
                isSettled
                priceChange
                note
                payment {
                    id
                    amount
                }
                lines {
                    orderLineId
                    quantity
                }
                refund {
                    id
                    paymentId
                    total
                }
                surcharges {
                    id
                }
            }
            customFields
        }
    `,
    [
        discountFragment,
        chargeFragment,
        orderAddressFragment,
        fulfillmentFragment,
        orderLineFragment,
        orderLineGroupFragment,
        paymentWithRefundsFragment,
    ],
);

export const orderDetailDocument = graphql(
    `
        query GetOrder($id: ID!) {
            order(id: $id) {
                ...OrderDetail
            }
        }
    `,
    [orderDetailFragment],
);

/**
 * What the loader of an order's page reads before the page: the order's state, for the page which
 * shows that state, and its Store and Market, which the page works in.
 */
export const orderScopeDocument = graphql(`
    query GetOrderScope($id: ID!) {
        order(id: $id) {
            id
            code
            state
            storeId
            market {
                code
            }
            aggregateOrder {
                id
                code
            }
        }
    }
`);

export const orderHistoryDocument = graphql(`
    query GetOrderHistory($id: ID!, $options: HistoryEntryListOptions) {
        order(id: $id) {
            id
            createdAt
            updatedAt
            code
            currencyCode
            customer {
                firstName
                lastName
                emailAddress
            }
            lines {
                id
                productVariant {
                    id
                    name
                }
                group {
                    id
                    name
                }
            }
            history(options: $options) {
                totalItems
                items {
                    id
                    type
                    createdAt
                    isPublic
                    administrator {
                        id
                        firstName
                        lastName
                    }
                    data
                }
            }
        }
    }
`);

export const createDraftOrderDocument = graphql(`
    mutation CreateDraftOrder {
        createDraftOrder {
            id
            storeId
        }
    }
`);

/** The code of a SalesChannel, which names it in the order list */
export const orderSalesChannelDocument = graphql(`
    query GetOrderSalesChannel($id: ID!) {
        salesChannel(id: $id) {
            id
            code
        }
    }
`);

export const deleteDraftOrderDocument = graphql(`
    mutation DeleteDraftOrder($orderId: ID!) {
        deleteDraftOrder(orderId: $orderId) {
            result
            message
        }
    }
`);

export const addItemToDraftOrderDocument = graphql(
    `
        mutation AddItemToDraftOrder($orderId: ID!, $input: AddItemToDraftOrderInput!) {
            addItemToDraftOrder(orderId: $orderId, input: $input) {
                __typename
                ... on Order {
                    id
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const adjustDraftOrderLineDocument = graphql(
    `
        mutation AdjustDraftOrderLine($orderId: ID!, $input: AdjustDraftOrderLineInput!) {
            adjustDraftOrderLine(orderId: $orderId, input: $input) {
                __typename
                ... on Order {
                    id
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const adjustDraftOrderLineGroupDocument = graphql(
    `
        mutation AdjustDraftOrderLineGroup($orderId: ID!, $input: OrderLineGroupInput!) {
            adjustDraftOrderLineGroup(orderId: $orderId, input: $input) {
                __typename
                ... on Order {
                    id
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const removeDraftOrderLineDocument = graphql(
    `
        mutation RemoveDraftOrderLine($orderId: ID!, $orderLineId: ID!) {
            removeDraftOrderLine(orderId: $orderId, orderLineId: $orderLineId) {
                __typename
                ... on Order {
                    id
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const setCustomerForDraftOrderDocument = graphql(
    `
        mutation SetCustomerForDraftOrder($orderId: ID!, $customerId: ID, $input: CreateCustomerInput) {
            setCustomerForDraftOrder(orderId: $orderId, customerId: $customerId, input: $input) {
                __typename
                ... on Order {
                    id
                    customer {
                        id
                    }
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const getCustomerAddressesDocument = graphql(
    `
        query GetCustomerAddresses($customerId: ID!) {
            customer(id: $customerId) {
                id
                addresses {
                    ...Address
                }
            }
        }
    `,
    [addressFragment],
);

export const setShippingAddressForDraftOrderDocument = graphql(`
    mutation SetDraftOrderShippingAddress($orderId: ID!, $input: CreateAddressInput!) {
        setDraftOrderShippingAddress(orderId: $orderId, input: $input) {
            id
        }
    }
`);

export const setBillingAddressForDraftOrderDocument = graphql(`
    mutation SetDraftOrderBillingAddress($orderId: ID!, $input: CreateAddressInput!) {
        setDraftOrderBillingAddress(orderId: $orderId, input: $input) {
            id
        }
    }
`);

export const unsetShippingAddressForDraftOrderDocument = graphql(`
    mutation UnsetDraftOrderShippingAddress($orderId: ID!) {
        unsetDraftOrderShippingAddress(orderId: $orderId) {
            id
        }
    }
`);

export const unsetBillingAddressForDraftOrderDocument = graphql(`
    mutation UnsetDraftOrderBillingAddress($orderId: ID!) {
        unsetDraftOrderBillingAddress(orderId: $orderId) {
            id
        }
    }
`);

export const applyCouponCodeToDraftOrderDocument = graphql(
    `
        mutation ApplyCouponCodeToDraftOrder($orderId: ID!, $couponCode: String!) {
            applyCouponCodeToDraftOrder(orderId: $orderId, couponCode: $couponCode) {
                __typename
                ... on Order {
                    id
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const removeCouponCodeFromDraftOrderDocument = graphql(`
    mutation RemoveCouponCodeFromDraftOrder($orderId: ID!, $couponCode: String!) {
        removeCouponCodeFromDraftOrder(orderId: $orderId, couponCode: $couponCode) {
            id
        }
    }
`);

export const draftOrderEligibleShippingMethodsDocument = graphql(`
    query DraftOrderEligibleShippingMethods($orderId: ID!) {
        eligibleShippingMethodsForDraftOrder(orderId: $orderId) {
            id
            name
            code
            description
            price
            priceWithTax
            metadata
            options {
                code
                name
                price
                priceWithTax
            }
        }
    }
`);

export const setDraftOrderShippingMethodDocument = graphql(
    `
        mutation SetDraftOrderShippingMethod(
            $orderId: ID!
            $shippingMethods: [ShippingMethodSelectionInput!]!
        ) {
            setDraftOrderShippingMethod(orderId: $orderId, shippingMethods: $shippingMethods) {
                __typename
                ... on Order {
                    id
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const setDraftOrderCustomFieldsDocument = graphql(`
    mutation SetDraftOrderCustomFields($orderId: ID!, $input: UpdateOrderInput!) {
        setDraftOrderCustomFields(orderId: $orderId, input: $input) {
            id
        }
    }
`);

export const transitionOrderToStateDocument = graphql(
    `
        mutation TransitionOrderToState($id: ID!, $state: String!) {
            transitionOrderToState(id: $id, state: $state) {
                __typename
                ... on Order {
                    id
                }
                ...ErrorResult
                ... on OrderStateTransitionError {
                    transitionError
                }
                ... on OrderLinesNotPurchasableError {
                    lines {
                        orderLineId
                        productVariantId
                        reason
                    }
                }
            }
        }
    `,
    [errorResultFragment],
);

export const paymentMethodsDocument = graphql(`
    query GetPaymentMethods($options: PaymentMethodListOptions!) {
        paymentMethods(options: $options) {
            items {
                id
                createdAt
                updatedAt
                name
                code
                description
                enabled
            }
            totalItems
        }
    }
`);

export const addManualPaymentToOrderDocument = graphql(
    `
        mutation AddManualPaymentToOrder($input: ManualPaymentInput!) {
            addManualPaymentToOrder(input: $input) {
                __typename
                ... on Order {
                    id
                    state
                    payments {
                        id
                        amount
                        method
                        state
                    }
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const fulfillmentHandlersDocument = graphql(
    `
        query GetFulfillmentHandlers {
            fulfillmentHandlers {
                ...ConfigurableOperationDef
            }
        }
    `,
    [configurableOperationDefFragment],
);

export const fulfillOrderDocument = graphql(
    `
        mutation FulfillOrder($input: FulfillOrderInput!) {
            addFulfillmentToOrder(input: $input) {
                __typename
                ... on Fulfillment {
                    id
                    state
                    method
                    trackingCode
                    lines {
                        orderLineId
                        quantity
                    }
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const transitionFulfillmentToStateDocument = graphql(
    `
        mutation TransitionFulfillmentToState($id: ID!, $state: String!) {
            transitionFulfillmentToState(id: $id, state: $state) {
                __typename
                ... on Fulfillment {
                    id
                    state
                    nextStates
                    method
                    trackingCode
                    lines {
                        orderLineId
                        quantity
                    }
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const couponCodeSelectorPromotionListDocument = graphql(`
    query CouponCodeSelectorPromotionList($options: PromotionListOptions) {
        promotions(options: $options) {
            items {
                id
                name
                couponCode
            }
            totalItems
        }
    }
`);

export const modifyOrderDocument = graphql(
    `
        mutation ModifyOrder($input: ModifyOrderInput!) {
            modifyOrder(input: $input) {
                __typename
                ...ErrorResult
                ... on OrderPricingEstimateError {
                    problems {
                        code
                        message
                        orderLineId
                        shippingLineId
                    }
                }
                ... on Order {
                    lines {
                        productVariant {
                            featuredAsset {
                                id
                                preview
                            }
                            product {
                                featuredAsset {
                                    id
                                    preview
                                }
                            }
                        }
                    }
                }
                ...OrderDetail
            }
        }
    `,
    [orderDetailFragment, errorResultFragment],
);

export const settlePaymentDocument = graphql(
    `
        mutation SettlePayment($id: ID!) {
            settlePayment(id: $id) {
                __typename
                ... on Payment {
                    id
                    state
                    amount
                    method
                    metadata
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const transitionPaymentToStateDocument = graphql(
    `
        mutation TransitionPaymentToState($id: ID!, $state: String!) {
            transitionPaymentToState(id: $id, state: $state) {
                __typename
                ... on Payment {
                    id
                    state
                    amount
                    method
                    metadata
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const cancelPaymentDocument = graphql(
    `
        mutation CancelPayment($id: ID!) {
            cancelPayment(id: $id) {
                __typename
                ... on Payment {
                    id
                    state
                    amount
                    method
                    metadata
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const settleRefundDocument = graphql(
    `
        mutation SettleRefund($input: SettleRefundInput!) {
            settleRefund(input: $input) {
                __typename
                ... on Refund {
                    id
                    state
                    total
                    items
                    adjustment
                    reason
                    transactionId
                    method
                    metadata
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const refundOrderDocument = graphql(
    `
        mutation RefundOrder($input: RefundOrderInput!) {
            refundOrder(input: $input) {
                __typename
                ... on Refund {
                    id
                    state
                    total
                    reason
                    transactionId
                    method
                    destination
                    metadata
                    lines {
                        orderLineId
                        quantity
                    }
                }
                ... on RefundIncompleteError {
                    failedTargetIndex
                    failureReason
                    refunds {
                        id
                        total
                        destination
                    }
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const previewRefundLineTotalDocument = graphql(`
    query PreviewRefundLineTotal($orderId: ID!, $lines: [OrderLineInput!]!) {
        previewRefundLineTotal(orderId: $orderId, lines: $lines)
    }
`);

export const refundDestinationsDocument = graphql(`
    query RefundDestinations($orderId: ID!) {
        refundDestinations(orderId: $orderId) {
            code
            description
            availableForPaymentIds
        }
    }
`);

export const cancelOrderDocument = graphql(
    `
        mutation CancelOrder($input: CancelOrderInput!) {
            cancelOrder(input: $input) {
                __typename
                ... on Order {
                    id
                    state
                }
                ...ErrorResult
            }
        }
    `,
    [errorResultFragment],
);

export const setOrderCustomFieldsDocument = graphql(`
    mutation SetOrderCustomFields($input: UpdateOrderInput!) {
        setOrderCustomFields(input: $input) {
            id
        }
    }
`);

export const sellerOrdersDocument = graphql(`
    query GetSellerOrders($orderId: ID!) {
        order(id: $orderId) {
            id
            sellerOrders {
                id
                code
                state
                orderPlacedAt
                currencyCode
                totalWithTax
                sellerId
                seller {
                    id
                    name
                }
            }
        }
    }
`);

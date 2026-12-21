import { NotPurchasableReason as AdminNotPurchasableReason } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { LogLevel } from '../../config/logger/vendure-logger';
import { coreEntitiesMap } from '../../entity/entities';
import type { OrderLine } from '../../entity/order-line/order-line.entity';
import { I18nError } from '../../i18n/i18n-error';

/**
 * @description
 * This error should be thrown when some unexpected and exceptional case is encountered.
 *
 * @docsCategory errors
 * @docsPage Error Types
 */
export class InternalServerError extends I18nError {
    constructor(message: string, variables: { [key: string]: string | number } = {}) {
        super(message, variables, 'INTERNAL_SERVER_ERROR', LogLevel.Error);
    }
}

/**
 * @description
 * This error should be thrown when user input is not as expected.
 *
 * @docsCategory errors
 * @docsPage Error Types
 */
export class UserInputError extends I18nError {
    constructor(message: string, variables: { [key: string]: string | number } = {}) {
        super(message, variables, 'USER_INPUT_ERROR', LogLevel.Warn);
    }
}

/**
 * @description
 * The error which is thrown when an {@link EntityInterceptor} rejects a write. When code catches it
 * and carries on, the transaction throws it again when its work ends, so its writes are rolled
 * back. A rejection inside a nested `withTransaction()` only rolls back that nested transaction.
 *
 * @docsCategory errors
 * @docsPage Error Types
 * @since 4.0.0
 */
export class EntityInterceptorRejection extends UserInputError {}

/**
 * @description
 * This error should be thrown when an operation is attempted which is not allowed.
 *
 * @docsCategory errors
 * @docsPage Error Types
 */
export class IllegalOperationError extends I18nError {
    constructor(message: string, variables: { [key: string]: string | number } = {}) {
        super(message, variables, 'ILLEGAL_OPERATION', LogLevel.Warn);
    }
}

/**
 * @description
 * The reason why a ProductVariant cannot be bought, as the Admin API's `NotPurchasableReason` enum
 * gives it. The Shop API gives fewer reasons.
 *
 * @docsCategory errors
 * @docsPage Error Types
 * @since 4.0.0
 */
export type NotPurchasableReason = `${AdminNotPurchasableReason}`;

/**
 * @description
 * Whether a ProductVariant, or one offer of it, can be bought and, if not, why. The `detail` says
 * more about a `NOT_VISIBLE_TO_BUYER` reason: the {@link BuyerVisibilityStrategy} gives it, and only
 * when an explicit buyer is checked outside the Shop API.
 *
 * @docsCategory errors
 * @since 4.0.0
 */
export interface PurchasableStatus {
    isPurchasable: boolean;
    reason?: NotPurchasableReason;
    detail?: string;
}

/**
 * @description
 * This error is thrown when a ProductVariant cannot be bought while an Order is priced, for example
 * when it has no price in the Store (`PRICE_MISSING`), or when the {@link ProductVariantBuyerPriceStrategy}
 * gives no price for the buyer of an OrderLine (`NO_BUYER_PRICE`), see
 * `ProductVariantService.calculateBuyerPriceForOrder()`. A new OrderLine with no price is not added.
 * An OrderLine that is already in the Order keeps its current price.
 *
 * The mutations that add items to an Order check this before they write anything, and return a
 * `VariantNotPurchasableError` ErrorResult with the reason instead. In the Shop API the reason is
 * shortened: `UNAVAILABLE`, `PRICE_ON_REQUEST` or `OUT_OF_STOCK`. Elsewhere, it is an
 * {@link IllegalOperationError}, so the GraphQL error code is `ILLEGAL_OPERATION`.
 *
 * @docsCategory errors
 * @docsPage Error Types
 * @since 4.0.0
 */
export class UnpurchasableVariantError extends IllegalOperationError {
    constructor(
        public readonly productVariantId: ID,
        public readonly reason: NotPurchasableReason,
    ) {
        super('error.variant-not-purchasable', { productVariantId, reason });
    }
}

/**
 * @description
 * Thrown by an {@link OrderProcess} from `onTransitionStart` to refuse a transition because some
 * lines of the Order can't be bought. The default OrderProcess throws it on the transition from
 * `AddingItems` to `ArrangingPayment`, with the lines that `OrderService.checkOrderLines()` found
 * and that block the checkout. `OrderService.transitionToState()` returns it as an
 * `OrderLinesNotPurchasableError` ErrorResult that lists those lines, each with its
 * `notPurchasableReason`. The OrderProcesses' `onTransitionError` hooks are called with its message
 * first, as for a refusal by message.
 *
 * @docsCategory errors
 * @docsPage Error Types
 * @since 4.0.0
 */
export class UnpurchasableOrderLinesError extends IllegalOperationError {
    constructor(public readonly lines: OrderLine[]) {
        super('message.cannot-transition-to-payment-with-unpurchasable-lines');
    }
}

/**
 * @description
 * This error should be thrown when the user's authentication credentials do not match.
 *
 * @docsCategory errors
 * @docsPage Error Types
 */
export class UnauthorizedError extends I18nError {
    constructor() {
        super('error.unauthorized', {}, 'UNAUTHORIZED', LogLevel.Info);
    }
}

/**
 * @description
 * This error should be thrown when a user attempts to access a resource which is outside of
 * his or her privileges.
 *
 * @docsCategory errors
 * @docsPage Error Types
 */
export class ForbiddenError extends I18nError {
    constructor(logLevel: LogLevel = LogLevel.Warn) {
        super('error.forbidden', {}, 'FORBIDDEN', logLevel);
    }
}

/**
 * @description
 * This error should be thrown when an external authentication attempt presents an email
 * address which already belongs to an existing account, but the external provider has not
 * verified that the authenticating user owns that email address. Linking in this situation
 * would allow account takeover, so it is refused.
 *
 * @docsCategory errors
 * @docsPage Error Types
 * @since 3.7.0
 */
export class UnverifiedExternalEmailError extends I18nError {
    constructor() {
        super('error.unverified-external-email-conflict', {}, 'UNVERIFIED_EXTERNAL_EMAIL', LogLevel.Warn);
    }
}

/**
 * @description
 * This error should be thrown when no {@link SalesChannel} has the provided token.
 *
 * @docsCategory errors
 * @docsPage Error Types
 * @since 4.0.0
 */
export class SalesChannelNotFoundError extends I18nError {
    constructor(token: string, header: string) {
        super('error.sales-channel-not-found', { token, header }, 'SALES_CHANNEL_NOT_FOUND', LogLevel.Info);
    }
}

/**
 * @description
 * This error should be thrown when an entity cannot be found in the database, i.e. no entity of
 * the given entityName (Product, User etc.) exists with the provided id.
 *
 * @docsCategory errors
 * @docsPage Error Types
 */
export class EntityNotFoundError extends I18nError {
    constructor(entityName: keyof typeof coreEntitiesMap | string, id: ID) {
        super('error.entity-with-id-not-found', { entityName, id }, 'ENTITY_NOT_FOUND', LogLevel.Warn);
    }
}

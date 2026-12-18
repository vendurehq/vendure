import { ApolloServerPlugin, CSRFPreventionOptions } from '@apollo/server';
import { DynamicModule, Type } from '@nestjs/common';
import { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ValidationContext } from 'graphql';
import { DataSourceOptions } from 'typeorm';

import type { RequestContext } from '../api/common/request-context';
import type { TransactionIsolationLevel } from '../api/decorators/transaction.decorator';
import { Middleware } from '../common';
import { PermissionDefinition } from '../common/permission-definition';
import type { Customer } from '../entity/customer/customer.entity';
import type { Order } from '../entity/order/order.entity';
import { JobBufferStorageStrategy } from '../job-queue/job-buffer/job-buffer-storage-strategy';
import { StoreCatalogMigrationOptions } from '../migration-utils/v4_0_stores_catalog';
import { ScheduledTask } from '../scheduler/scheduled-task';
import { SchedulerStrategy } from '../scheduler/scheduler-strategy';

import { ApiKeyStrategy } from './api-key-strategy/api-key-strategy';
import { AssetImportStrategy } from './asset-import-strategy/asset-import-strategy';
import { AssetNamingStrategy } from './asset-naming-strategy/asset-naming-strategy';
import { AssetPreviewStrategy } from './asset-preview-strategy/asset-preview-strategy';
import { AssetStorageStrategy } from './asset-storage-strategy/asset-storage-strategy';
import { AuthenticationStrategy } from './auth/authentication-strategy';
import { CustomerImpersonationStrategy } from './auth/customer-impersonation-strategy';
import { CustomerStoreLinkStrategy } from './auth/customer-store-link-strategy';
import { EntityAccessControlStrategy } from './auth/entity-access-control-strategy';
import { PasswordHashingStrategy } from './auth/password-hashing-strategy';
import { PasswordValidationStrategy } from './auth/password-validation-strategy';
import { VerificationTokenStrategy } from './auth/verification-token-strategy';
import { BuyerTargetStrategy } from './catalog/buyer-target-strategy';
import { BuyerVisibilityStrategy } from './catalog/buyer-visibility-strategy';
import { CollectionFilter } from './catalog/collection-filter';
import { ListingApprovalStrategy } from './catalog/listing-approval-strategy';
import { OfferSelectionStrategy } from './catalog/offer-selection-strategy';
import { ProductVariantBuyerPriceStrategy } from './catalog/product-variant-buyer-price-strategy';
import { ProductVariantPriceCalculationStrategy } from './catalog/product-variant-price-calculation-strategy';
import { StockDisplayStrategy } from './catalog/stock-display-strategy';
import { StockLocationStrategy } from './catalog/stock-location-strategy';
import { VariantComponentStrategy } from './catalog/variant-component-strategy';
import { CustomFields } from './custom-field/custom-field-types';
import { EntityMetadataModifier } from './entity-metadata/entity-metadata-modifier';
import { EntityDuplicator } from './entity/entity-duplicator';
import { EntityIdStrategy } from './entity/entity-id-strategy';
import { EntityInterceptor } from './entity/entity-interceptor';
import { MoneyStrategy } from './entity/money-strategy';
import { SlugStrategy } from './entity/slug-strategy';
import { FulfillmentHandler } from './fulfillment/fulfillment-handler';
import { FulfillmentProcess } from './fulfillment/fulfillment-process';
import { JobQueueStrategy } from './job-queue/job-queue-strategy';
import { VendureLogger } from './logger/vendure-logger';
import { MarketResolutionStrategy } from './market/market-resolution-strategy';
import { ActiveOrderStrategy } from './order/active-order-strategy';
import { ChangedPriceHandlingStrategy } from './order/changed-price-handling-strategy';
import { GuestCheckoutStrategy } from './order/guest-checkout-strategy';
import { OrderByCodeAccessStrategy } from './order/order-by-code-access-strategy';
import { OrderCodeStrategy } from './order/order-code-strategy';
import { OrderInterceptor } from './order/order-interceptor';
import { OrderItemPriceCalculationStrategy } from './order/order-item-price-calculation-strategy';
import { OrderLineDiscountDistributionStrategy } from './order/order-line-discount-distribution-strategy';
import { OrderMergeStrategy } from './order/order-merge-strategy';
import { OrderPlacedStrategy } from './order/order-placed-strategy';
import { OrderPricingStrategy } from './order/order-pricing-strategy';
import { OrderProcess } from './order/order-process';
import { OrderRecalculationStrategy } from './order/order-recalculation-strategy';
import { OrderSellerStrategy } from './order/order-seller-strategy';
import { PromotionFreezeStrategy } from './order/promotion-freeze-strategy';
import { StockAllocationStrategy } from './order/stock-allocation-strategy';
import { StockReservationStrategy } from './order/stock-reservation-strategy';
import { PaymentMethodEligibilityChecker } from './payment/payment-method-eligibility-checker';
import { PaymentMethodHandler } from './payment/payment-method-handler';
import { PaymentProcess } from './payment/payment-process';
import { RefundDestinationStrategy } from './payment/refund-destination-strategy';
import { PromotionAction } from './promotion/promotion-action';
import { PromotionCondition } from './promotion/promotion-condition';
import { RefundProcess } from './refund/refund-process';
import { SessionCacheStrategy } from './session-cache/session-cache-strategy';
import { SettingsStoreFields } from './settings-store/settings-store-types';
import { ShippingCalculator } from './shipping-method/shipping-calculator';
import { ShippingEligibilityChecker } from './shipping-method/shipping-eligibility-checker';
import { ShippingLineAssignmentStrategy } from './shipping-method/shipping-line-assignment-strategy';
import { CacheStrategy } from './system/cache-strategy';
import { EncryptionStrategy } from './system/encryption-strategy';
import { ErrorHandlerStrategy } from './system/error-handler-strategy';
import { InstrumentationStrategy } from './system/instrumentation-strategy';
import { SecretAccessStrategy } from './system/secret-access-strategy';
import { OrderTaxRounding } from './tax/order-tax-rounding';
import { TaxLineCalculationStrategy } from './tax/tax-line-calculation-strategy';
import { TaxZoneStrategy } from './tax/tax-zone-strategy';

/**
 * @description
 * The ApiOptions define how the Vendure GraphQL APIs are exposed, as well as allowing the API layer
 * to be extended with middleware.
 *
 * @docsCategory configuration
 */
export interface ApiOptions {
    /**
     * @description
     * Set the hostname of the server. If not set, the server will be available on localhost.
     *
     * @default ''
     */
    hostname?: string;
    /**
     * @description
     * Which port the Vendure server should listen on.
     *
     * @default 3000
     */
    port: number;
    /**
     * @description
     * The path to the admin GraphQL API.
     *
     * @default 'admin-api'
     */
    adminApiPath?: string;
    /**
     * @description
     * The path to the shop GraphQL API.
     *
     * @default 'shop-api'
     */
    shopApiPath?: string;
    /**
     * @description
     * The maximum number of items that may be returned by a query which returns a `PaginatedList` response. In other words,
     * this is the upper limit of the `take` input option.
     *
     * @default 100
     */
    shopListQueryLimit?: number;
    /**
     * @description
     * The maximum number of items that may be returned by a query which returns a `PaginatedList` response. In other words,
     * this is the upper limit of the `take` input option.
     *
     * @default 1000
     */
    adminListQueryLimit?: number;
    /**
     * @description
     * Custom functions to use as additional validation rules when validating the schema for the admin GraphQL API
     * [ApolloServer validation rules](https://www.apollographql.com/docs/apollo-server/api/apollo-server/#validationrules).
     *
     * @default []
     */
    adminApiValidationRules?: Array<(context: ValidationContext) => any>;
    /**
     * @description
     * Custom functions to use as additional validation rules when validating the schema for the shop GraphQL API
     * [ApolloServer validation rules](https://www.apollographql.com/docs/apollo-server/api/apollo-server/#validationrules).
     *
     * @default []
     */
    shopApiValidationRules?: Array<(context: ValidationContext) => any>;
    /**
     * @description
     * The request header or query parameter name that carries the token of the request's
     * {@link SalesChannel} (and therefore identifies its Store).
     *
     * If the request omits `salesChannelTokenKey`, Vendure reads the deprecated `channelTokenKey`
     * instead.
     *
     * A Shop API request without a token resolves to the Store's single SalesChannel, or fails if
     * the Store has multiple SalesChannels. Admin API requests and custom routes without a token
     * use the Store's default SalesChannel.
     *
     * An unrecognized token in `salesChannelTokenKey` always fails, even when only one
     * SalesChannel exists. By contrast, an unrecognized token in the deprecated `channelTokenKey`
     * falls back to that single SalesChannel, matching pre-v4.0 behaviour.
     *
     * @default 'vendure-sales-channel-token'
     * @since 4.0.0
     */
    salesChannelTokenKey?: string;
    /**
     * @description
     * The request header or query parameter name which Vendure reads the {@link SalesChannel}
     * token from when the request omits `salesChannelTokenKey`. Tokens should be sent in
     * `salesChannelTokenKey`.
     *
     * @default 'vendure-token'
     * @deprecated Send the token in `salesChannelTokenKey`.
     */
    channelTokenKey?: string;
    /**
     * @description
     * The request header or query parameter name that specifies the request's {@link Market} code.
     * {@link DefaultMarketResolutionStrategy} reads this value.
     *
     * @default 'vendure-market'
     * @since 4.0.0
     */
    marketCodeKey?: string;
    /**
     * @description
     * The request header or query parameter name that specifies the {@link Store} ID for an Admin
     * API request. The administrator must hold either a global role assignment or a role assignment
     * for that Store; otherwise the request fails with a `ForbiddenError`.
     *
     * For a global administrator, omitting `storeHeaderKey` creates a global context. When
     * `storeHeaderKey` is omitted, Vendure falls back to the deprecated `channelTokenKey` and
     * resolves the Store of that SalesChannel.
     *
     * @default 'vendure-store'
     * @since 4.0.0
     */
    storeHeaderKey?: string;
    /**
     * @description
     * The request header or query parameter name that specifies a {@link Seller} ID for an Admin
     * API request, placing the request in a Seller context. The administrator must hold either a
     * global role assignment or a role assignment for that Seller; otherwise the request fails
     * with a `ForbiddenError`.
     *
     * An administrator whose role assignments belong to a single Seller can omit this header.
     *
     * @default 'vendure-seller'
     * @since 4.0.0
     */
    sellerHeaderKey?: string;
    /**
     * @description
     * Picks the {@link Market} of each request which has a Store.
     *
     * @default DefaultMarketResolutionStrategy
     * @since 4.0.0
     */
    marketResolutionStrategy?: MarketResolutionStrategy;
    /**
     * @description
     * Set the CORS handling for the server. See the [express CORS docs](https://github.com/expressjs/cors#configuration-options).
     *
     * By default no cross-origin browser requests are allowed: the server sends no
     * `Access-Control-Allow-Origin` header, so a browser only lets pages on the server's own origin call
     * the API. The Dashboard served by the `DashboardPlugin` is on that origin, so it works without any
     * CORS setting. A storefront, or a Dashboard dev server, on another origin needs that origin listed
     * in `origin`. Server-side requests, such as those from a server-rendered storefront, are not subject
     * to CORS.
     *
     * Keep `credentials: true` when you list origins, so that cookie sessions work.
     *
     * :::warning
     * Do not set `origin: true` outside local development. It reflects the `Origin` header of any caller
     * back as `Access-Control-Allow-Origin`, and together with `credentials: true` it lets any website make
     * cross-origin requests to your Shop and Admin APIs. If you also set `authOptions.cookieOptions.sameSite`
     * to `'none'`, any website can act as a logged-in user. Vendure logs a warning at startup when it
     * detects `origin: true` together with `credentials: true`.
     * :::
     *
     * @example
     * ```ts
     * const config: VendureConfig = {
     *   apiOptions: {
     *     cors: {
     *       origin: ['https://storefront.example.com', 'https://admin.example.com'],
     *       credentials: true,
     *     },
     *   },
     * };
     * ```
     *
     * @default { origin: false, credentials: true }
     */
    cors?: boolean | CorsOptions;
    /**
     * @description
     * Enables Apollo Server's built-in CSRF prevention on both the Shop API and the Admin API. It is on
     * by default.
     *
     * When enabled, Apollo rejects any request whose `content-type` is one that a browser lets an
     * HTML form or a simple `fetch` send without a preflight, namely
     * `application/x-www-form-urlencoded`, `multipart/form-data` and `text/plain`, unless the request
     * also carries an `Apollo-Require-Preflight` or `x-apollo-operation-name` header. Requests sent as
     * `application/json`, which is what all Vendure clients use for normal operations, are unaffected.
     *
     * This blocks Login CSRF. Without it, a cross-site HTML form can POST
     * `query=mutation { login(...) }` to your API as a top-level navigation. That is not a
     * cross-origin request in the CORS sense, so `apiOptions.cors` does not stop it, and a
     * `SameSite=Lax` cookie does not stop it either, because a top-level navigation is allowed to
     * store a cookie with any `SameSite` value. The response sets a session cookie in the victim's
     * browser, and the victim continues shopping while logged in as the attacker.
     *
     * Every client which uploads files to your API must send the `Apollo-Require-Preflight` header,
     * since multipart uploads use one of the blocked content types. `@vendure/dashboard` and
     * `@vendure/testing` both send it. A custom admin client built on `apollo-upload-client` does not
     * send it unless you add it.
     *
     * The same applies to `GET` requests, which carry no content type at all: a storefront that uses
     * `GET` for cacheable queries must send the `Apollo-Require-Preflight` header as well.
     *
     * Passing an object instead of `true` replaces the list of headers which permit an operation,
     * which by default is `x-apollo-operation-name` and `apollo-require-preflight`. Use this when a
     * client cannot be changed to send either of those: add a header the client already sends, for
     * example `{ requestHeaders: ['x-my-client-header', 'apollo-require-preflight'] }`, rather than
     * turning the protection off. Keep `apollo-require-preflight` in the list, since
     * `@vendure/dashboard` and `@vendure/testing` send only that header.
     *
     * Setting it to `false` turns the protection off and makes Login CSRF possible for cookie
     * sessions, and Vendure logs a warning at startup when you do. Bearer-only deployments are not
     * affected by Login CSRF.
     *
     * @example
     * ```ts
     * const config: VendureConfig = {
     *   apiOptions: {
     *     // Also accept a header that a client which cannot send `Apollo-Require-Preflight` already sends
     *     csrfPrevention: { requestHeaders: ['x-my-client-header', 'apollo-require-preflight'] },
     *   },
     * };
     * ```
     *
     * @default true
     * @since 3.7.3
     */
    csrfPrevention?: boolean | CSRFPreventionOptions;
    /**
     * @description
     * Custom Express or NestJS middleware for the server. More information can be found in the {@link Middleware} docs.
     *
     * @default []
     */
    middleware?: Middleware[];
    /**
     * @description
     * Set the trust proxy configuration for the server. See the [express proxy docs](https://expressjs.com/en/guide/behind-proxies.html).
     *
     * @default false
     * @since 3.4.0
     */
    trustProxy?: TrustProxyOptions;
    /**
     * @description
     * Custom [ApolloServerPlugins](https://www.apollographql.com/docs/apollo-server/integrations/plugins/) which
     * allow the extension of the Apollo Server, which is the underlying GraphQL server used by Vendure.
     *
     * Apollo plugins can be used e.g. to perform custom data transformations on incoming operations or outgoing
     * data.
     *
     * @default []
     */
    apolloServerPlugins?: ApolloServerPlugin[];
    /**
     * @description
     * Controls whether introspection of the GraphQL APIs is enabled. For production, it is recommended to disable
     * introspection, since exposing your entire schema can allow an attacker to trivially learn all operations
     * and much more easily find any potentially exploitable queries.
     *
     * **Note:** when introspection is disabled, tooling which relies on it for things like autocompletion
     * will not work.
     *
     * @example
     * ```ts
     * {
     *   introspection: process.env.NODE_ENV !== 'production'
     * }
     * ```
     *
     * @default true
     * @since 1.5.0
     */
    introspection?: boolean;
    /**
     * @description
     * Adds `extensions.stack` to each error which the Admin and Shop APIs return. It lists the frames
     * of the error's stack which point at the project's own files: those under the working directory and
     * not under `node_modules`, with paths relative to the working directory.
     *
     * This is meant for local development only, so that a developer or a coding agent can see where an
     * error was thrown. The frames name the project's files and functions, so this must stay off on any
     * server which untrusted callers can reach, including staging servers. When it is off, no error
     * response carries a stack, whatever `NODE_ENV` is set to.
     *
     * When the config does not set it, it is on only if the `VENDURE_INCLUDE_STACK_IN_ERRORS`
     * environment variable is `true` when `@vendure/core` is first imported. `vendure dev` sets that
     * variable for the server it starts, so stacks show in local development without a config change.
     * The variable must be set before the process starts: a `.env` file loaded by `dotenv` after the
     * import does not count. A value in the config, `true` or `false`, always wins over the variable.
     *
     * @example
     * ```ts
     * {
     *   // In a config file which is only used for local development
     *   includeStackInErrors: true,
     * }
     * ```
     *
     * @default false
     * @since 4.0.0
     */
    includeStackInErrors?: boolean;
}

/**
 * @description
 * Configures Express trust proxy settings when running behind a reverse proxy (usually the case with most hosting services).
 * Setting `trustProxy` allows you to retrieve the original IP address from the `X-Forwarded-For` header.
 *
 * See the [express documentation](https://expressjs.com/en/guide/behind-proxies.html) for more details.
 *
 * @docsCategory configuration
 * @since 3.4.0
 */
export type TrustProxyOptions = boolean | number | string | string[] | ((ip: string) => boolean);

/**
 * @description
 * Options for the handling of the cookies used to track sessions (only applicable if
 * `authOptions.tokenMethod` is set to `'cookie'`). These options are passed directly
 * to the Express [cookie-session middleware](https://github.com/expressjs/cookie-session).
 *
 * @docsCategory auth
 */
export interface CookieOptions {
    /**
     * @description
     * The name of the cookies to set.
     * If set to a string, both cookies for the Admin API and Shop API will have the same name.
     * If set as an object, it makes it possible to give different names to the Admin API and the Shop API cookies
     *
     * @default 'session'
     */
    name?: string | { shop: string; admin: string };

    /**
     * @description
     * The secret used for signing the session cookies for authenticated users. Only applies
     * tokenMethod is set to 'cookie'.
     *
     * In production applications, this should not be stored as a string in
     * source control for security reasons, but may be loaded from an external
     * file not under source control, or from an environment variable, for example.
     *
     * @default (random character string)
     */
    secret?: string;

    /**
     * @description
     * a string indicating the path of the cookie.
     *
     * @default '/'
     */
    path?: string;

    /**
     * @description
     * a string indicating the domain of the cookie (no default).
     */
    domain?: string;

    /**
     * @description
     * a boolean or string indicating whether the cookie is a "same site" cookie (false by default). This can be set to 'strict',
     * 'lax', 'none', or true (which maps to 'strict').
     *
     * @default false
     */
    sameSite?: 'strict' | 'lax' | 'none' | boolean;

    /**
     * @description
     * a boolean indicating whether the cookie is only to be sent over HTTPS (false by default for HTTP, true by default for HTTPS).
     */
    secure?: boolean;

    /**
     * @description
     * a boolean indicating whether the cookie is only to be sent over HTTPS (use this if you handle SSL not in your node process).
     */
    secureProxy?: boolean;

    /**
     * @description
     * a boolean indicating whether the cookie is only to be sent over HTTP(S), and not made available to client JavaScript (true by default).
     *
     * @default true
     */
    httpOnly?: boolean;

    /**
     * @description
     * a boolean indicating whether the cookie is to be signed (true by default). If this is true, another cookie of the same name with the .sig
     * suffix appended will also be sent, with a 27-byte url-safe base64 SHA1 value representing the hash of cookie-name=cookie-value against the
     * first Keygrip key. This signature key is used to detect tampering the next time a cookie is received.
     */
    signed?: boolean;

    /**
     * @description
     * a boolean indicating whether to overwrite previously set cookies of the same name (true by default). If this is true, all cookies set during
     * the same request with the same name (regardless of path or domain) are filtered out of the Set-Cookie header when setting this cookie.
     */
    overwrite?: boolean;

    /**
     * @description
     * A number representing the milliseconds from Date.now() for expiry
     *
     * @since 2.2.0
     */
    maxAge?: number;

    /**
     * @description
     * a Date object indicating the cookie's expiration date (expires at the end of session by default).
     *
     * @since 2.2.0
     */
    expires?: Date;
}

/**
 * @description
 * The AuthOptions define how authentication and authorization is managed.
 *
 * @docsCategory auth
 * */
export interface AuthOptions {
    /**
     * @description
     * Sets the method by which the session token is delivered and read.
     *
     * * 'cookie': Upon login, a 'Set-Cookie' header will be returned to the client, setting a
     *   cookie containing the session token. A browser-based client (making requests with credentials)
     *   should automatically send the session cookie with each request.
     * * 'bearer': Upon login, the token is returned in the response and should be then stored by the
     *   client app. Each request should include the header `Authorization: Bearer <token>`.
     * * 'api-key': The mutation `createApiKey` will return a generated API-Key once, which should then be
     *   stored by the User. Each request should include the API-Key inside the header defined by `apiKeyHeaderKey`
     * ('vendure-api-key' by default).
     *
     * Note that if the bearer method is used, Vendure will automatically expose the configured
     * `authTokenHeaderKey` in the server's CORS configuration (adding `Access-Control-Expose-Headers: vendure-auth-token`
     * by default).
     *
     * From v1.2.0 it is possible to specify both methods as a tuple: `['cookie', 'bearer']`.
     *
     * From v3.6.0 it is possible to include 'api-key' as additional method in the method-tuple to allow for long-lived
     * API-Key based authorization.
     *
     * @default 'cookie'
     */
    tokenMethod?: 'cookie' | 'bearer' | ReadonlyArray<'cookie' | 'bearer' | 'api-key'>;
    /**
     * @description
     * Options related to the handling of cookies when using the 'cookie' tokenMethod.
     */
    cookieOptions?: CookieOptions;
    /**
     * @description
     * Sets the header property which will be used to send the auth token when using the 'bearer' method.
     *
     * @default 'vendure-auth-token'
     */
    authTokenHeaderKey?: string;
    /**
     * @description
     * Defines which header will be used to read the API-Key when using the 'api-key' token method.
     *
     * @default 'vendure-api-key'
     */
    apiKeyHeaderKey?: string;
    /**
     * @description
     * Session duration, i.e. the time which must elapse from the last authenticated request
     * after which the user must re-authenticate.
     *
     * If passed as a number should represent milliseconds and if passed as a string describes a time span per
     * [zeit/ms](https://github.com/zeit/ms.js).  Eg: `60`, `'2 days'`, `'10h'`, `'7d'`
     *
     * @default '1y'
     */
    sessionDuration?: string | number;
    /**
     * @description
     * This strategy defines how sessions will be cached. By default, since v3.1.0, sessions are cached using
     * the underlying cache strategy defined in the {@link SystemOptions}`.cacheStrategy`.
     *
     * @default DefaultSessionCacheStrategy
     */
    sessionCacheStrategy?: SessionCacheStrategy;
    /**
     * @description
     * The "time to live" of a given item in the session cache. This determines the length of time that a cache entry
     * is kept before being considered "stale" and being replaced with fresh data taken from the database.
     *
     * If passed as a number should represent seconds and if passed as a string describes a time span per
     * [zeit/ms](https://github.com/zeit/ms.js). Eg: `60`, `'2 days'`, `'10h'`, `'7d'`
     *
     * @default 300
     */
    sessionCacheTTL?: string | number;
    /**
     * @description
     * Determines whether new User accounts require verification of their email address.
     *
     * If set to "true", the customer will be required to verify their email address using a verification token
     * they receive in their email. See the `registerCustomerAccount` mutation for more details on the verification behavior.
     *
     * @default true
     */
    requireVerification?: boolean;
    /**
     * @description
     * Sets the length of time that a verification token is valid for, after which the verification token must be refreshed.
     *
     * If passed as a number should represent milliseconds and if passed as a string describes a time span per
     * [zeit/ms](https://github.com/zeit/ms.js).  Eg: `60`, `'2 days'`, `'10h'`, `'7d'`
     *
     * The expiry of an Administrator invite, as shown in the invite email and the admin UI, is also
     * calculated from this value. A custom `verificationTokenStrategy` should use the same lifetime.
     *
     * @default '7d'
     */
    verificationTokenDuration?: string | number;
    /**
     * @description
     * Configures the credentials to be used to create a superadmin
     */
    superadminCredentials?: SuperadminCredentials;
    /**
     * @description
     * Configures one or more AuthenticationStrategies which defines how authentication
     * is handled in the Shop API.
     * @default NativeAuthenticationStrategy
     */
    shopAuthenticationStrategy?: AuthenticationStrategy[];
    /**
     * @description
     * Configures one or more AuthenticationStrategy which defines how authentication
     * is handled in the Admin API.
     * @default NativeAuthenticationStrategy
     */
    adminAuthenticationStrategy?: AuthenticationStrategy[];
    /**
     * @description
     * Allows custom Permissions to be defined, which can be used to restrict access to custom
     * GraphQL resolvers defined in plugins.
     *
     * Each definition may list the `scopes` at which it applies: `global`, `store` and `seller`.
     * A definition without `scopes` applies at all three.
     *
     * @default []
     */
    customPermissions?: PermissionDefinition[];
    /**
     * @description
     * Allows you to customize the way passwords are hashed when using the {@link NativeAuthenticationStrategy}.
     *
     * @default BcryptPasswordHashingStrategy
     * @since 1.3.0
     */
    passwordHashingStrategy?: PasswordHashingStrategy;
    /**
     * Defines how authorization via API-Keys is managed for the Admin API.
     * @since 3.6.0
     */
    adminApiKeyStrategy?: ApiKeyStrategy;
    /**
     * Defines how authorization via API-Keys is managed for the Shop API.
     * @since 3.6.0
     */
    shopApiKeyStrategy?: ApiKeyStrategy;
    /**
     * @description
     * Allows you to set a custom policy for passwords when using the {@link NativeAuthenticationStrategy}.
     * By default, it uses the {@link DefaultPasswordValidationStrategy}, which will impose a minimum length
     * of four characters. To improve security for production, you are encouraged to specify a more strict
     * policy, which you can do like this:
     *
     * @example
     * ```ts
     * {
     *   passwordValidationStrategy: new DefaultPasswordValidationStrategy({
     *     // Minimum eight characters, at least one letter and one number
     *     regexp: /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d]{8,}$/,
     *   }),
     * }
     * ```
     *
     * @since 1.5.0
     * @default DefaultPasswordValidationStrategy
     */
    passwordValidationStrategy?: PasswordValidationStrategy;
    /**
     * @description
     * Allows you to customize the way verification tokens are generated.
     *
     * Administrator invites show an expiry of `verificationTokenDuration` after the invite was sent,
     * so a strategy which validates tokens for a different length of time should use that option too.
     *
     * @default DefaultVerificationTokenStrategy
     * @since 3.2.0
     */
    verificationTokenStrategy?: VerificationTokenStrategy;
    /**
     * @description
     * Allows you to define access control for entity queries at three levels:
     *
     * - `canAccess()` — gate-level permission check (once per request)
     * - `prepareAccessControl()` — async pre-loading for row-level filtering (once per request)
     * - `applyAccessControl()` — synchronous row-level QB filtering (every entity query)
     *
     * **Developer preview:** this API is subject to change in future releases.
     *
     * @default DefaultEntityAccessControlStrategy
     * @since 3.6.0
     * @experimental
     */
    entityAccessControlStrategy?: EntityAccessControlStrategy;
    /**
     * @description
     * Determines whether Vendure links an authenticated Customer to the active Store in the
     * Customer's pool on sign-in. Vendure skips this strategy in a global context and when a
     * Customer is created in the Store. The default strategy always links.
     *
     * @default DefaultCustomerStoreLinkStrategy
     * @since 4.0.0
     */
    customerStoreLinkStrategy?: CustomerStoreLinkStrategy;
    /**
     * @description
     * When set to `true`, the `User.lastLogin` field is not updated when a user logs in.
     * Each login otherwise writes to the `user` table, which can become a bottleneck for
     * storefronts that authenticate on a large proportion of requests.
     *
     * @default false
     * @since 3.8.0
     */
    disableLastLoginUpdate?: boolean;
    /**
     * @description
     * Configures how administrators log in to the storefront as a Customer. See
     * {@link CustomerImpersonationOptions}.
     *
     * @since 4.0.0
     */
    customerImpersonation?: CustomerImpersonationOptions;
}

/**
 * @description
 * Options for logging in to the storefront as a Customer ("impersonation").
 *
 * An administrator with the `ImpersonateCustomer` permission calls the
 * `createCustomerImpersonationCode` mutation of the Admin API. It returns a one-time code, valid
 * for 60 seconds, and the storefront URL built by `getStorefrontUrl`. The storefront exchanges
 * the code for a session with the `startImpersonationSession` mutation of the Shop API.
 *
 * @docsCategory auth
 * @since 4.0.0
 */
export interface CustomerImpersonationOptions {
    /**
     * @description
     * The time after which an impersonation session ends. It counts from the start of the
     * session and is not extended by activity.
     *
     * If passed as a number should represent milliseconds and if passed as a string describes a
     * time span per [zeit/ms](https://github.com/zeit/ms.js). Eg: `60`, `'2 days'`, `'10h'`, `'7d'`
     *
     * @default '30m'
     */
    sessionDuration?: string | number;
    /**
     * @description
     * Returns the URL of the storefront page which exchanges the code for a session. The
     * Dashboard opens this URL in a new tab. Without this function, the
     * `createCustomerImpersonationCode` mutation returns no URL and the Dashboard tells the
     * administrator that logging in as a Customer is not configured.
     *
     * The code is a credential until it is used or expires. Put it in the URL fragment, or let
     * the storefront page redirect to a URL without the code at once, so that it does not stay
     * in browser history, server logs or `Referer` headers.
     *
     * @example
     * ```ts
     * getStorefrontUrl: (ctx, { code }) => `https://shop.example.com/impersonate#code=${code}`,
     * ```
     *
     * @default undefined
     */
    getStorefrontUrl?: (
        ctx: RequestContext,
        input: { code: string; customer: Customer; expiresAt: Date },
    ) => string | undefined | Promise<string | undefined>;
    /**
     * @description
     * Decides whether an administrator may log in as a given Customer.
     *
     * @default DefaultCustomerImpersonationStrategy
     */
    impersonationStrategy?: CustomerImpersonationStrategy;
}

/**
 * @docsCategory orders
 * @docsPage OrderOptions
 * */
export interface OrderOptions {
    /**
     * @description
     * The maximum number of individual items allowed in a single order. This option exists
     * to prevent excessive resource usage when dealing with very large orders. For example,
     * if an order contains a million items, then any operations on that order (modifying a quantity,
     * adding or removing an item) will require Vendure to loop through all million items
     * to perform price calculations against active promotions and taxes. This can have a significant
     * performance impact for very large values.
     *
     * Attempting to exceed this limit will cause Vendure to throw a `OrderLimitError`.
     *
     * @default 999
     */
    orderItemsLimit?: number;
    /**
     * @description
     * The maximum number of items allowed per order line. This option is an addition
     * on the `orderItemsLimit` for more granular control. Note `orderItemsLimit` is still
     * important in order to prevent excessive resource usage.
     *
     * Attempting to exceed this limit will cause Vendure to throw a OrderLimitError`.
     *
     * @default 999
     */
    orderLineItemsLimit?: number;
    /**
     * @description
     * Defines the logic used to calculate the unit price of an OrderLine when adding an
     * item to an Order.
     *
     * @default DefaultPriceCalculationStrategy
     */
    orderItemPriceCalculationStrategy?: OrderItemPriceCalculationStrategy;
    /**
     * @description
     * Prices an order: returns the parts of its price (the lines, shipping lines and surcharges,
     * with their discounts and tax) that Vendure adds up and stores. The default is
     * {@link DefaultOrderPricingStrategy}.
     * It runs its pricing steps over a working copy of the Order.
     *
     * @default DefaultOrderPricingStrategy
     * @since 4.0.0
     */
    orderPricingStrategy?: OrderPricingStrategy;
    /**
     * @description
     * The largest total of the `rounding` surcharges that a pricing run may return, in stored
     * money units. Over it, Vendure stores the prices as an `estimate` with a
     * `ROUNDING_LIMIT_EXCEEDED` pricing problem and logs an error, so the Order can't move to
     * `ArrangingPayment` until the difference is explained.
     *
     * The default is one of the currency's smallest units (such as one cent) per tax line on the
     * Order. A store with cash rounding, or an external price service that rounds to 0.05, sets a
     * larger limit. A function gets the RequestContext, the Order as priced and the default
     * limit, and may return a Promise, so the limit can depend on the Store or the currency.
     * The Order is the priced working copy: it has its lines, shipping lines, surcharges, currency
     * and totals, but not its Stores, payments, fulfillments, modifications or seller Orders.
     * Read the Store from the RequestContext.
     *
     * @default (ctx, order, defaultLimit) => defaultLimit
     * @since 4.0.0
     */
    roundingPartLimit?:
        | number
        | ((ctx: RequestContext, order: Order, defaultLimit: number) => number | Promise<number>);
    /**
     * @description
     * Allows the definition of custom states and transition logic for the order process state machine.
     * Takes an array of objects implementing the {@link OrderProcess} interface.
     *
     * @default []
     */
    process?: Array<OrderProcess<any>>;
    /**
     * @description
     * Determines the point of the order process at which stock gets allocated.
     *
     * @default DefaultStockAllocationStrategy
     */
    stockAllocationStrategy?: StockAllocationStrategy;
    /**
     * @description
     * Decides whether the lines of an active Order reserve stock, how many units, and for how
     * long. Set {@link NoStockReservationStrategy} to reserve nothing.
     *
     * @default CartHoldStockReservationStrategy
     * @since 4.0.0
     */
    stockReservationStrategy?: StockReservationStrategy;
    /**
     * @description
     * Defines the strategy used to merge a guest Order and an existing Order when
     * signing in.
     *
     * @default MergeOrdersStrategy
     */
    mergeStrategy?: OrderMergeStrategy;
    /**
     * @description
     * Defines the strategy used to merge a guest Order and an existing Order when
     * signing in as part of the checkout flow.
     *
     * @default UseGuestStrategy
     */
    checkoutMergeStrategy?: OrderMergeStrategy;
    /**
     * @description
     * Allows a user-defined function to create Order codes. This can be useful when
     * integrating with existing systems. By default, Vendure will generate a 16-character
     * alphanumeric string.
     *
     * Note: when using a custom function for Order codes, bear in mind the database limit
     * for string types (e.g. 255 chars for a varchar field in MySQL), and also the need
     * for codes to be unique.
     *
     * @default DefaultOrderCodeStrategy
     */
    orderCodeStrategy?: OrderCodeStrategy;
    /**
     * @description
     * Defines the strategy used to check if and how an Order may be retrieved via the orderByCode query.
     *
     * The default strategy permits permanent access to the Customer owning the Order and anyone
     * within 2 hours after placing the Order.
     *
     * @since 1.1.0
     * @default DefaultOrderByCodeAccessStrategy
     */
    orderByCodeAccessStrategy?: OrderByCodeAccessStrategy;
    /**
     * @description
     * Defines how we handle the situation where an item exists in an Order, and
     * then later on another is added but in the meantime the price of the ProductVariant has changed.
     *
     * By default, the latest price will be used. Any price changes resulting from using a newer price
     * will be reflected in the GraphQL `OrderLine.unitPrice[WithTax]ChangeSinceAdded` field.
     *
     * @default DefaultChangedPriceHandlingStrategy
     */
    changedPriceHandlingStrategy?: ChangedPriceHandlingStrategy;
    /**
     * @description
     * Defines how an order-level promotion discount is distributed (prorated) across the OrderLines
     * of an Order. The default redistributes a canceled line's share onto the remaining lines; a
     * custom strategy can keep each line's share stable across refunds.
     *
     * @since 3.7.0
     * @default DefaultOrderLineDiscountDistributionStrategy
     */
    orderLineDiscountDistributionStrategy?: OrderLineDiscountDistributionStrategy;
    /**
     * @description
     * Defines the point of the order process at which the Order is set as "placed".
     *
     * @default DefaultOrderPlacedStrategy
     */
    orderPlacedStrategy?: OrderPlacedStrategy;
    /**
     * @description
     * Defines the strategy used to determine the active Order when interacting with Shop API operations
     * such as `activeOrder` and `addItemToOrder`. By default, the strategy uses the active Session.
     *
     * Note that if multiple strategies are defined, they will be checked in order and the first one that
     * returns an Order will be used.
     *
     * A plugin adds an entry with {@link addStrategyToList}, and a project removes an entry with
     * {@link removeStrategyFromList}. Core then sorts the list by priority.
     *
     * @since 1.9.0
     * @default DefaultActiveOrderStrategy
     */
    activeOrderStrategy?: ActiveOrderStrategy<any> | Array<ActiveOrderStrategy<any>>;
    /**
     * @description
     * Defines how Orders will be split amongst multiple Sellers in a multivendor scenario.
     *
     * @since 2.0.0
     * @default DefaultOrderSellerStrategy
     */
    orderSellerStrategy?: OrderSellerStrategy;
    /**
     * @description
     * Defines how we deal with guest checkouts.
     *
     * @sinc
     * e 2.0.0
     * @default DefaultGuestCheckoutStrategy
     */
    guestCheckoutStrategy?: GuestCheckoutStrategy;
    /**
     * @description
     * An array of {@link OrderInterceptor}s which can be used to modify the behavior of the Order process.
     *
     * @since 3.1.0
     * @default []
     */
    orderInterceptors?: OrderInterceptor[];
    /**
     * @description
     * Defines whether and when an active Order's prices, promotions and taxes are re-calculated
     * when the Order is read (e.g. via the `activeOrder` query). By default no read-time
     * recalculation occurs (prices only change on write mutations). Use
     * {@link TtlOrderRecalculationStrategy} to keep long-lived carts in sync with changing prices
     * and promotions. Shipping method eligibility and rates are NOT re-evaluated on read; they are
     * re-evaluated when the order transitions to `ArrangingPayment`.
     *
     * @default NoOrderRecalculationStrategy
     * @since 3.8.0
     */
    orderRecalculationStrategy?: OrderRecalculationStrategy;
    /**
     * @description
     * Decides whether the Promotions on an Order are frozen when the Order is modified via the
     * `modifyOrder` mutation, keeping the discounts the customer paid with, or re-tested. The
     * default {@link DefaultPromotionFreezeStrategy} follows the mutation's `freezePromotions`
     * option when it is set, and otherwise freezes unless the modification changes the OrderLines,
     * the coupon codes or the shipping methods.
     *
     * @default DefaultPromotionFreezeStrategy
     * @since 4.0.0
     */
    promotionFreezeStrategy?: PromotionFreezeStrategy;
}

/**
 * @description
 * The AssetOptions define how assets (images and other files) are named and stored, and how preview images are generated.
 *
 * **Note**: If you are using the `AssetServerPlugin`, it is not necessary to configure these options.
 *
 * @docsCategory assets
 * */
export interface AssetOptions {
    /**
     * @description
     * Defines how asset files and preview images are named before being saved.
     *
     * @default DefaultAssetNamingStrategy
     */
    assetNamingStrategy?: AssetNamingStrategy;
    /**
     * @description
     * Defines the strategy used for storing uploaded binary files.
     *
     * @default NoAssetStorageStrategy
     */
    assetStorageStrategy?: AssetStorageStrategy;
    /**
     * @description
     * Defines the strategy used for creating preview images of uploaded assets.
     *
     * @default NoAssetPreviewStrategy
     */
    assetPreviewStrategy?: AssetPreviewStrategy;
    /**
     * @description
     * An array of the permitted file types that may be uploaded as Assets. Each entry
     * should be in the form of a valid
     * [unique file type specifier](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input/file#Unique_file_type_specifiers)
     * i.e. either a file extension (".pdf") or a mime type ("image/*", "audio/mpeg" etc.).
     *
     * @default image, audio, video MIME types plus PDFs
     */
    permittedFileTypes?: string[];
    /**
     * @description
     * The max file size in bytes for uploaded assets.
     *
     * @default 20971520
     */
    uploadMaxFileSize?: number;
}

/**
 * @description
 * Options related to products and collections.
 *
 * @docsCategory products & stock
 */
export interface CatalogOptions {
    /**
     * @description
     * Allows custom {@link CollectionFilter}s to be defined.
     *
     * @default defaultCollectionFilters
     */
    collectionFilters?: Array<CollectionFilter<any>>;
    /**
     * @description
     * Strategies defining buyer target types (in addition to public targets) that PriceLists and
     * other buyer-scoped features can target. Plugins append custom {@link BuyerTargetStrategy}
     * instances to this array.
     *
     * @since 4.0.0
     * @default defaultBuyerTargetStrategies
     */
    buyerTargetStrategies?: BuyerTargetStrategy[];
    /**
     * @description
     * Strategies that decide which ProductVariants each buyer may see, such as the buyer catalogs
     * of a B2B plugin. When empty, every buyer sees all ProductVariants permitted by the Listing,
     * Market, and SalesChannel. When multiple strategies are configured, a ProductVariant is
     * visible only if every strategy permits it. Plugins append custom
     * {@link BuyerVisibilityStrategy} instances to this array.
     *
     * @since 4.0.0
     * @default []
     */
    buyerVisibilityStrategies?: BuyerVisibilityStrategy[];
    /**
     * @description
     * Defines the strategy used for calculating the price of ProductVariants based
     * on the Store settings and active tax Zone.
     *
     * @default DefaultTaxCalculationStrategy
     */
    productVariantPriceCalculationStrategy?: ProductVariantPriceCalculationStrategy;
    /**
     * @description
     * Defines the strategy that calculates the unit price of a ProductVariant for a buyer and a
     * quantity. The default OrderItemPriceCalculationStrategy uses it for the price of each OrderLine,
     * and the Shop API `buyerPrice` and `buyerPrices` queries use it without an Order.
     *
     * @default DefaultProductVariantBuyerPriceStrategy
     * @since 4.0.0
     */
    productVariantBuyerPriceStrategy?: ProductVariantBuyerPriceStrategy;
    /**
     * @description
     * Selects the default offer (the "buy box") for a ProductVariant from the shop's own offer and
     * any Seller offers with an `APPROVED` Listing in the Store. The API exposes the selected offer
     * as `ProductVariant.defaultOffer`, while `ProductVariant.price` remains the shop's own offer
     * price.
     *
     * @default DefaultOfferSelectionStrategy
     * @since 4.0.0
     */
    offerSelectionStrategy?: OfferSelectionStrategy;
    /**
     * @description
     * Decides the status of a Seller's Listing when it is created: `PENDING`, for an administrator
     * of the Store to approve, or `APPROVED`, so that a marketplace can put the offers of trusted
     * Sellers on sale at once.
     *
     * @default DefaultListingApprovalStrategy
     * @since 4.0.0
     */
    listingApprovalStrategy?: ListingApprovalStrategy;
    /**
     * @description
     * Defines how the `ProductVariant.stockLevel` value is obtained. It is usually not desirable
     * to directly expose stock levels over a public API, as this could be considered a leak of
     * sensitive information. However, the storefront will usually want to display _some_ indication
     * of whether a given ProductVariant is in stock. The default StockDisplayStrategy will
     * display "IN_STOCK", "OUT_OF_STOCK" or "LOW_STOCK" rather than exposing the actual saleable
     * stock level.
     *
     * @default DefaultStockDisplayStrategy
     */
    stockDisplayStrategy?: StockDisplayStrategy;
    /**
     * @description
     * Defines the components of a ProductVariant, which make it a kit (a bundle) of other
     * ProductVariants. See {@link VariantComponentStrategy}.
     *
     * @default DefaultVariantComponentStrategy
     * @since 4.0.0
     */
    variantComponentStrategy?: VariantComponentStrategy;
    /**
     * @description
     * Defines the strategy used to determine which StockLocation should be used when performing
     * stock operations such as allocating and releasing stock as well as determining the
     * amount of stock available for sale.
     *
     * @default DefaultStockLocationStrategy
     * @since 2.0.0
     */
    stockLocationStrategy?: StockLocationStrategy;
    /**
     * @description
     * Options for the Store catalog migration that Vendure runs at startup when
     * `dbConnectionOptions.synchronize` is enabled on a database upgraded from v3. For manual
     * migrations, pass these options directly to {@link migrateStoreCatalog}. See
     * {@link StoreCatalogMigrationOptions}.
     *
     * @default { allStores: 'detect' }
     * @since 4.0.0
     */
    storeCatalogMigration?: Pick<StoreCatalogMigrationOptions, 'allStores'>;
}

/**
 * @docsCategory promotions
 */
export interface PromotionOptions {
    /**
     * @description
     * An array of conditions which can be used to construct Promotions
     */
    promotionConditions?: Array<PromotionCondition<any>>;
    /**
     * @description
     * An array of actions which can be used to construct Promotions
     */
    promotionActions?: Array<PromotionAction<any>>;
}

/**
 * @docsCategory shipping
 * */
export interface ShippingOptions {
    /**
     * @description
     * An array of available ShippingEligibilityCheckers for use in configuring ShippingMethods
     */
    shippingEligibilityCheckers?: Array<ShippingEligibilityChecker<any>>;
    /**
     * @description
     * An array of available ShippingCalculators for use in configuring ShippingMethods
     */
    shippingCalculators?: Array<ShippingCalculator<any>>;
    /**
     * @description
     * This strategy is used to assign a given {@link ShippingLine} to one or more {@link OrderLine}s of the Order.
     * This allows you to set multiple shipping methods for a single order, each assigned a different subset of
     * OrderLines.
     *
     * @since 2.0.0
     */
    shippingLineAssignmentStrategy?: ShippingLineAssignmentStrategy;
    /**
     * @description
     * Allows the definition of custom states and transition logic for the fulfillment process state machine.
     * Takes an array of objects implementing the {@link FulfillmentProcess} interface.
     *
     * @since 2.0.0
     * @default defaultFulfillmentProcess
     */
    process?: Array<FulfillmentProcess<any>>;
    /**
     * @description
     * An array of available FulfillmentHandlers.
     */
    fulfillmentHandlers?: Array<FulfillmentHandler<any>>;
}

/**
 * @description
 * These credentials will be used to create the Superadmin user & administrator
 * when Vendure first bootstraps.
 *
 * @docsCategory auth
 */
export interface SuperadminCredentials {
    /**
     * @description
     * The identifier to be used to create a superadmin account
     * @default 'superadmin'
     */
    identifier: string;

    /**
     * @description
     * The password to be used to create a superadmin account
     * @default 'superadmin'
     */
    password: string;
}

/**
 * @description
 * Defines payment-related options in the {@link VendureConfig}.
 *
 * @docsCategory payment
 * */
export interface PaymentOptions {
    /**
     * @description
     * Defines which {@link PaymentMethodHandler}s are available when configuring
     * {@link PaymentMethod}s
     */
    paymentMethodHandlers: PaymentMethodHandler[];
    /**
     * @description
     * Defines which {@link PaymentMethodEligibilityChecker}s are available when configuring
     * {@link PaymentMethod}s
     */
    paymentMethodEligibilityCheckers?: PaymentMethodEligibilityChecker[];
    /**
     * @description
     * Allows the definition of custom states and transition logic for the payment process state machine.
     * Takes an array of objects implementing the {@link PaymentProcess} interface.
     *
     * @default defaultPaymentProcess
     * @since 2.0.0
     */
    process?: Array<PaymentProcess<any>>;
    /**
     * @description
     * Allows the definition of custom states and transition logic for the refund process state machine.
     * Takes an array of objects implementing the {@link RefundProcess} interface.
     *
     * @default defaultRefundProcess
     */
    refundProcess?: Array<RefundProcess<any>>;
    /**
     * @description
     * Defines additional refund destination strategies. These allow refunds to be
     * directed to alternative destinations such as store credit, gift cards, etc.
     *
     * The default destination (refund to original payment method) is always
     * available and does not need to be included here.
     *
     * @default []
     * @since 3.8.0
     */
    refundDestinations?: RefundDestinationStrategy[];
}

/**
 * @docsCategory tax
 *
 * */
export interface TaxOptions {
    /**
     * @description
     * Defines the strategy used to determine the applicable Zone used in tax calculations.
     *
     * @default DefaultTaxZoneStrategy
     */
    taxZoneStrategy?: TaxZoneStrategy;
    /**
     * @description
     * Defines the strategy used to calculate the TaxLines added to OrderItems.
     *
     * @default DefaultTaxLineCalculationStrategy
     */
    taxLineCalculationStrategy?: TaxLineCalculationStrategy;
    /**
     * @description
     * How the tax of an Order is rounded when it comes from the rates: for each line, or once for
     * each tax rate. See {@link OrderTaxRounding}.
     *
     * @default 'line'
     * @since 4.0.0
     */
    taxRounding?: OrderTaxRounding;
}

/**
 * @description
 * Options related to importing & exporting data.
 *
 * @docsCategory import-export
 */
export interface ImportExportOptions {
    /**
     * @description
     * The directory in which assets to be imported are located.
     *
     * @default __dirname
     */
    importAssetsDir?: string;
    /**
     * @description
     * This strategy determines how asset files get imported based on the path given in the
     * import CSV or via the {@link AssetImporter} `getAssets()` method.
     *
     * @since 1.7.0
     */
    assetImportStrategy?: AssetImportStrategy;
}

/**
 * @description
 * Options related to the built-in job queue.
 *
 * @docsCategory JobQueue
 */
export interface JobQueueOptions {
    /**
     * @description
     * Defines how the jobs in the queue are persisted and accessed.
     *
     * @default InMemoryJobQueueStrategy
     */
    jobQueueStrategy?: JobQueueStrategy;
    jobBufferStorageStrategy?: JobBufferStorageStrategy;
    /**
     * @description
     * Defines the queues that will run in this process.
     * This can be used to configure only certain queues to run in this process.
     * If its empty all queues will be run. Note: this option is primarily intended
     * to apply to the Worker process. Jobs will _always_ get published to the queue
     * regardless of this setting, but this setting determines whether they get
     * _processed_ or not.
     */
    activeQueues?: string[];
    /**
     * @description
     * Prefixes all job queue names with the passed string. This is useful with multiple deployments
     * in cloud environments using services such as Amazon SQS or Google Cloud Tasks.
     *
     * For example, we might have a staging and a production deployment in the same account/project and
     * each one will need its own task queue. We can achieve this with a prefix.
     *
     * @since 1.5.0
     */
    prefix?: string;
}

/**
 * @description
 * Options related to scheduled tasks..
 *
 * @since 3.3.0
 * @docsCategory scheduled-tasks
 */
export interface SchedulerOptions {
    /**
     * @description
     * The strategy used to execute scheduled tasks. If you are using the
     * {@link DefaultSchedulerPlugin} (which is recommended) then this will be set to the
     * {@link DefaultSchedulerStrategy}.
     */
    schedulerStrategy?: SchedulerStrategy;

    /**
     * @description
     * The tasks to be executed.
     */
    tasks?: ScheduledTask[];

    /**
     * @description
     * Whether to run tasks only in the worker process. Generally this should
     * be left as true, since tasks may involve expensive operations that should
     * not be allowed to interfere with the server responsiveness.
     *
     * This option mainly exists for testing purposes.
     *
     * @default true
     */
    runTasksInWorkerOnly?: boolean;

    /**
     * @description
     * The IANA timezone identifier (e.g. `'Europe/Stockholm'`, `'America/New_York'`) in which
     * the cron schedules of all scheduled tasks are evaluated. Individual tasks can override
     * this via the `timezone` property of {@link ScheduledTaskConfig}.
     *
     * When not set, cron expressions are evaluated in the timezone of the Node.js process,
     * as determined by the `TZ` environment variable. Setting this option allows the process
     * to run in UTC while schedules still follow local wall-clock time, including daylight
     * saving time transitions.
     *
     * @since 3.8.0
     * @default undefined
     */
    timezone?: string;
}

/**
 * @description
 * Options relating to the internal handling of entities.
 *
 * @since 1.3.0
 * @docsCategory configuration
 * @docsPage EntityOptions
 * @docsWeight 0
 */
export interface EntityOptions {
    /**
     * @description
     * Defines the strategy used for both storing the primary keys of entities
     * in the database, and the encoding & decoding of those ids when exposing
     * entities via the API. The default uses a simple auto-increment integer
     * strategy.
     *
     * :::caution
     * Note: changing from an integer-based strategy to a uuid-based strategy
     * on an existing Vendure database will lead to problems with broken foreign-key
     * references. To change primary key types like this, you'll need to start with
     * a fresh database.
     * :::
     *
     * @since 1.3.0
     * @default AutoIncrementIdStrategy
     */
    entityIdStrategy?: EntityIdStrategy<any>;
    /**
     * @description
     * An array of {@link EntityDuplicator} instances which are used to duplicate entities
     * when using the `duplicateEntity` mutation.
     *
     * @since 2.2.0
     * @default defaultEntityDuplicators
     */
    entityDuplicators?: Array<EntityDuplicator<any>>;
    /**
     * @description
     * An array of {@link EntityInterceptor} instances which can reject the creation, update or
     * deletion of an entity before it is saved. They run in the order of this array.
     *
     * @default []
     * @since 4.0.0
     */
    entityInterceptors?: EntityInterceptor[];
    /**
     * @description
     * Defines the strategy used to store and round monetary values.
     *
     * @since 2.0.0
     * @default DefaultMoneyStrategy
     */
    moneyStrategy?: MoneyStrategy;
    /**
     * @description
     * Stores, with their Markets and SalesChannels, get cached in-memory as they are accessed
     * very frequently. This setting determines how long the cache lives (in ms) until it is
     * considered stale and refreshed. For multi-instance deployments (e.g. serverless,
     * load-balanced), a smaller value here will prevent data inconsistencies between instances.
     *
     * @since 4.0.0
     * @default 30000
     */
    storeCacheTtl?: number;
    /**
     * @description
     * Zones get cached in-memory as they are accessed very frequently. This
     * setting determines how long the cache lives (in ms) until it is considered stale and
     * refreshed. For multi-instance deployments (e.g. serverless, load-balanced), a
     * smaller value here will prevent data inconsistencies between instances.
     *
     * @since 1.3.0
     * @default 30000
     */
    zoneCacheTtl?: number;
    /**
     * @description
     * TaxRates get cached in-memory as they are accessed very frequently. This
     * setting determines how long the cache lives (in ms) until it is considered stale and
     * refreshed. For multi-instance deployments (e.g. serverless, load-balanced), a
     * smaller value here will prevent data inconsistencies between instances.
     *
     * @since 1.9.0
     * @default 30000
     */
    taxRateCacheTtl?: number;
    /**
     * @description
     * Allows the metadata of the built-in TypeORM entities to be manipulated. This allows you
     * to do things like altering data types, adding indices etc. This is an advanced feature
     * which should be used with some caution as it will result in DB schema changes. For examples
     * see {@link EntityMetadataModifier}.
     *
     * @since 1.6.0
     * @default []
     */
    metadataModifiers?: EntityMetadataModifier[];
    /**
     * @description
     * Defines the strategy for generating slugs from input strings.
     * Slugs are URL-friendly versions of text commonly used for entity identifiers in URLs.
     *
     * @since 3.5.0
     * @default DefaultSlugStrategy
     */
    slugStrategy?: SlugStrategy;
    /**
     * @description
     * **Postgres only.** The column type used for every date-time column: the `createdAt`,
     * `updatedAt` and `deletedAt` columns, every column whose TypeScript type is `Date`
     * (for example `Order.orderPlacedAt`), and custom fields of type `datetime`. This
     * applies to the built-in entities and to plugin entities.
     *
     * - `'timestamptz'` (`timestamp with time zone`) stores an absolute instant. The value
     *   does not depend on the `TZ` of the Node.js process or on the timezone of the
     *   Postgres server or session.
     * - `'timestamp'` (`timestamp without time zone`) is the pre-v4 behaviour. node-postgres
     *   writes and reads these columns in the local time of the Node.js process, and column
     *   defaults such as `now()` use the session timezone. Values are only correct when the
     *   process, the server and the session all use the same timezone, and are ambiguous
     *   during the repeated hour when daylight saving time ends.
     *
     * Columns declared with an explicit string type such as `type: 'timestamp'` are not changed.
     *
     * Changing this setting on an existing database needs a migration. See the
     * `migrateTimestampColumnsToTimestamptz()` helper.
     *
     * @since 4.0.0
     * @default 'timestamptz'
     */
    timestampColumnType?: 'timestamptz' | 'timestamp';
    /**
     * @description
     * The isolation level of the transactions Vendure starts, through the {@link Transaction}
     * decorator or {@link TransactionalConnection}`.withTransaction()`, when no level is given
     * explicitly.
     *
     * When not set, transactions on MySQL and MariaDB use `READ COMMITTED`, and on every other
     * database the database's own default applies (which is `READ COMMITTED` on Postgres). With
     * TypeORM v1, an `isolationLevel` set in `dbConnectionOptions` is used instead of that default.
     * TypeORM 0.3 has no such option.
     *
     * Concurrent writes to the same Order are serialized with a row lock. Under InnoDB's own
     * default of `REPEATABLE READ`, a transaction keeps reading the snapshot taken at its first
     * read, so a request which waited for that lock would still read the data from before the
     * request it waited for, and overwrite its changes. On MariaDB 11.6.2 and later such reads
     * fail with `ER_CHECKREAD` instead. Setting `'REPEATABLE READ'` here on MySQL or MariaDB
     * brings those problems back.
     *
     * :::note
     * MySQL and MariaDB only allow `READ COMMITTED` with row-based or mixed binary logging. If the
     * server uses `binlog_format=STATEMENT`, change it to `ROW` or `MIXED`.
     * :::
     *
     * SQLite only supports `SERIALIZABLE` and `READ UNCOMMITTED`.
     *
     * @since 4.0.0
     * @default 'READ COMMITTED' on MySQL and MariaDB, the database default otherwise
     */
    transactionIsolationLevel?: TransactionIsolationLevel;
}

/**
 * @description
 * Options relating to system functions.
 *
 * @since 1.6.0
 * @docsCategory configuration
 */
export interface SystemOptions {
    /**
     * @description
     * Defines an array of {@link ErrorHandlerStrategy} instances which are used to define logic to be executed
     * when an error occurs, either on the server or the worker.
     *
     * @default []
     * @since 2.2.0
     */
    errorHandlers?: ErrorHandlerStrategy[];
    /**
     * @description
     * Defines the underlying method used to store cache key-value pairs which powers the
     * {@link CacheService}.
     *
     * @since 3.1.0
     * @default InMemoryCacheStrategy
     */
    cacheStrategy?: CacheStrategy;
    instrumentationStrategy?: InstrumentationStrategy;
    /**
     * @description
     * Defines the strategy used to encrypt the values of `secret` custom fields and config args at
     * rest.
     *
     * @since 3.8.0
     * @default DefaultEncryptionStrategy
     */
    encryptionStrategy?: EncryptionStrategy;
    /**
     * @description
     * Defines the strategy used to determine whether the current user may read the decrypted value
     * of a `secret` custom field or config arg.
     *
     * @since 3.8.0
     * @default PermissionSecretAccessStrategy
     */
    secretAccessStrategy?: SecretAccessStrategy;
}

/**
 * @description
 * All possible configuration options are defined by the
 * [`VendureConfig`](https://github.com/vendurehq/vendure/blob/master/packages/core/src/config/vendure-config.ts) interface.
 *
 * @docsCategory configuration
 * */
export interface VendureConfig {
    /**
     * @description
     * Configuration for the GraphQL APIs, including hostname, port, CORS settings,
     * middleware etc.
     */
    apiOptions: ApiOptions;
    /**
     * @description
     * Configuration for the handling of Assets.
     */
    assetOptions?: AssetOptions;
    /**
     * @description
     * Configuration for authorization.
     */
    authOptions: AuthOptions;
    /**
     * @description
     * Configuration for Products and Collections.
     */
    catalogOptions?: CatalogOptions;
    /**
     * @description
     * Defines custom fields which can be used to extend the built-in entities.
     *
     * @default {}
     */
    customFields?: CustomFields;
    /**
     * @description
     * Defines key-value fields that can be set and read via the `getKeyValue`/`setKeyValue` GraphQL APIs
     * and via the {@link SettingsStoreService}. These differ from custom fields in that they are not associated
     * with a specific entity, but can be scoped globally or to a specific user etc, and defining them does not
     * require any changes to the database schema.
     *
     * @since 3.4.0
     */
    settingsStoreFields?: SettingsStoreFields;
    /**
     * @description
     * The connection options used by TypeORM to connect to the database.
     * See the [TypeORM documentation](https://typeorm.io/#/connection-options) for a
     * full description of all available options.
     */
    dbConnectionOptions: DataSourceOptions;
    /**
     * @description
     * The token of the SalesChannel that Vendure creates with the first Store of a new
     * installation. If not specified, a token will be randomly generated. Vendure does not
     * change the token of an existing SalesChannel.
     *
     * @default null
     * @since 4.0.0
     */
    defaultSalesChannelToken?: string | null;
    /**
     * @description
     * The default languageCode of the app.
     *
     * @default LanguageCode.en
     */
    defaultLanguageCode?: LanguageCode;
    entityOptions?: EntityOptions;
    /**
     * @description
     * Configuration settings for data import and export.
     */
    importExportOptions?: ImportExportOptions;
    /**
     * @description
     * Configuration settings governing how orders are handled.
     */
    orderOptions?: OrderOptions;
    /**
     * @description
     * Configures available payment processing methods.
     */
    paymentOptions: PaymentOptions;
    /**
     * @description
     * An array of plugins.
     *
     * @default []
     */
    plugins?: Array<DynamicModule | Type<any>>;
    /**
     * @description
     * Configures the Conditions and Actions available when creating Promotions.
     */
    promotionOptions?: PromotionOptions;
    /**
     * @description
     * Configures the available checkers and calculators for ShippingMethods.
     */
    shippingOptions?: ShippingOptions;
    /**
     * @description
     * Provide a logging service which implements the {@link VendureLogger} interface.
     * Note that the logging of SQL queries is controlled separately by the
     * `dbConnectionOptions.logging` property.
     *
     * @default DefaultLogger
     */
    logger?: VendureLogger;
    /**
     * @description
     * Configures how taxes are calculated on products.
     */
    taxOptions?: TaxOptions;
    /**
     * @description
     * Configures how the job queue is persisted and processed.
     */
    jobQueueOptions?: JobQueueOptions;
    /**
     * @description
     * Configures the scheduler mechanism and tasks.
     *
     * @since 3.3.0
     */
    schedulerOptions?: SchedulerOptions;
    /**
     * @description
     * Configures system options
     *
     * @since 1.6.0
     */
    systemOptions?: SystemOptions;
}

/**
 * @description
 * This interface represents the VendureConfig object available at run-time, i.e. the user-supplied
 * config values have been merged with the {@link defaultConfig} values.
 *
 * @docsCategory configuration
 */
export interface RuntimeVendureConfig extends Required<VendureConfig> {
    apiOptions: Required<ApiOptions>;
    assetOptions: Required<AssetOptions>;
    authOptions: Required<AuthOptions>;
    catalogOptions: Required<CatalogOptions>;
    customFields: Required<CustomFields>;
    entityOptions: Required<Omit<EntityOptions, 'transactionIsolationLevel'>> & EntityOptions;
    importExportOptions: Required<ImportExportOptions>;
    jobQueueOptions: Required<JobQueueOptions>;
    schedulerOptions: Required<Omit<SchedulerOptions, 'timezone'>> & SchedulerOptions;
    orderOptions: Required<OrderOptions>;
    promotionOptions: Required<PromotionOptions>;
    shippingOptions: Required<ShippingOptions>;
    taxOptions: Required<TaxOptions>;
    systemOptions: Required<SystemOptions>;
}

type DeepPartialSimple<T> = {
    [P in keyof T]?:
        | null
        | (T[P] extends Array<infer U>
              ? U[]
              : T[P] extends ReadonlyArray<infer X>
                ? readonly X[]
                : T[P] extends Type<any>
                  ? T[P]
                  : DeepPartialSimple<T[P]>);
};

export type PartialVendureConfig = DeepPartialSimple<VendureConfig>;

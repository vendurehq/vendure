import { LanguageCode } from '@vendure/common/lib/generated-types';
import {
    DEFAULT_APIKEY_HEADER_KEY,
    DEFAULT_AUTH_TOKEN_HEADER_KEY,
    DEFAULT_MARKET_CODE_KEY,
    DEFAULT_SALES_CHANNEL_TOKEN_KEY,
    DEFAULT_SELLER_HEADER_KEY,
    DEFAULT_STORE_HEADER_KEY,
    INCLUDE_STACK_IN_ERRORS_ENV_VAR,
    SUPER_ADMIN_USER_IDENTIFIER,
    SUPER_ADMIN_USER_PASSWORD,
} from '@vendure/common/lib/shared-constants';
import { randomBytes } from 'crypto';

import { InMemoryJobQueueStrategy } from '../job-queue/in-memory-job-queue-strategy';
import { InMemoryJobBufferStorageStrategy } from '../job-queue/job-buffer/in-memory-job-buffer-storage-strategy';
import { NoopSchedulerStrategy } from '../scheduler/noop-scheduler-strategy';
import { cleanSessionsTask } from '../scheduler/tasks/clean-sessions-task';
import { cleanStockReservationsTask } from '../scheduler/tasks/clean-stock-reservations-task';
import { priceListValidityTask } from '../scheduler/tasks/price-list-validity-task';
import { defaultStoreReadinessChecks } from '../service/helpers/store-readiness/default-store-readiness-checks';

import { RandomBytesApiKeyStrategy } from './api-key-strategy/random-bytes-api-key-strategy';
import { DefaultAssetImportStrategy } from './asset-import-strategy/default-asset-import-strategy';
import { DefaultAssetNamingStrategy } from './asset-naming-strategy/default-asset-naming-strategy';
import { NoAssetPreviewStrategy } from './asset-preview-strategy/no-asset-preview-strategy';
import { NoAssetStorageStrategy } from './asset-storage-strategy/no-asset-storage-strategy';
import { BcryptPasswordHashingStrategy } from './auth/bcrypt-password-hashing-strategy';
import { DefaultCustomerImpersonationStrategy } from './auth/default-customer-impersonation-strategy';
import { DefaultCustomerStoreLinkStrategy } from './auth/default-customer-store-link-strategy';
import { DefaultEntityAccessControlStrategy } from './auth/default-entity-access-control-strategy';
import { DefaultPasswordValidationStrategy } from './auth/default-password-validation-strategy';
import { DefaultVerificationTokenStrategy } from './auth/default-verification-token-strategy';
import { NativeAuthenticationStrategy } from './auth/native-authentication-strategy';
import { defaultBuyerTargetStrategies } from './catalog/default-buyer-target-strategies';
import { defaultCollectionFilters } from './catalog/default-collection-filters';
import { DefaultListingApprovalStrategy } from './catalog/default-listing-approval-strategy';
import { DefaultOfferSelectionStrategy } from './catalog/default-offer-selection-strategy';
import { DefaultProductVariantBuyerPriceStrategy } from './catalog/default-product-variant-buyer-price-strategy';
import { DefaultProductVariantPriceCalculationStrategy } from './catalog/default-product-variant-price-calculation-strategy';
import { DefaultStockDisplayStrategy } from './catalog/default-stock-display-strategy';
import { DefaultVariantComponentStrategy } from './catalog/default-variant-component-strategy';
import { MultiStoreStockLocationStrategy } from './catalog/multi-store-stock-location-strategy';
import { AutoIncrementIdStrategy } from './entity/auto-increment-id-strategy';
import { DefaultMoneyStrategy } from './entity/default-money-strategy';
import { DefaultSlugStrategy } from './entity/default-slug-strategy';
import { defaultEntityDuplicators } from './entity/entity-duplicators/index';
import { defaultFulfillmentProcess } from './fulfillment/default-fulfillment-process';
import { manualFulfillmentHandler } from './fulfillment/manual-fulfillment-handler';
import { DefaultLogger } from './logger/default-logger';
import { DefaultMarketResolutionStrategy } from './market/default-market-resolution-strategy';
import { CartHoldStockReservationStrategy } from './order/cart-hold-stock-reservation-strategy';
import { DefaultActiveOrderStrategy } from './order/default-active-order-strategy';
import { DefaultChangedPriceHandlingStrategy } from './order/default-changed-price-handling-strategy';
import { DefaultGuestCheckoutStrategy } from './order/default-guest-checkout-strategy';
import { DefaultOrderItemPriceCalculationStrategy } from './order/default-order-item-price-calculation-strategy';
import { DefaultOrderLineDiscountDistributionStrategy } from './order/default-order-line-discount-distribution-strategy';
import { DefaultOrderPlacedStrategy } from './order/default-order-placed-strategy';
import { DefaultOrderPricingStrategy } from './order/default-order-pricing-strategy';
import { defaultOrderProcess } from './order/default-order-process';
import { DefaultOrderSellerStrategy } from './order/default-order-seller-strategy';
import { DefaultPromotionFreezeStrategy } from './order/default-promotion-freeze-strategy';
import { DefaultStockAllocationStrategy } from './order/default-stock-allocation-strategy';
import { MergeOrdersStrategy } from './order/merge-orders-strategy';
import { NoOrderRecalculationStrategy } from './order/no-order-recalculation-strategy';
import { DefaultOrderByCodeAccessStrategy } from './order/order-by-code-access-strategy';
import { DefaultOrderCodeStrategy } from './order/order-code-strategy';
import { UseGuestStrategy } from './order/use-guest-strategy';
import { defaultPaymentProcess } from './payment/default-payment-process';
import { defaultPromotionActions, defaultPromotionConditions } from './promotion';
import { defaultRefundProcess } from './refund/default-refund-process';
import { DefaultSessionCacheStrategy } from './session-cache/default-session-cache-strategy';
import { cleanOrphanedSettingsStoreTask } from './settings-store/clean-orphaned-settings-store-task';
import { defaultShippingCalculator } from './shipping-method/default-shipping-calculator';
import { defaultShippingEligibilityChecker } from './shipping-method/default-shipping-eligibility-checker';
import { DefaultShippingLineAssignmentStrategy } from './shipping-method/default-shipping-line-assignment-strategy';
import { DefaultEncryptionStrategy } from './system/default-encryption-strategy';
import { InMemoryCacheStrategy } from './system/in-memory-cache-strategy';
import { NoopInstrumentationStrategy } from './system/noop-instrumentation-strategy';
import { PermissionSecretAccessStrategy } from './system/permission-secret-access-strategy';
import { DefaultTaxLineCalculationStrategy } from './tax/default-tax-line-calculation-strategy';
import { DefaultTaxZoneStrategy } from './tax/default-tax-zone-strategy';
import { RuntimeVendureConfig } from './vendure-config';

/**
 * @description
 * The default configuration settings which are used if not explicitly overridden in the bootstrap() call.
 *
 * @docsCategory configuration
 */
export const defaultConfig: RuntimeVendureConfig = {
    defaultSalesChannelToken: null,
    defaultLanguageCode: LanguageCode.en,
    logger: new DefaultLogger(),
    apiOptions: {
        hostname: '',
        port: 3000,
        adminApiPath: 'admin-api',
        adminListQueryLimit: 1000,
        adminApiValidationRules: [],
        shopApiPath: 'shop-api',
        shopListQueryLimit: 100,
        shopApiValidationRules: [],
        salesChannelTokenKey: DEFAULT_SALES_CHANNEL_TOKEN_KEY,
        marketCodeKey: DEFAULT_MARKET_CODE_KEY,
        storeHeaderKey: DEFAULT_STORE_HEADER_KEY,
        sellerHeaderKey: DEFAULT_SELLER_HEADER_KEY,
        marketResolutionStrategy: new DefaultMarketResolutionStrategy(),
        cors: {
            origin: false,
            credentials: true,
        },
        csrfPrevention: true,
        trustProxy: false,
        middleware: [],
        introspection: true,
        // `vendure dev` sets the variable for the server it starts. A value in the project's config wins.
        includeStackInErrors: process.env[INCLUDE_STACK_IN_ERRORS_ENV_VAR] === 'true',
        apolloServerPlugins: [],
    },
    authOptions: {
        tokenMethod: 'cookie',
        cookieOptions: {
            secret: randomBytes(16).toString('base64url'),
            httpOnly: true,
            sameSite: 'lax',
        },
        authTokenHeaderKey: DEFAULT_AUTH_TOKEN_HEADER_KEY,
        apiKeyHeaderKey: DEFAULT_APIKEY_HEADER_KEY,
        sessionDuration: '1y',
        sessionCacheStrategy: new DefaultSessionCacheStrategy(),
        sessionCacheTTL: 300,
        requireVerification: true,
        disableLastLoginUpdate: false,
        verificationTokenDuration: '7d',
        superadminCredentials: {
            identifier: SUPER_ADMIN_USER_IDENTIFIER,
            password: SUPER_ADMIN_USER_PASSWORD,
        },
        shopAuthenticationStrategy: [new NativeAuthenticationStrategy()],
        adminAuthenticationStrategy: [new NativeAuthenticationStrategy()],
        adminApiKeyStrategy: new RandomBytesApiKeyStrategy(),
        shopApiKeyStrategy: new RandomBytesApiKeyStrategy(),
        customPermissions: [],
        passwordHashingStrategy: new BcryptPasswordHashingStrategy(),
        passwordValidationStrategy: new DefaultPasswordValidationStrategy({ minLength: 8, maxLength: 72 }),
        verificationTokenStrategy: new DefaultVerificationTokenStrategy(),
        entityAccessControlStrategy: new DefaultEntityAccessControlStrategy(),
        customerStoreLinkStrategy: new DefaultCustomerStoreLinkStrategy(),
        customerImpersonation: {
            sessionDuration: '30m',
            impersonationStrategy: new DefaultCustomerImpersonationStrategy(),
        },
    },
    catalogOptions: {
        collectionFilters: defaultCollectionFilters,
        buyerTargetStrategies: defaultBuyerTargetStrategies,
        buyerVisibilityStrategies: [],
        productVariantPriceCalculationStrategy: new DefaultProductVariantPriceCalculationStrategy(),
        productVariantBuyerPriceStrategy: new DefaultProductVariantBuyerPriceStrategy(),
        offerSelectionStrategy: new DefaultOfferSelectionStrategy(),
        listingApprovalStrategy: new DefaultListingApprovalStrategy(),
        stockDisplayStrategy: new DefaultStockDisplayStrategy(),
        variantComponentStrategy: new DefaultVariantComponentStrategy(),
        stockLocationStrategy: new MultiStoreStockLocationStrategy(),
    },
    assetOptions: {
        assetNamingStrategy: new DefaultAssetNamingStrategy(),
        assetStorageStrategy: new NoAssetStorageStrategy(),
        assetPreviewStrategy: new NoAssetPreviewStrategy(),
        permittedFileTypes: ['image/*', 'video/*', 'audio/*', '.pdf'],
        uploadMaxFileSize: 20971520,
    },
    dbConnectionOptions: {
        timezone: 'Z',
        type: 'mysql',
    },
    entityOptions: {
        entityIdStrategy: new AutoIncrementIdStrategy(),
        moneyStrategy: new DefaultMoneyStrategy(),
        entityDuplicators: defaultEntityDuplicators,
        entityInterceptors: [],
        storeCacheTtl: 30000,
        zoneCacheTtl: 30000,
        taxRateCacheTtl: 30000,
        metadataModifiers: [],
        timestampColumnType: 'timestamptz',
        slugStrategy: new DefaultSlugStrategy(),
    },
    promotionOptions: {
        promotionConditions: defaultPromotionConditions,
        promotionActions: defaultPromotionActions,
    },
    shippingOptions: {
        shippingEligibilityCheckers: [defaultShippingEligibilityChecker],
        shippingCalculators: [defaultShippingCalculator],
        shippingLineAssignmentStrategy: new DefaultShippingLineAssignmentStrategy(),
        process: [defaultFulfillmentProcess],
        fulfillmentHandlers: [manualFulfillmentHandler],
    },
    orderOptions: {
        orderItemsLimit: 999,
        orderLineItemsLimit: 999,
        orderItemPriceCalculationStrategy: new DefaultOrderItemPriceCalculationStrategy(),
        orderPricingStrategy: new DefaultOrderPricingStrategy(),
        roundingPartLimit: (ctx, order, defaultLimit) => defaultLimit,
        mergeStrategy: new MergeOrdersStrategy(),
        checkoutMergeStrategy: new UseGuestStrategy(),
        process: [defaultOrderProcess],
        stockAllocationStrategy: new DefaultStockAllocationStrategy(),
        stockReservationStrategy: new CartHoldStockReservationStrategy(),
        orderCodeStrategy: new DefaultOrderCodeStrategy(),
        orderByCodeAccessStrategy: new DefaultOrderByCodeAccessStrategy('2h'),
        changedPriceHandlingStrategy: new DefaultChangedPriceHandlingStrategy(),
        orderLineDiscountDistributionStrategy: new DefaultOrderLineDiscountDistributionStrategy(),
        orderPlacedStrategy: new DefaultOrderPlacedStrategy(),
        activeOrderStrategy: [new DefaultActiveOrderStrategy()],
        orderSellerStrategy: new DefaultOrderSellerStrategy(),
        guestCheckoutStrategy: new DefaultGuestCheckoutStrategy(),
        orderInterceptors: [],
        orderRecalculationStrategy: new NoOrderRecalculationStrategy(),
        promotionFreezeStrategy: new DefaultPromotionFreezeStrategy(),
    },
    paymentOptions: {
        paymentMethodEligibilityCheckers: [],
        paymentMethodHandlers: [],
        process: [defaultPaymentProcess],
        refundProcess: [defaultRefundProcess],
        refundDestinations: [],
    },
    taxOptions: {
        taxZoneStrategy: new DefaultTaxZoneStrategy(),
        taxLineCalculationStrategy: new DefaultTaxLineCalculationStrategy(),
        taxRounding: 'line',
    },
    importExportOptions: {
        importAssetsDir: __dirname,
        assetImportStrategy: new DefaultAssetImportStrategy(),
    },
    jobQueueOptions: {
        jobQueueStrategy: new InMemoryJobQueueStrategy(),
        jobBufferStorageStrategy: new InMemoryJobBufferStorageStrategy(),
        activeQueues: [],
        prefix: '',
    },
    schedulerOptions: {
        schedulerStrategy: new NoopSchedulerStrategy(),
        tasks: [
            cleanSessionsTask,
            cleanOrphanedSettingsStoreTask,
            priceListValidityTask,
            cleanStockReservationsTask,
        ],
        runTasksInWorkerOnly: true,
    },
    customFields: {
        Address: [],
        Administrator: [],
        ApiKey: [],
        Asset: [],
        Channel: [],
        Collection: [],
        Customer: [],
        CustomerGroup: [],
        Facet: [],
        FacetValue: [],
        Fulfillment: [],
        GlobalSettings: [],
        HistoryEntry: [],
        Listing: [],
        Market: [],
        Order: [],
        OrderLine: [],
        Payment: [],
        PaymentMethod: [],
        Product: [],
        ProductOption: [],
        ProductOptionGroup: [],
        ProductVariant: [],
        PriceList: [],
        PriceListEntry: [],
        Promotion: [],
        Refund: [],
        Region: [],
        Role: [],
        SalesChannel: [],
        Seller: [],
        Session: [],
        ShippingLine: [],
        ShippingMethod: [],
        StockLevel: [],
        StockLocation: [],
        StockMovement: [],
        Store: [],
        TaxCategory: [],
        TaxRate: [],
        User: [],
        Zone: [],
    },
    settingsStoreFields: {},
    plugins: [],
    systemOptions: {
        cacheStrategy: new InMemoryCacheStrategy({ cacheSize: 10_000 }),
        errorHandlers: [],
        instrumentationStrategy: new NoopInstrumentationStrategy(),
        encryptionStrategy: new DefaultEncryptionStrategy(),
        secretAccessStrategy: new PermissionSecretAccessStrategy(),
        storeReadinessChecks: defaultStoreReadinessChecks(),
    },
};

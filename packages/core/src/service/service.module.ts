import { Module } from '@nestjs/common';

import { CacheModule } from '../cache/cache.module';
import { ConfigModule } from '../config/config.module';
import { ConnectionModule } from '../connection/connection.module';
import { EventBusModule } from '../event-bus/event-bus.module';
import { JobQueueModule } from '../job-queue/job-queue.module';
import { SchedulerModule } from '../scheduler/scheduler.module';

import { ActiveOrderService } from './helpers/active-order/active-order.service';
import { ConfigArgService } from './helpers/config-arg/config-arg.service';
import { CustomFieldRelationService } from './helpers/custom-field-relation/custom-field-relation.service';
import { CustomerStoreLinkService } from './helpers/customer-store-link/customer-store-link.service';
import { EncryptionKeyVerifierService } from './helpers/encryption-key-verifier/encryption-key-verifier.service';
import { EntityDuplicatorService } from './helpers/entity-duplicator/entity-duplicator.service';
import { EntityHydrator } from './helpers/entity-hydrator/entity-hydrator.service';
import { EntityLoaderService } from './helpers/entity-loader/entity-loader.service';
import { EntitySlugService } from './helpers/entity-slug.service';
import { ExternalAuthenticationService } from './helpers/external-authentication/external-authentication.service';
import { FacetValueChecker } from './helpers/facet-value-checker/facet-value-checker';
import { FulfillmentStateMachine } from './helpers/fulfillment-state-machine/fulfillment-state-machine';
import { ListQueryBuilder } from './helpers/list-query-builder/list-query-builder';
import { LocaleStringHydrator } from './helpers/locale-string-hydrator/locale-string-hydrator';
import { MarketOfferResolver } from './helpers/market-offer-resolver/market-offer-resolver';
import { OrderMarketFollower } from './helpers/order-market-follower/order-market-follower';
import { OrderMerger } from './helpers/order-merger/order-merger';
import { OrderModifier } from './helpers/order-modifier/order-modifier';
import { OrderPricingRunner } from './helpers/order-pricing/order-pricing-runner';
import { OrderTaxTargetResolver } from './helpers/order-pricing/order-tax-target-resolver';
import { OrderPurchasabilityChecker } from './helpers/order-purchasability/order-purchasability-checker';
import { OrderSplitter } from './helpers/order-splitter/order-splitter';
import { OrderStateMachine } from './helpers/order-state-machine/order-state-machine';
import { OverpaymentRefunder } from './helpers/overpayment-refunder/overpayment-refunder';
import { OwnerAccessChecker } from './helpers/owner-access-checker/owner-access-checker';
import { PasswordCipher } from './helpers/password-cipher/password-cipher';
import { PaymentStateMachine } from './helpers/payment-state-machine/payment-state-machine';
import { BasePriceSummaryService } from './helpers/price-list/base-price-summary.service';
import { BasePriceService } from './helpers/price-list/base-price.service';
import { PriceListValidityService } from './helpers/price-list/price-list-validity.service';
import { PricePreview } from './helpers/price-preview/price-preview';
import { PriceResolver } from './helpers/price-resolver/price-resolver';
import { ProductPriceApplicator } from './helpers/product-price-applicator/product-price-applicator';
import { RefundStateMachine } from './helpers/refund-state-machine/refund-state-machine';
import { RequestContextService } from './helpers/request-context/request-context.service';
import { RolePermissionResolver } from './helpers/role-permission-resolver/role-permission-resolver';
import { ScopeSummaryService } from './helpers/scope/scope-summary.service';
import { SeedSentinelService } from './helpers/seed-sentinel/seed-sentinel.service';
import { SettingsStoreService } from './helpers/settings-store/settings-store.service';
import { ShippingCalculator } from './helpers/shipping-calculator/shipping-calculator';
import { SlugValidator } from './helpers/slug-validator/slug-validator';
import { SlugService } from './helpers/slug.service';
import { StoreAssignmentService } from './helpers/store-assignment/store-assignment.service';
import { StoreCustomFieldService } from './helpers/store-custom-field/store-custom-field.service';
import { StoreEnabledChecker } from './helpers/store-enabled-checker/store-enabled-checker';
import { StoreLinkService } from './helpers/store-link/store-link.service';
import { StoredMediaService } from './helpers/stored-media/stored-media.service';
import { TranslatableSaver } from './helpers/translatable-saver/translatable-saver';
import { TranslatorService } from './helpers/translator/translator.service';
import { VerificationTokenGenerator } from './helpers/verification-token-generator/verification-token-generator';
import { InitializerService } from './initializer.service';
import { AdministratorService } from './services/administrator.service';
import { ApiKeyService } from './services/api-key.service';
import { AssetService } from './services/asset.service';
import { AuthService } from './services/auth.service';
import { BuyerIdentityService } from './services/buyer-identity.service';
import { BuyerTargetService } from './services/buyer-target.service';
import { BuyerVisibilityService } from './services/buyer-visibility.service';
import { CollectionService } from './services/collection.service';
import { CountryService } from './services/country.service';
import { CustomerGroupService } from './services/customer-group.service';
import { CustomerImpersonationService } from './services/customer-impersonation.service';
import { CustomerPoolService } from './services/customer-pool.service';
import { CustomerService } from './services/customer.service';
import { FacetValueService } from './services/facet-value.service';
import { FacetService } from './services/facet.service';
import { FulfillmentService } from './services/fulfillment.service';
import { GlobalSettingsService } from './services/global-settings.service';
import { HistoryService } from './services/history.service';
import { ListingService } from './services/listing.service';
import { MarketService } from './services/market.service';
import { OrderTestingService } from './services/order-testing.service';
import { OrderService } from './services/order.service';
import { PaymentMethodService } from './services/payment-method.service';
import { PaymentService } from './services/payment.service';
import { PriceListService } from './services/price-list.service';
import { ProductOptionGroupService } from './services/product-option-group.service';
import { ProductOptionService } from './services/product-option.service';
import { ProductVariantService } from './services/product-variant.service';
import { ProductService } from './services/product.service';
import { PromotionService } from './services/promotion.service';
import { ProvinceService } from './services/province.service';
import { RoleAssignmentService } from './services/role-assignment.service';
import { RoleService } from './services/role.service';
import { SalesChannelService } from './services/sales-channel.service';
import { SearchService } from './services/search.service';
import { SellerService } from './services/seller.service';
import { SessionService } from './services/session.service';
import { ShippingMethodService } from './services/shipping-method.service';
import { StockLevelService } from './services/stock-level.service';
import { StockLocationService } from './services/stock-location.service';
import { StockMovementService } from './services/stock-movement.service';
import { StockReservationService } from './services/stock-reservation.service';
import { StoreListingService } from './services/store-listing.service';
import { StoreReadinessService } from './services/store-readiness.service';
import { StoreService } from './services/store.service';
import { TagService } from './services/tag.service';
import { TaxCategoryService } from './services/tax-category.service';
import { TaxRateService } from './services/tax-rate.service';
import { UserService } from './services/user.service';
import { ZoneService } from './services/zone.service';

const services = [
    AdministratorService,
    ApiKeyService,
    AssetService,
    AuthService,
    CollectionService,
    CountryService,
    CustomerGroupService,
    CustomerImpersonationService,
    CustomerService,
    EntitySlugService,
    FacetService,
    FacetValueService,
    FulfillmentService,
    GlobalSettingsService,
    HistoryService,
    OrderService,
    OrderTestingService,
    PaymentService,
    PaymentMethodService,
    PriceListService,
    ProductOptionGroupService,
    ProductOptionService,
    ProductService,
    ProductVariantService,
    PromotionService,
    ProvinceService,
    RoleAssignmentService,
    RoleService,
    SearchService,
    MarketService,
    StoreService,
    SalesChannelService,
    ListingService,
    StoreListingService,
    SellerService,
    CustomerPoolService,
    SessionService,
    ShippingMethodService,
    BuyerIdentityService,
    BuyerTargetService,
    BuyerVisibilityService,
    SlugService,
    StockLevelService,
    StockLocationService,
    StoreReadinessService,
    StockMovementService,
    StockReservationService,
    TagService,
    TaxCategoryService,
    TaxRateService,
    UserService,
    ZoneService,
];

const helpers = [
    TranslatableSaver,
    PasswordCipher,
    OrderTaxTargetResolver,
    OrderPricingRunner,
    OrderStateMachine,
    FulfillmentStateMachine,
    OrderMerger,
    OrderMarketFollower,
    OrderModifier,
    OrderPurchasabilityChecker,
    OverpaymentRefunder,
    OrderSplitter,
    PaymentStateMachine,
    ListQueryBuilder,
    ShippingCalculator,
    VerificationTokenGenerator,
    RefundStateMachine,
    ConfigArgService,
    SlugValidator,
    ExternalAuthenticationService,
    CustomFieldRelationService,
    LocaleStringHydrator,
    ActiveOrderService,
    ProductPriceApplicator,
    MarketOfferResolver,
    PriceResolver,
    PricePreview,
    BasePriceService,
    BasePriceSummaryService,
    EntityHydrator,
    RequestContextService,
    RolePermissionResolver,
    CustomerStoreLinkService,
    StoreLinkService,
    StoreCustomFieldService,
    StoreEnabledChecker,
    OwnerAccessChecker,
    EntityLoaderService,
    StoreAssignmentService,
    ScopeSummaryService,
    TranslatorService,
    EntityDuplicatorService,
    FacetValueChecker,
    SettingsStoreService,
    PriceListValidityService,
    EncryptionKeyVerifierService,
    SeedSentinelService,
    StoredMediaService,
];

/**
 * The ServiceCoreModule is imported internally by the ServiceModule. It is arranged in this way so that
 * there is only a single instance of this module being instantiated, and thus the lifecycle hooks will
 * only run a single time.
 */
@Module({
    imports: [ConnectionModule, ConfigModule, EventBusModule, CacheModule, JobQueueModule, SchedulerModule],
    providers: [...services, ...helpers, InitializerService],
    exports: [...services, ...helpers],
})
export class ServiceCoreModule {}

/**
 * The ServiceModule is responsible for the service layer, i.e. accessing the database
 * and implementing the main business logic of the application.
 *
 * The exported providers are used in the ApiModule, which is responsible for parsing requests
 * into a format suitable for the service layer logic.
 */
@Module({
    imports: [ServiceCoreModule],
    exports: [ServiceCoreModule],
})
export class ServiceModule {}

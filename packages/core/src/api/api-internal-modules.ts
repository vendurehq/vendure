import { Module } from '@nestjs/common';

import { CacheModule } from '../cache/cache.module';
import { ConfigModule } from '../config/config.module';
import { ConnectionModule } from '../connection/connection.module';
import { DataImportModule } from '../data-import/data-import.module';
import { JobQueueModule } from '../job-queue/job-queue.module';
import { createDynamicGraphQlModulesForPlugins } from '../plugin/dynamic-plugin-api.module';
import { SchedulerModule } from '../scheduler/scheduler.module';
import { ServiceModule } from '../service/service.module';

import { ConfigurableOperationCodec } from './common/configurable-operation-codec';
import { CustomFieldRelationResolverService } from './common/custom-field-relation-resolver.service';
import { IdArgumentDecoder } from './common/id-argument-decoder';
import { IdCodecService } from './common/id-codec.service';
import { PurchasableBuyerArg } from './common/purchasable-buyer-arg';
import { SellerLoader } from './common/seller-loader';
import { AdministratorResolver } from './resolvers/admin/administrator.resolver';
import { ApiKeyResolver } from './resolvers/admin/api-key.resolver';
import { AssetResolver } from './resolvers/admin/asset.resolver';
import { AuthResolver } from './resolvers/admin/auth.resolver';
import { CollectionResolver } from './resolvers/admin/collection.resolver';
import { CountryResolver } from './resolvers/admin/country.resolver';
import { CustomerGroupResolver } from './resolvers/admin/customer-group.resolver';
import { CustomerImpersonationResolver } from './resolvers/admin/customer-impersonation.resolver';
import { CustomerPoolResolver } from './resolvers/admin/customer-pool.resolver';
import { CustomerResolver } from './resolvers/admin/customer.resolver';
import { DraftOrderResolver } from './resolvers/admin/draft-order.resolver';
import { DuplicateEntityResolver } from './resolvers/admin/duplicate-entity.resolver';
import { FacetResolver } from './resolvers/admin/facet.resolver';
import { GlobalSettingsResolver } from './resolvers/admin/global-settings.resolver';
import { ImportResolver } from './resolvers/admin/import.resolver';
import { JobResolver } from './resolvers/admin/job.resolver';
import { ListingResolver } from './resolvers/admin/listing.resolver';
import { MarketResolver } from './resolvers/admin/market.resolver';
import { OrderResolver } from './resolvers/admin/order.resolver';
import { PaymentMethodResolver } from './resolvers/admin/payment-method.resolver';
import { PriceListResolver } from './resolvers/admin/price-list.resolver';
import { ProductOptionResolver } from './resolvers/admin/product-option.resolver';
import { ProductResolver } from './resolvers/admin/product.resolver';
import { PromotionResolver } from './resolvers/admin/promotion.resolver';
import { RoleAssignmentResolver } from './resolvers/admin/role-assignment.resolver';
import { RoleResolver } from './resolvers/admin/role.resolver';
import { SalesChannelResolver } from './resolvers/admin/sales-channel.resolver';
import { ScheduledTaskResolver } from './resolvers/admin/scheduled-task.resolver';
import { SearchResolver } from './resolvers/admin/search.resolver';
import { SellerResolver } from './resolvers/admin/seller.resolver';
import { SettingsStoreAdminResolver } from './resolvers/admin/settings-store.resolver';
import { ShippingMethodResolver } from './resolvers/admin/shipping-method.resolver';
import { SlugResolver } from './resolvers/admin/slug.resolver';
import { StockLocationResolver } from './resolvers/admin/stock-location.resolver';
import { StockReservationResolver } from './resolvers/admin/stock-reservation.resolver';
import { StoreListingResolver } from './resolvers/admin/store-listing.resolver';
import { StoreReadinessResolver } from './resolvers/admin/store-readiness.resolver';
import { StoreResolver } from './resolvers/admin/store.resolver';
import { TagResolver } from './resolvers/admin/tag.resolver';
import { TaxCategoryResolver } from './resolvers/admin/tax-category.resolver';
import { TaxRateResolver } from './resolvers/admin/tax-rate.resolver';
import { ZoneResolver } from './resolvers/admin/zone.resolver';
import {
    AdministratorEntityResolver,
    AdministratorInviteEntityResolver,
} from './resolvers/entity/administrator-entity.resolver';
import { AssetEntityResolver } from './resolvers/entity/asset-entity.resolver';
import {
    AssetAdminEntityResolver,
    CollectionAdminEntityResolver,
    FacetAdminEntityResolver,
} from './resolvers/entity/catalog-owner-admin-entity.resolver';
import { CollectionEntityResolver } from './resolvers/entity/collection-entity.resolver';
import { ConfigurableOperationEntityResolver } from './resolvers/entity/configurable-operation-entity.resolver';
import { CountryEntityResolver } from './resolvers/entity/country-entity.resolver';
import {
    CustomerAdminEntityResolver,
    CustomerEntityResolver,
} from './resolvers/entity/customer-entity.resolver';
import {
    CustomerGroupAdminEntityResolver,
    CustomerGroupEntityResolver,
} from './resolvers/entity/customer-group-entity.resolver';
import { FacetEntityResolver } from './resolvers/entity/facet-entity.resolver';
import { FacetValueEntityResolver } from './resolvers/entity/facet-value-entity.resolver';
import {
    FulfillmentAdminEntityResolver,
    FulfillmentEntityResolver,
} from './resolvers/entity/fulfillment-entity.resolver';
import { FulfillmentLineEntityResolver } from './resolvers/entity/fulfillment-line-entity.resolver';
import { JobEntityResolver } from './resolvers/entity/job-entity.resolver';
import { ListingEntityResolver } from './resolvers/entity/listing-entity.resolver';
import { MarketAdminEntityResolver, MarketEntityResolver } from './resolvers/entity/market-entity.resolver';
import { OfferEntityResolver } from './resolvers/entity/offer-entity.resolver';
import { OrderAdminEntityResolver, OrderEntityResolver } from './resolvers/entity/order-entity.resolver';
import { OrderLineEntityResolver } from './resolvers/entity/order-line-entity.resolver';
import { OrderLineGroupEntityResolver } from './resolvers/entity/order-line-group-entity.resolver';
import {
    OrderShopEntityResolver,
    SellerOrderEntityResolver,
} from './resolvers/entity/order-shop-entity.resolver';
import {
    PaymentAdminEntityResolver,
    PaymentEntityResolver,
} from './resolvers/entity/payment-entity.resolver';
import { PaymentMethodAdminEntityResolver } from './resolvers/entity/payment-method-entity.resolver';
import {
    PriceListAdminEntityResolver,
    PriceListEntryAdminEntityResolver,
    VariantBasePriceSummaryAdminEntityResolver,
} from './resolvers/entity/price-list-entity.resolver';
import {
    ProductAdminEntityResolver,
    ProductEntityResolver,
} from './resolvers/entity/product-entity.resolver';
import { ProductOptionEntityResolver } from './resolvers/entity/product-option-entity.resolver';
import {
    ProductOptionGroupAdminEntityResolver,
    ProductOptionGroupEntityResolver,
} from './resolvers/entity/product-option-group-entity.resolver';
import {
    ProductVariantAdminEntityResolver,
    ProductVariantEntityResolver,
} from './resolvers/entity/product-variant-entity.resolver';
import { PromotionAdminEntityResolver } from './resolvers/entity/promotion-entity.resolver';
import { RefundEntityResolver } from './resolvers/entity/refund-entity.resolver';
import { RefundLineEntityResolver } from './resolvers/entity/refund-line-entity.resolver';
import { RoleAssignmentEntityResolver } from './resolvers/entity/role-assignment-entity.resolver';
import { RoleEntityResolver } from './resolvers/entity/role-entity.resolver';
import {
    SalesChannelAdminEntityResolver,
    SalesChannelEntityResolver,
} from './resolvers/entity/sales-channel-entity.resolver';
import { SearchResultEntityResolver } from './resolvers/entity/search-result-entity.resolver';
import { SellerAdminEntityResolver } from './resolvers/entity/seller-admin-entity.resolver';
import { ShippingLineEntityResolver } from './resolvers/entity/shipping-line-entity.resolver';
import { ShippingMethodAdminEntityResolver } from './resolvers/entity/shipping-method-admin-entity.resolver';
import { ShippingMethodEntityResolver } from './resolvers/entity/shipping-method-entity.resolver';
import { ShippingMethodQuoteEntityResolver } from './resolvers/entity/shipping-method-quote-entity.resolver';
import { StockLevelAdminEntityResolver } from './resolvers/entity/stock-level-entity.resolver';
import { StockLocationAdminEntityResolver } from './resolvers/entity/stock-location-entity.resolver';
import {
    ActiveScopeEntityResolver,
    StoreAdminEntityResolver,
    StoreEntityResolver,
} from './resolvers/entity/store-entity.resolver';
import { SurchargeEntityResolver } from './resolvers/entity/surcharge-entity.resolver';
import {
    TaxRateAdminEntityResolver,
    TaxRateEntityResolver,
} from './resolvers/entity/tax-rate-entity.resolver';
import { UserAdminEntityResolver, UserEntityResolver } from './resolvers/entity/user-entity.resolver';
import { ZoneAdminEntityResolver, ZoneEntityResolver } from './resolvers/entity/zone-entity.resolver';
import { ShopAuthResolver } from './resolvers/shop/shop-auth.resolver';
import { ShopCustomerResolver } from './resolvers/shop/shop-customer.resolver';
import { ShopActiveScopeResolver, ShopEnvironmentResolver } from './resolvers/shop/shop-environment.resolver';
import { ShopOrderResolver } from './resolvers/shop/shop-order.resolver';
import { ShopPaymentMethodsResolver } from './resolvers/shop/shop-payment-methods.resolver';
import { ShopProductsResolver } from './resolvers/shop/shop-products.resolver';
import { ShopShippingMethodsResolver } from './resolvers/shop/shop-shipping-methods.resolver';

const adminResolvers = [
    AdministratorResolver,
    ApiKeyResolver,
    AssetResolver,
    AuthResolver,
    CollectionResolver,
    CountryResolver,
    CustomerGroupResolver,
    CustomerImpersonationResolver,
    CustomerResolver,
    DraftOrderResolver,
    DuplicateEntityResolver,
    FacetResolver,
    GlobalSettingsResolver,
    ImportResolver,
    JobResolver,
    SettingsStoreAdminResolver,
    OrderResolver,
    PaymentMethodResolver,
    PriceListResolver,
    ProductOptionResolver,
    ProductResolver,
    PromotionResolver,
    RoleAssignmentResolver,
    RoleResolver,
    SearchResolver,
    ScheduledTaskResolver,
    ShippingMethodResolver,
    SlugResolver,
    StockLocationResolver,
    StockReservationResolver,
    StoreReadinessResolver,
    TagResolver,
    TaxCategoryResolver,
    TaxRateResolver,
    MarketResolver,
    StoreResolver,
    SalesChannelResolver,
    ListingResolver,
    StoreListingResolver,
    SellerResolver,
    CustomerPoolResolver,
    ZoneResolver,
];

const shopResolvers = [
    ShopAuthResolver,
    ShopCustomerResolver,
    ShopOrderResolver,
    ShopProductsResolver,
    ShopEnvironmentResolver,
    ShopActiveScopeResolver,
    ShopPaymentMethodsResolver,
    ShopShippingMethodsResolver,
];

export const entityResolvers = [
    AssetEntityResolver,
    CollectionEntityResolver,
    ConfigurableOperationEntityResolver,
    CountryEntityResolver,
    CustomerEntityResolver,
    CustomerGroupEntityResolver,
    FacetEntityResolver,
    FacetValueEntityResolver,
    FulfillmentEntityResolver,
    FulfillmentLineEntityResolver,
    OrderEntityResolver,
    OrderLineEntityResolver,
    OrderLineGroupEntityResolver,
    PaymentEntityResolver,
    ProductEntityResolver,
    ProductOptionEntityResolver,
    ProductOptionGroupEntityResolver,
    ProductVariantEntityResolver,
    OfferEntityResolver,
    RefundEntityResolver,
    RefundLineEntityResolver,
    SearchResultEntityResolver,
    ShippingLineEntityResolver,
    ShippingMethodQuoteEntityResolver,
    SurchargeEntityResolver,
    UserEntityResolver,
    TaxRateEntityResolver,
    ShippingMethodEntityResolver,
    ZoneEntityResolver,
    MarketEntityResolver,
    StoreEntityResolver,
    SalesChannelEntityResolver,
];

export const adminEntityResolvers = [
    MarketAdminEntityResolver,
    StoreAdminEntityResolver,
    ActiveScopeEntityResolver,
    SalesChannelAdminEntityResolver,
    ListingEntityResolver,
    RoleAssignmentEntityResolver,
    RoleEntityResolver,
    UserAdminEntityResolver,
    AdministratorEntityResolver,
    AdministratorInviteEntityResolver,
    CustomerAdminEntityResolver,
    CustomerGroupAdminEntityResolver,
    OrderAdminEntityResolver,
    FulfillmentAdminEntityResolver,
    PaymentAdminEntityResolver,
    PriceListAdminEntityResolver,
    PriceListEntryAdminEntityResolver,
    VariantBasePriceSummaryAdminEntityResolver,
    ProductVariantAdminEntityResolver,
    ProductAdminEntityResolver,
    ProductOptionGroupAdminEntityResolver,
    StockLevelAdminEntityResolver,
    JobEntityResolver,
    TaxRateAdminEntityResolver,
    ZoneAdminEntityResolver,
    PaymentMethodAdminEntityResolver,
    PromotionAdminEntityResolver,
    SellerAdminEntityResolver,
    ShippingMethodAdminEntityResolver,
    StockLocationAdminEntityResolver,
    CollectionAdminEntityResolver,
    FacetAdminEntityResolver,
    AssetAdminEntityResolver,
];

export const shopEntityResolvers = [OrderShopEntityResolver, SellerOrderEntityResolver];

/**
 * The internal module containing some shared providers used by more than
 * one API module.
 */
@Module({
    imports: [ConfigModule, ServiceModule, CacheModule, ConnectionModule.forRoot()],
    providers: [
        IdCodecService,
        IdArgumentDecoder,
        PurchasableBuyerArg,
        SellerLoader,
        ConfigurableOperationCodec,
        CustomFieldRelationResolverService,
    ],
    exports: [
        IdCodecService,
        IdArgumentDecoder,
        PurchasableBuyerArg,
        SellerLoader,
        CacheModule,
        ConfigModule,
        ConfigurableOperationCodec,
        CustomFieldRelationResolverService,
        ServiceModule,
        ConnectionModule.forRoot(),
    ],
})
export class ApiSharedModule {}

/**
 * The internal module containing the Admin GraphQL API resolvers
 */
@Module({
    imports: [
        ApiSharedModule,
        JobQueueModule,
        SchedulerModule,
        DataImportModule,
        ...createDynamicGraphQlModulesForPlugins('admin'),
    ],
    providers: [...adminResolvers, ...entityResolvers, ...adminEntityResolvers],
    exports: [...adminResolvers],
})
export class AdminApiModule {}

/**
 * The internal module containing the Shop GraphQL API resolvers
 */
@Module({
    imports: [ApiSharedModule, ...createDynamicGraphQlModulesForPlugins('shop')],
    providers: [...shopResolvers, ...entityResolvers, ...shopEntityResolvers],
    exports: [...shopResolvers],
})
export class ShopApiModule {}

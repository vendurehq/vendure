import { Injectable } from '@nestjs/common';
import { OwnerKind, Permission, PriceListEntryType } from '@vendure/common/lib/generated-types';
import { normalizeString } from '@vendure/common/lib/normalize-string';
import { ID } from '@vendure/common/lib/shared-types';
import {
    AdministratorService,
    Channel,
    ChannelService,
    ConfigService,
    CurrencyCode,
    defaultShippingCalculator,
    InternalServerError,
    isGraphQlErrorResult,
    ListingEvent,
    ListingService,
    ListingStatus,
    Logger,
    manualFulfillmentHandler,
    PriceList,
    PriceListEntry,
    PriceListService,
    ProductVariant,
    ProductVariantService,
    RequestContext,
    RequestContextService,
    RoleService,
    Seller,
    SellerService,
    ShippingMethodService,
    StockLocationService,
    TaxSetting,
    TransactionalConnection,
    User,
} from '@vendure/core';

import { multivendorShippingEligibilityChecker } from '../config/mv-shipping-eligibility-checker';
import { RegisterSellerInput } from '../types';

@Injectable()
export class MultivendorService {
    constructor(
        private administratorService: AdministratorService,
        private sellerService: SellerService,
        private roleService: RoleService,
        private channelService: ChannelService,
        private shippingMethodService: ShippingMethodService,
        private configService: ConfigService,
        private stockLocationService: StockLocationService,
        private requestContextService: RequestContextService,
        private connection: TransactionalConnection,
        private priceListService: PriceListService,
        private productVariantService: ProductVariantService,
        private listingService: ListingService,
    ) {}

    /**
     * Registers a Seller of the marketplace: the Seller with its own warehouse, base price list and
     * shipping method, an Administrator for it, and its offers on the given variants in the Store
     * of the request, the marketplace. The Seller's offers are its Listings in that Store.
     */
    async registerNewSeller(ctx: RequestContext, input: RegisterSellerInput): Promise<Seller> {
        const superAdminCtx = await this.getSuperAdminContext(ctx);
        const defaultChannel = await this.channelService.getDefaultChannel(superAdminCtx);
        const seller = await this.sellerService.create(superAdminCtx, {
            name: input.shopName,
            customFields: {
                // This simulates a connection to a payment provider,
                // which would supply the connected account ID.
                // In this case we just use a pseudo-random string
                connectedAccountId: Math.random().toString(30).substring(3),
            },
        });
        await this.createSellerAdministrator(superAdminCtx, input, seller);
        await this.createSellerShippingMethod(superAdminCtx, input.shopName, seller.id);
        await this.createSellerStockLocation(superAdminCtx, input.shopName, seller.id);
        await this.createSellerBaseList(
            superAdminCtx,
            seller.id,
            defaultChannel.defaultCurrencyCode,
            defaultChannel.pricesIncludeTax,
        );
        await this.createSellerListings(superAdminCtx, seller.id, ctx.storeId, input.productVariantIds ?? []);
        return seller;
    }

    /**
     * The Seller's offers in the marketplace Store, as `PENDING` Listings. An admin of the Store
     * approves each with the `setListingStatus` mutation, which also prices the offer (see
     * `copyShopPriceToSellerOffer()`). This mutation is public, so it must never approve offers
     * itself: a real marketplace reviews them first.
     */
    private async createSellerListings(
        ctx: RequestContext,
        sellerId: ID,
        storeId: ID,
        productVariantIds: ID[],
    ) {
        for (const productVariantId of productVariantIds) {
            await this.listingService.create(ctx, { productVariantId, storeId, sellerId });
        }
    }

    /**
     * When a Store approves a Seller's Listing, prices the Seller's offer as the shop prices the
     * variant in that Store, unless the Seller's base list already has a price for it. A Seller's
     * offer is priced from the Seller's own lists, so without a price it can't be bought. A real
     * marketplace would let the Seller set its prices instead.
     */
    async copyShopPriceToSellerOffer(event: ListingEvent): Promise<void> {
        if (!event.seller || event.status.after !== ListingStatus.APPROVED) {
            return;
        }
        const sellerId = event.seller.id;
        // A context of the Listing's Store, without a User, which may write the Seller's lists
        const storeChannel = await this.connection.rawConnection
            .getRepository(Channel)
            .findOne({ where: { id: event.store.id }, relations: { defaultTaxZone: true } });
        if (!storeChannel) {
            return;
        }
        const ctx = await this.requestContextService.create({
            apiType: 'admin',
            channelOrToken: storeChannel,
        });
        const variant = await this.connection.getRepository(ctx, ProductVariant).findOne({
            where: { id: event.productVariant.id },
            relations: { taxCategory: true },
        });
        if (!variant) {
            return;
        }
        const shopVariant = await this.productVariantService.applyChannelPriceAndTax(variant, ctx);
        if (shopVariant.listPrice == null) {
            return;
        }
        const currencyCode = ctx.requireCurrencyCode();
        const list =
            (await this.findSellerBaseList(ctx, sellerId, currencyCode)) ??
            (await this.createSellerBaseList(ctx, sellerId, currencyCode, shopVariant.listPriceIncludesTax));
        const existing = await this.connection.getRepository(ctx, PriceListEntry).findOne({
            where: { priceListId: list.id, productVariantId: variant.id, minQuantity: 1 },
        });
        if (existing) {
            return;
        }
        // The shop's price, with or without tax as the Seller's list holds its prices
        const listIncludesTax = list.pricesIncludeTax ?? shopVariant.listPriceIncludesTax;
        const taxRate = shopVariant.taxRateApplied;
        const price =
            listIncludesTax === shopVariant.listPriceIncludesTax
                ? shopVariant.listPrice
                : listIncludesTax
                  ? Math.round(taxRate.grossPriceOf(shopVariant.listPrice))
                  : Math.round(taxRate.netPriceOf(shopVariant.listPrice));
        await this.priceListService.upsertEntries(ctx, list.id, [
            { productVariantId: variant.id, type: PriceListEntryType.FIXED_PRICE, price },
        ]);
        Logger.verbose(`Priced the offer of Seller ${String(sellerId)} for variant ${String(variant.id)}`);
    }

    private findSellerBaseList(ctx: RequestContext, sellerId: ID, currencyCode: CurrencyCode) {
        return this.connection.getRepository(ctx, PriceList).findOne({
            where: { ownerSellerId: sellerId, isBase: true, currencyCode },
        });
    }

    /**
     * The Seller's base list in a currency, which prices the Seller's offers. Each Seller needs one
     * for every currency it sells in.
     */
    private async createSellerBaseList(
        ctx: RequestContext,
        sellerId: ID,
        currencyCode: CurrencyCode,
        pricesIncludeTax: boolean,
    ): Promise<PriceList> {
        const existing = await this.findSellerBaseList(ctx, sellerId, currencyCode);
        if (existing) {
            return existing;
        }
        return this.priceListService.create(ctx, {
            owner: { kind: OwnerKind.SELLER, sellerId },
            name: `Seller ${String(sellerId)} prices (${currencyCode})`,
            code: `seller-${String(sellerId)}-base-${currencyCode.toLowerCase()}`,
            currencyCode,
            pricesIncludeTax,
            isBase: true,
        });
    }

    /**
     * The Seller's own shipping method, which ships only the Seller's lines. A Seller's method is
     * assigned to no Channel: it is offered wherever the Seller's lines are.
     */
    private async createSellerShippingMethod(ctx: RequestContext, shopName: string, sellerId: ID) {
        const { shippingEligibilityCheckers, shippingCalculators, fulfillmentHandlers } =
            this.configService.shippingOptions;
        const shopCode = normalizeString(shopName, '-');
        const checker = shippingEligibilityCheckers.find(
            c => c.code === multivendorShippingEligibilityChecker.code,
        );
        const calculator = shippingCalculators.find(c => c.code === defaultShippingCalculator.code);
        const fulfillmentHandler = fulfillmentHandlers.find(h => h.code === manualFulfillmentHandler.code);
        if (!checker) {
            throw new InternalServerError(
                'Could not find a suitable ShippingEligibilityChecker for the seller',
            );
        }
        if (!calculator) {
            throw new InternalServerError('Could not find a suitable ShippingCalculator for the seller');
        }
        if (!fulfillmentHandler) {
            throw new InternalServerError('Could not find a suitable FulfillmentHandler for the seller');
        }
        await this.shippingMethodService.create(ctx, {
            code: `${shopCode}-shipping`,
            owner: { kind: OwnerKind.SELLER, sellerId },
            checker: {
                code: checker.code,
                arguments: [],
            },
            calculator: {
                code: calculator.code,
                arguments: [
                    { name: 'rate', value: '500' },
                    { name: 'includesTax', value: TaxSetting.auto },
                    { name: 'taxRate', value: '20' },
                ],
            },
            fulfillmentHandler: fulfillmentHandler.code,
            translations: [
                {
                    languageCode: ctx.languageCode,
                    name: `Standard Shipping for ${shopName}`,
                },
            ],
        });
    }

    /**
     * The Seller's own warehouse, from which its lines are allocated. A Seller's StockLocation is
     * assigned to no Channel.
     */
    private async createSellerStockLocation(ctx: RequestContext, shopName: string, sellerId: ID) {
        await this.stockLocationService.create(ctx, {
            name: `${shopName} Warehouse`,
            owner: { kind: OwnerKind.SELLER, sellerId },
        });
    }

    /**
     * An Administrator for the Seller, who signs in to the Dashboard to manage the Seller's shop.
     */
    private async createSellerAdministrator(ctx: RequestContext, input: RegisterSellerInput, seller: Seller) {
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        const shopCode = normalizeString(input.shopName, '-');
        // TODO(v4-channels P6-7): a Seller-scoped role replaces this legacy seller Channel when the plugin moves to Seller and Listing.
        const channel = await this.channelService.create(ctx, {
            code: shopCode,
            sellerId: seller.id,
            token: `${shopCode}-token`,
            defaultCurrencyCode: defaultChannel.defaultCurrencyCode,
            defaultLanguageCode: defaultChannel.defaultLanguageCode,
            pricesIncludeTax: defaultChannel.pricesIncludeTax,
            defaultShippingZoneId: defaultChannel.defaultShippingZone.id,
            defaultTaxZoneId: defaultChannel.defaultTaxZone.id,
        });
        if (isGraphQlErrorResult(channel)) {
            throw new InternalServerError(channel.message);
        }
        const role = await this.roleService.create(ctx, {
            code: `${shopCode}-admin`,
            description: `Administrator of ${input.shopName}`,
            permissions: [
                Permission.CreateCatalog,
                Permission.UpdateCatalog,
                Permission.ReadCatalog,
                Permission.DeleteCatalog,
                Permission.CreateOrder,
                Permission.ReadOrder,
                Permission.UpdateOrder,
                Permission.DeleteOrder,
                Permission.ReadCustomer,
                Permission.ReadPaymentMethod,
                Permission.ReadShippingMethod,
                Permission.ReadPromotion,
                Permission.ReadCountry,
                Permission.ReadZone,
                Permission.CreateCustomer,
                Permission.UpdateCustomer,
                Permission.DeleteCustomer,
                Permission.CreateTag,
                Permission.ReadTag,
                Permission.UpdateTag,
                Permission.DeleteTag,
            ],
        });
        await this.administratorService.create(ctx, {
            firstName: input.seller.firstName,
            lastName: input.seller.lastName,
            emailAddress: input.seller.emailAddress,
            password: input.seller.password,
            // A Store has the id of its Channel
            roleAssignments: [{ roleId: role.id, scope: { kind: OwnerKind.STORE, storeId: channel.id } }],
        });
    }

    private async getSuperAdminContext(ctx: RequestContext): Promise<RequestContext> {
        const { superadminCredentials } = this.configService.authOptions;
        const superAdminUser = await this.connection.getRepository(ctx, User).findOne({
            where: {
                identifier: superadminCredentials.identifier,
            },
        });
        return this.requestContextService.create({
            apiType: 'admin',
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            user: superAdminUser!,
            ctx,
        });
    }
}

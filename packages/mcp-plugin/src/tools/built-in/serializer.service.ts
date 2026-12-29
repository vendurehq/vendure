import { Injectable } from '@nestjs/common';
import {
    ConfigurableOperation,
    ConfigurableOperationDefinition,
    OrderAddress,
    PaymentMethodQuote,
    ShippingMethodQuote,
} from '@vendure/common/lib/generated-types';
import { REDACTED_SECRET_PLACEHOLDER } from '@vendure/common/lib/shared-constants';
import { getGraphQlInputName } from '@vendure/common/lib/shared-utils';
import {
    Address,
    Asset,
    Collection,
    ConfigArgService,
    ConfigDefType,
    ConfigService,
    Country,
    CurrencyCode,
    Customer,
    CustomerGroup,
    CustomFields,
    Fulfillment,
    FulfillmentLine,
    GraphQLErrorResult,
    ID,
    idsAreEqual,
    isGraphQlErrorResult,
    normalizeStructCustomFieldValue,
    Order,
    OrderLine,
    OrderLineGroup,
    OrderService,
    Payment,
    PaymentMethod,
    Product,
    ProductOptionGroup,
    ProductVariant,
    Refund,
    RequestContext,
    Role,
    SalesChannel,
    ShippingMethod,
    StockLevel,
    StockLocation,
    StockReservation,
    Store,
    TaxCategory,
    TaxRate,
    TransactionalConnection,
    userHasPermissionsOnCustomField,
    Zone,
} from '@vendure/core';
import { toDecimalString } from '@vendure/mcp-sdk';
import { In } from 'typeorm';

import { redactArgValue, secretConfigArgsOf } from '../../config-arg-secrets';

/** How much of a product's description a list item keeps; `get_product` has the whole text. */
const LIST_ITEM_DESCRIPTION_LENGTH = 200;

// Every built-in tool that returns an entity goes through this service, so each entity's output
// shape has a single definition. It needs to be injectable because prices need the store's
// configured decimal places, which only ConfigService can provide.
@Injectable()
export class McpToolSerializerService {
    constructor(
        private readonly configService: ConfigService,
        private readonly configArgService: ConfigArgService,
        private readonly connection: TransactionalConnection,
        private readonly orderService: OrderService,
    ) {}

    // Tool results carry the raw whole-number amount as well as this formatted string, so a
    // language model can quote a price without doing the division itself.
    decimal(value: number | undefined | null): string {
        const precision = this.configService.entityOptions.moneyStrategy.precision ?? 2;
        return toDecimalString(value, precision);
    }

    // UTC ISO strings so a language model can compare and quote dates without knowing the server's timezone.
    private isoDate(value: Date | undefined | null): string | null {
        return value ? new Date(value).toISOString() : null;
    }

    variant(ctx: RequestContext, variant: ProductVariant | undefined | null) {
        if (!variant) return null;
        return {
            id: variant.id,
            name: variant.name,
            sku: variant.sku,
            enabled: variant.enabled,
            price: variant.price,
            priceDecimal: this.decimal(variant.price),
            priceWithTax: variant.priceWithTax,
            priceWithTaxDecimal: this.decimal(variant.priceWithTax),
            currencyCode: variant.currencyCode,
            customFields: this.readableCustomFields(ctx, 'ProductVariant', variant.customFields),
        };
    }

    adminVariant(ctx: RequestContext, variant: ProductVariant, stockOnHand: number) {
        return { ...this.variant(ctx, variant), stockOnHand };
    }

    product(ctx: RequestContext, product: Product | undefined | null) {
        if (!product) return null;
        return {
            id: product.id,
            name: product.name,
            slug: product.slug,
            description: product.description,
            enabled: product.enabled,
            featuredAsset: product.featuredAsset ? this.asset(product.featuredAsset) : null,
            customFields: this.readableCustomFields(ctx, 'Product', product.customFields),
        };
    }

    productListItem(product: Product, variants: ProductVariant[]) {
        const description = product.description ?? '';
        return {
            id: product.id,
            name: product.name,
            slug: product.slug,
            description:
                description.length > LIST_ITEM_DESCRIPTION_LENGTH
                    ? `${description.slice(0, LIST_ITEM_DESCRIPTION_LENGTH)}...`
                    : description,
            enabled: product.enabled,
            featuredAsset: product.featuredAsset
                ? { id: product.featuredAsset.id, preview: product.featuredAsset.preview }
                : null,
            priceRange: this.priceRange(variants),
        };
    }

    private priceRange(variants: ProductVariant[]) {
        // A variant with no price has no part in the range
        const prices = variants.map(variant => variant.priceWithTax).filter(price => price != null);
        if (prices.length === 0) return null;
        const min = Math.min(...prices);
        const max = Math.max(...prices);
        return {
            min,
            minDecimal: this.decimal(min),
            max,
            maxDecimal: this.decimal(max),
            currencyCode: variants[0].currencyCode,
        };
    }

    // The option IDs here are what create_variant and update_variant take.
    optionGroup(group: ProductOptionGroup) {
        return {
            id: group.id,
            code: group.code,
            name: group.name,
            options: (group.options ?? []).map(option => ({
                id: option.id,
                code: option.code,
                name: option.name,
            })),
        };
    }

    // stockLocationId is what adjust_stock needs; the name lets an agent tell locations apart.
    stockLevel(level: StockLevel) {
        return {
            stockLocationId: level.stockLocationId,
            stockLocationName: level.stockLocation?.name ?? null,
            stockOnHand: level.stockOnHand,
            stockAllocated: level.stockAllocated,
        };
    }

    stockReservation(reservation: StockReservation) {
        return {
            id: reservation.id,
            quantity: reservation.quantity,
            expiresAt: reservation.expiresAt.toISOString(),
            sellerId: reservation.sellerId ?? null,
            orderId: reservation.orderId ?? null,
            orderLineId: reservation.orderLineId ?? null,
            holder: reservation.holder ?? null,
        };
    }

    collection(collection: Collection | undefined | null) {
        if (!collection) return null;
        return {
            id: collection.id,
            name: collection.name,
            slug: collection.slug,
            description: collection.description,
            featuredAsset: collection.featuredAsset ? this.asset(collection.featuredAsset) : null,
        };
    }

    store(store: Store, defaultSalesChannel?: SalesChannel | null) {
        return {
            id: store.id,
            code: store.code,
            token: (defaultSalesChannel ?? store.defaultSalesChannel)?.token ?? null,
        };
    }

    customer(ctx: RequestContext, customer: Customer | undefined | null, addresses?: Address[]) {
        if (!customer) return null;
        return {
            id: customer.id,
            firstName: customer.firstName,
            lastName: customer.lastName,
            emailAddress: customer.emailAddress,
            phoneNumber: customer.phoneNumber,
            addresses: addresses ? addresses.map(address => this.customerAddress(address)) : undefined,
            customFields: this.readableCustomFields(ctx, 'Customer', customer.customFields),
        };
    }

    private customerAddress(address: Address) {
        return {
            id: address.id,
            ...this.address({
                fullName: address.fullName,
                company: address.company,
                streetLine1: address.streetLine1,
                streetLine2: address.streetLine2,
                city: address.city,
                province: address.province,
                postalCode: address.postalCode,
                // A saved address points at a Country entity, while an order stores the code directly.
                countryCode: address.country?.code,
                phoneNumber: address.phoneNumber,
            }),
            defaultShippingAddress: address.defaultShippingAddress,
            defaultBillingAddress: address.defaultBillingAddress,
        };
    }

    /** A customer group, whose ID is what `add_customer_to_group` takes. */
    customerGroup(group: CustomerGroup) {
        return { id: group.id, name: group.name };
    }

    // Errors are returned directly so the registry can report them as failed tool calls.
    customerOrError(ctx: RequestContext, result: Customer | GraphQLErrorResult) {
        if (!isGraphQlErrorResult(result)) {
            return { customer: this.customer(ctx, result) };
        }
        return { ...result };
    }

    // State and amount together tell a caller whether this payment finished the checkout or left a balance.
    payment(payment: Payment) {
        return {
            id: payment.id,
            method: payment.method,
            amount: payment.amount,
            amountDecimal: this.decimal(payment.amount),
            state: payment.state,
            transactionId: payment.transactionId,
            errorMessage: payment.errorMessage,
            publicMetadata: payment.metadata?.public ?? null,
            refunds: payment.refunds?.map(refund => ({
                id: refund.id,
                state: refund.state,
                total: refund.total,
                totalDecimal: this.decimal(refund.total),
                reason: refund.reason ?? null,
            })),
        };
    }

    fulfillment(fulfillment: Fulfillment, lines: FulfillmentLine[]) {
        return {
            id: fulfillment.id,
            state: fulfillment.state,
            method: fulfillment.method,
            trackingCode: fulfillment.trackingCode,
            lines: lines.map(line => ({ orderLineId: line.orderLineId, quantity: line.quantity })),
        };
    }

    refund(refund: Refund, currencyCode: CurrencyCode) {
        return {
            id: refund.id,
            state: refund.state,
            total: refund.total,
            totalDecimal: this.decimal(refund.total),
            currencyCode,
            reason: refund.reason ?? null,
            paymentId: refund.paymentId,
        };
    }

    private orderAddress(address: OrderAddress | undefined | null) {
        if (!address || Object.keys(address).length === 0) return null;
        return this.address(address);
    }

    private address(address: {
        fullName?: string | null;
        company?: string | null;
        streetLine1?: string | null;
        streetLine2?: string | null;
        city?: string | null;
        province?: string | null;
        postalCode?: string | null;
        countryCode?: string | null;
        phoneNumber?: string | null;
    }) {
        // Null fields are dropped rather than sent as null, to save tokens; an empty string is kept
        // since that's a value someone actually typed in.
        const present: Record<string, string> = {};
        const fields = [
            'fullName',
            'company',
            'streetLine1',
            'streetLine2',
            'city',
            'province',
            'postalCode',
            'countryCode',
            'phoneNumber',
        ] as const;
        for (const field of fields) {
            const value = address[field];
            if (value != null) {
                present[field] = value;
            }
        }
        return present;
    }

    orderNote(entry: { id: ID; data: { note: string }; isPublic: boolean; createdAt: Date }) {
        return {
            id: entry.id,
            text: entry.data.note,
            isPublic: entry.isPublic,
            createdAt: this.isoDate(entry.createdAt),
        };
    }

    async order(ctx: RequestContext, order: Order | undefined | null) {
        if (!order) return null;
        const [serialized] = await this.orders(ctx, [order]);
        return serialized;
    }

    // The kits (OrderLineGroups) are loaded in one query for all the orders, and only for orders
    // which have lines of a kit.
    async orders(ctx: RequestContext, orders: Order[]) {
        const orderIds = orders
            .filter(order => order.lines?.some(line => line.groupId != null))
            .map(order => order.id);
        const groups = orderIds.length
            ? await this.connection
                  .getRepository(ctx, OrderLineGroup)
                  .find({ where: { orderId: In(orderIds) }, order: { id: 'ASC' } })
            : [];
        return Promise.all(
            orders.map(order =>
                this.serializeOrder(
                    ctx,
                    order,
                    groups.filter(group => idsAreEqual(group.orderId, order.id)),
                ),
            ),
        );
    }

    private async serializeOrder(ctx: RequestContext, order: Order, groups: OrderLineGroup[]) {
        return {
            id: order.id,
            code: order.code,
            state: order.state,
            active: order.active,
            total: order.total,
            totalDecimal: this.decimal(order.total),
            totalWithTax: order.totalWithTax,
            totalWithTaxDecimal: this.decimal(order.totalWithTax),
            currencyCode: order.currencyCode,
            totalQuantity: order.totalQuantity,
            createdAt: this.isoDate(order.createdAt),
            updatedAt: this.isoDate(order.updatedAt),
            // Null while the order is still an open cart, set when the customer checks out.
            orderPlacedAt: this.isoDate(order.orderPlacedAt),
            couponCodes: order.couponCodes,
            discounts: order.discounts.map(discount => ({
                adjustmentSource: discount.adjustmentSource,
                type: discount.type,
                description: discount.description,
                amount: discount.amount,
                amountDecimal: this.decimal(discount.amount),
                amountWithTax: discount.amountWithTax,
                amountWithTaxDecimal: this.decimal(discount.amountWithTax),
            })),
            lines:
                order.lines?.map(line => ({
                    id: line.id,
                    quantity: line.quantity,
                    linePriceWithTax: line.linePriceWithTax,
                    linePriceWithTaxDecimal: this.decimal(line.linePriceWithTax),
                    productVariant: line.productVariant
                        ? {
                              id: line.productVariant.id,
                              name: line.productVariant.name,
                              sku: line.productVariant.sku,
                          }
                        : null,
                    // The kit which the line is a component of. Change its quantity with the
                    // group id, not the line id.
                    group: this.lineGroup(line, groups),
                    customFields: this.readableCustomFields(ctx, 'OrderLine', line.customFields),
                })) ?? [],
            lineGroups: groups.map(group => {
                const lines = (order.lines ?? []).filter(line => idsAreEqual(line.groupId, group.id));
                const linePriceWithTax = lines.reduce((sum, line) => sum + line.linePriceWithTax, 0);
                return {
                    id: group.id,
                    name: group.name,
                    sku: group.sku,
                    quantity: group.quantity,
                    linePriceWithTax,
                    linePriceWithTaxDecimal: this.decimal(linePriceWithTax),
                    lineIds: lines.map(line => line.id),
                };
            }),
            payments: order.payments ? order.payments.map(payment => this.payment(payment)) : undefined,
            // Left out by the cart tools, since an open cart has no shipments to report.
            fulfillments: order.fulfillments
                ? order.fulfillments.map(fulfillment =>
                      this.fulfillment(fulfillment, fulfillment.lines ?? []),
                  )
                : undefined,
            customer: await this.orderCustomer(ctx, order),
            shippingAddress: this.orderAddress(order.shippingAddress),
            billingAddress: this.orderAddress(order.billingAddress),
            shippingWithTax: order.shippingWithTax,
            shippingWithTaxDecimal: this.decimal(order.shippingWithTax),
            shippingLines: order.shippingLines
                ? order.shippingLines.map(line => ({
                      id: line.id,
                      shippingMethodId: line.shippingMethodId,
                      shippingOptionCode: line.shippingOptionCode,
                      shippingOptionName: line.shippingOptionName,
                      priceWithTax: line.priceWithTax,
                      priceWithTaxDecimal: this.decimal(line.priceWithTax),
                  }))
                : undefined,
            customFields: this.readableCustomFields(ctx, 'Order', order.customFields),
        };
    }

    // Core decides what the caller reads: a guest gets the details entered in the checkout.
    private async orderCustomer(ctx: RequestContext, order: Order) {
        // The relation was not loaded
        if (order.customer === undefined) return undefined;
        const customer = await this.orderService.getOrderCustomer(ctx, order);
        if (!customer) return null;
        return {
            id: customer.id,
            emailAddress: customer.emailAddress,
            firstName: customer.firstName,
            lastName: customer.lastName,
        };
    }

    private lineGroup(line: OrderLine, groups: OrderLineGroup[]) {
        const group = line.groupId != null && groups.find(g => idsAreEqual(g.id, line.groupId));
        return group ? { id: group.id, name: group.name, sku: group.sku, quantity: group.quantity } : null;
    }

    // Errors are returned directly so the registry can report them as failed tool calls.
    async orderOrError(ctx: RequestContext, result: Order | GraphQLErrorResult) {
        if (!isGraphQlErrorResult(result)) {
            return { order: await this.order(ctx, result) };
        }
        const errorResult: Record<string, unknown> = { ...result };
        if (errorResult.order instanceof Order) {
            errorResult.order = await this.order(ctx, errorResult.order);
        }
        if (
            errorResult.errorCode === 'COUPON_REMOVED_DURING_CHECKOUT_ERROR' &&
            typeof errorResult.newTotalWithTax === 'number' &&
            typeof errorResult.previousTotalWithTax === 'number'
        ) {
            errorResult.newTotalWithTaxDecimal = this.decimal(errorResult.newTotalWithTax);
            errorResult.previousTotalWithTaxDecimal = this.decimal(errorResult.previousTotalWithTax);
        }
        return errorResult;
    }

    // The currency belongs to the order, not the quote, so the caller passes it in.
    shippingQuote(ctx: RequestContext, quote: ShippingMethodQuote, currencyCode: CurrencyCode) {
        return {
            ...quote,
            customFields: this.readableCustomFields(ctx, 'ShippingMethod', quote.customFields),
            priceDecimal: this.decimal(quote.price),
            priceWithTaxDecimal: this.decimal(quote.priceWithTax),
            options: quote.options.map(option => ({
                ...option,
                priceDecimal: this.decimal(option.price),
                priceWithTaxDecimal: this.decimal(option.priceWithTax),
            })),
            currencyCode,
        };
    }

    /** Same as `shippingQuote`: copies the quote and cuts `customFields` to what the caller may read. */
    paymentQuote(ctx: RequestContext, quote: PaymentMethodQuote) {
        return {
            ...quote,
            customFields: this.readableCustomFields(ctx, 'PaymentMethod', quote.customFields),
        };
    }

    private readableCustomFields(
        ctx: RequestContext,
        entityName: keyof CustomFields,
        customFields: object | null | undefined,
    ): Record<string, unknown> | undefined {
        const configs = this.configService.customFields[entityName] ?? [];
        if (customFields == null || configs.length === 0) {
            return undefined;
        }
        const values = customFields as Record<string, unknown>;
        const readable: Record<string, unknown> = {};
        for (const config of configs) {
            if (
                config.internal === true ||
                (ctx.apiType === 'shop' && config.public === false) ||
                !userHasPermissionsOnCustomField(ctx, config)
            ) {
                continue;
            }
            if (config.type === 'relation') {
                if (config.list !== true) {
                    const idKey = getGraphQlInputName(config);
                    readable[idKey] = values[idKey] ?? null;
                }
                continue;
            }
            const value = values[config.name] ?? null;
            if (config.secret === true && value != null) {
                readable[config.name] = REDACTED_SECRET_PLACEHOLDER;
            } else if (config.type === 'datetime') {
                readable[config.name] = Array.isArray(value)
                    ? value.map((date: Date) => this.isoDate(date))
                    : this.isoDate(value as Date | null);
            } else if (config.type === 'struct') {
                readable[config.name] = value == null ? null : normalizeStructCustomFieldValue(config, value);
            } else {
                readable[config.name] = value;
            }
        }
        return readable;
    }

    /**
     * A store with its inventory settings, default market and default sales channel. `store()` stays
     * small because `list_stores` and `set_active_store` only need the id, code and token.
     */
    async storeDetails(ctx: RequestContext, store: Store) {
        const hydrated = await this.connection.getRepository(ctx, Store).findOne({
            where: { id: store.id },
            relations: {
                defaultMarket: {
                    defaultTaxZone: true,
                    defaultShippingZone: true,
                },
                defaultSalesChannel: true,
            },
        });
        const target = hydrated ?? store;
        const market = target.defaultMarket;
        const salesChannel = target.defaultSalesChannel;
        return {
            ...this.store(target, salesChannel),
            poolId: target.poolId,
            globalCatalog: target.globalCatalog,
            defaultLanguageCode: target.defaultLanguageCode,
            trackInventory: target.trackInventory,
            outOfStockThreshold: target.outOfStockThreshold,
            defaultMarket: market
                ? {
                      id: market.id,
                      code: market.code,
                      currencyCode: market.currencyCode,
                      defaultLanguageCode: market.defaultLanguageCode,
                      availableLanguageCodes: market.availableLanguageCodes,
                      pricesIncludeTax: market.pricesIncludeTax,
                      taxCountryCode: market.taxCountryCode ?? null,
                      defaultTaxZone: market.defaultTaxZone
                          ? this.zoneReference(market.defaultTaxZone)
                          : null,
                      defaultShippingZone: market.defaultShippingZone
                          ? this.zoneReference(market.defaultShippingZone)
                          : null,
                  }
                : null,
            defaultSalesChannel: salesChannel
                ? {
                      id: salesChannel.id,
                      code: salesChannel.code,
                      token: salesChannel.token,
                  }
                : null,
        };
    }

    private zoneReference(zone: Zone) {
        return { id: zone.id, name: zone.name };
    }

    /** Members are listed by country code, which is what `create_zone` and `update_zone` take. */
    zone(zone: Zone) {
        return {
            id: zone.id,
            name: zone.name,
            memberCountryCodes: (zone.members ?? []).map(member => member.code),
        };
    }

    country(country: Country) {
        return { id: country.id, code: country.code, name: country.name, enabled: country.enabled };
    }

    taxCategory(category: TaxCategory) {
        return { id: category.id, name: category.name, isDefault: category.isDefault };
    }

    /** A rate targets either a zone or a single country, never both. */
    taxRate(rate: TaxRate) {
        return {
            id: rate.id,
            name: rate.name,
            enabled: rate.enabled,
            value: rate.value,
            taxCategory: rate.category ? { id: rate.category.id, name: rate.category.name } : null,
            target: rate.region
                ? { countryCode: rate.region.code }
                : rate.zone
                  ? { zoneId: rate.zone.id, zoneName: rate.zone.name }
                  : null,
            customerGroupId: rate.customerGroup?.id ?? null,
        };
    }

    shippingMethod(method: ShippingMethod) {
        return {
            id: method.id,
            code: method.code,
            name: method.name,
            description: method.description,
            fulfillmentHandlerCode: method.fulfillmentHandlerCode,
            checker: this.configurableOperation('ShippingEligibilityChecker', method.checker),
            calculator: this.configurableOperation('ShippingCalculator', method.calculator),
        };
    }

    paymentMethod(method: PaymentMethod) {
        return {
            id: method.id,
            code: method.code,
            name: method.name,
            description: method.description,
            enabled: method.enabled,
            checker: method.checker
                ? this.configurableOperation('PaymentMethodEligibilityChecker', method.checker)
                : null,
            handler: this.configurableOperation('PaymentMethodHandler', method.handler),
        };
    }

    stockLocation(location: StockLocation) {
        return { id: location.id, name: location.name, description: location.description };
    }

    role(role: Role) {
        return {
            id: role.id,
            code: role.code,
            description: role.description,
            permissions: role.permissions,
            ownerStoreId: role.ownerStoreId,
            ownerSellerId: role.ownerSellerId,
        };
    }

    /**
     * Arguments come back by name, in the same shape the create and update tools take. Core stores
     * every value as a string. A number, boolean or list argument is returned parsed, and any other
     * argument as the stored string, so sending a value back unchanged stores the same value.
     *
     * A set `secret` argument is always replaced with the redaction placeholder: a tool result goes
     * to a language model, so no tool reveals a secret, whatever the configured secret access
     * strategy allows. Sending the placeholder back in an update keeps the stored value. An unset
     * secret is returned as it is, so a caller can see that it is missing.
     */
    private configurableOperation(type: ConfigDefType, operation: ConfigurableOperation) {
        const definitions = this.configArgService.getDefinitions(type) as Array<{
            code: string;
            args: Record<string, { type: string; list?: boolean }>;
        }>;
        const definition = definitions.find(candidate => candidate.code === operation.code);
        const isSecret = secretConfigArgsOf(this.configArgService);
        const args: Record<string, unknown> = {};
        for (const arg of operation.args) {
            const value = redactArgValue(operation.code, arg.name, arg.value, isSecret);
            args[arg.name] =
                value === REDACTED_SECRET_PLACEHOLDER
                    ? value
                    : this.configArgValue(arg.value, definition?.args[arg.name]);
        }
        return { code: operation.code, args };
    }

    private configArgValue(value: string, definition: { type: string; list?: boolean } | undefined): unknown {
        const parsed = definition?.list || ['int', 'float', 'boolean'].includes(definition?.type ?? '');
        if (!parsed) {
            return value;
        }
        try {
            return JSON.parse(value);
        } catch {
            return value;
        }
    }

    /** What `list_shipping_options` and `list_payment_options` return for each operation. */
    configurableOperationDefinition(definition: ConfigurableOperationDefinition) {
        return {
            code: definition.code,
            description: definition.description,
            args: definition.args.map(arg => ({
                name: arg.name,
                type: arg.type,
                list: arg.list,
                required: arg.required,
                defaultValue: arg.defaultValue ?? null,
                description: arg.description ?? null,
            })),
        };
    }

    /**
     * Called directly by `upload_asset`, and from `product()` and `collection()` for the asset
     * fields they carry.
     */
    asset(asset: Asset) {
        return {
            id: asset.id,
            name: asset.name,
            type: asset.type,
            mimeType: asset.mimeType,
            width: asset.width,
            height: asset.height,
            fileSize: asset.fileSize,
            source: asset.source,
            preview: asset.preview,
            focalPoint: asset.focalPoint,
        };
    }
}

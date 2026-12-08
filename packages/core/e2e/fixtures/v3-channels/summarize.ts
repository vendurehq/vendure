import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    Administrator,
    ApiKey,
    Asset,
    Collection,
    CollectionStore,
    Customer,
    CustomerStore,
    Facet,
    FacetValue,
    ID,
    Listing,
    Order,
    PaymentMethod,
    PriceListEntry,
    Product,
    ProductOptionGroup,
    ProductStore,
    Promotion,
    RoleAssignment,
    SettingsStoreEntry,
    ShippingMethod,
    StockLocation,
    StockLocationStore,
    TransactionalConnection,
} from '@vendure/core';
import { TestServer } from '@vendure/testing';
import { DataSource, FindOptionsRelations, IsNull } from 'typeorm';

import { DEFAULT } from './types';

export interface ChannelSummary {
    currencies: string[];
    pricesIncludeTax: boolean;
    taxZone: string;
    seller: string;
    products: string[];
    variants: string[];
    facets: string[];
    facetValues: string[];
    optionGroups: string[];
    assets: string[];
    shippingMethods: string[];
    paymentMethods: string[];
    /** `SKU currency price` */
    prices: string[];
    stockLocations: string[];
    collections: string[];
    promotions: string[];
    /** Administrators with a role assignment in the Store of the Channel */
    admins: string[];
    /** The API keys which are members of the Channel */
    apiKeys: string[];
    /** API keys with a role assignment in the Store of the Channel */
    apiKeyAssignments: string[];
    /** `key value` of the settings entries whose scope names the Channel */
    settings: string[];
    /** `email pool groups` */
    customers: string[];
    /** `type state currency` */
    orders: string[];
}

interface RawChannelRow {
    id: ID;
    code: string;
    availableCurrencyCodes: string | string[];
    pricesIncludeTax: boolean | number;
    taxZoneName: string | null;
    sellerName: string | null;
}

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

async function readJoinMap(
    connection: DataSource,
    table: string,
    entityColumn: string,
): Promise<Map<string, Set<string>>> {
    const esc = (name: string) => connection.driver.escape(name);
    const map = new Map<string, Set<string>>();
    const queryRunner = connection.createQueryRunner();
    try {
        if (!(await queryRunner.hasTable(table))) {
            return map;
        }
        const rows: Array<{ entityId: ID; channelId: ID }> = await queryRunner.query(
            `SELECT ${esc(entityColumn)} AS ${esc('entityId')}, ${esc('channelId')} AS ${esc('channelId')} FROM ${esc(table)}`,
        );
        for (const row of rows) {
            const key = String(row.channelId);
            const set = map.get(key) ?? new Set<string>();
            set.add(String(row.entityId));
            map.set(key, set);
        }
    } finally {
        await queryRunner.release();
    }
    return map;
}

/**
 * Reads the Channel-scoped data of a loaded fixture from the database, keyed by Channel code.
 * The default Channel lists everything of the other Channels too, as in v3.
 */
export async function summarizeChannels(server: TestServer): Promise<Record<string, ChannelSummary>> {
    const connection = server.app.get(TransactionalConnection).rawConnection;
    const esc = (name: string) => connection.driver.escape(name);
    const channels: RawChannelRow[] = await connection.query(
        `SELECT c.${esc('id')} AS ${esc('id')},
                c.${esc('code')} AS ${esc('code')},
                c.${esc('availableCurrencyCodes')} AS ${esc('availableCurrencyCodes')},
                c.${esc('pricesIncludeTax')} AS ${esc('pricesIncludeTax')},
                z.${esc('name')} AS ${esc('taxZoneName')},
                s.${esc('name')} AS ${esc('sellerName')}
         FROM ${esc('channel')} c
         LEFT JOIN ${esc('zone')} z ON z.${esc('id')} = c.${esc('defaultTaxZoneId')}
         LEFT JOIN ${esc('seller')} s ON s.${esc('id')} = c.${esc('sellerId')}`,
    );

    const find = <T extends object>(
        entity: new (...args: any[]) => T,
        ...relations: Array<keyof T & string>
    ) =>
        connection.getRepository<T>(entity).find({
            relations: Object.fromEntries(relations.map(r => [r, true])) as FindOptionsRelations<T>,
        });

    const products = await find(Product, 'translations');
    const productStores = await connection.getRepository(ProductStore).find();
    // A Store's prices are the entries of its base lists, the default Channel's the global default lists
    const prices = await connection.getRepository(PriceListEntry).find({
        where: { minQuantity: 1, priceList: { ownerSellerId: IsNull() } },
        relations: { priceList: true, productVariant: true },
    });
    const isChannelPrice = (entry: PriceListEntry, channel: RawChannelRow) =>
        channel.code === DEFAULT_CHANNEL_CODE
            ? entry.priceList.ownerStoreId == null && entry.priceList.code.startsWith('default-')
            : entry.priceList.isBase && String(entry.priceList.ownerStoreId) === String(channel.id);

    const stockLocations = await find(StockLocation);
    const stockLocationStores = await connection.getRepository(StockLocationStore).find();
    const collections = await find(Collection, 'translations');
    const collectionStores = await connection.getRepository(CollectionStore).find();
    const promotions = await find(Promotion, 'translations');
    const assignments = await find(RoleAssignment, 'user');
    const administrators = await find(Administrator, 'user');
    const customers = await find(Customer, 'groups', 'pool');
    const customerLinks = await connection.getRepository(CustomerStore).find();
    const orders = await find(Order);
    const apiKeys = await find(ApiKey, 'translations', 'user');
    const settings = await find(SettingsStoreEntry);
    const listings = await connection
        .getRepository(Listing)
        .find({ where: { sellerId: IsNull() }, relations: { productVariant: true } });
    const facets = await find(Facet);
    const facetValues = await find(FacetValue);
    const optionGroups = await find(ProductOptionGroup);
    const assets = await find(Asset, 'translations');
    const shippingMethods = await find(ShippingMethod);
    const paymentMethods = await find(PaymentMethod);

    const [
        facetChannelMap,
        facetValueChannelMap,
        optionGroupChannelMap,
        assetChannelMap,
        shippingMethodChannelMap,
        paymentMethodChannelMap,
        promotionChannelMap,
        orderChannelMap,
        stockLocationChannelMap,
    ] = await Promise.all([
        readJoinMap(connection, 'facet_channels_channel', 'facetId'),
        readJoinMap(connection, 'facet_value_channels_channel', 'facetValueId'),
        readJoinMap(connection, 'product_option_group_channels_channel', 'productOptionGroupId'),
        readJoinMap(connection, 'asset_channels_channel', 'assetId'),
        readJoinMap(connection, 'shipping_method_channels_channel', 'shippingMethodId'),
        readJoinMap(connection, 'payment_method_channels_channel', 'paymentMethodId'),
        readJoinMap(connection, 'promotion_channels_channel', 'promotionId'),
        readJoinMap(connection, 'order_channels_channel', 'orderId'),
        readJoinMap(connection, 'stock_location_channels_channel', 'stockLocationId'),
    ]);

    const result: Record<string, ChannelSummary> = {};
    for (const channel of channels) {
        const channelId = String(channel.id);
        const code = channel.code === DEFAULT_CHANNEL_CODE ? DEFAULT : channel.code;
        const assignedUserIds = assignments
            .filter(a => a.storeId != null && String(a.storeId) === channelId)
            .map(a => a.user.id);
        const inMap = (map: Map<string, Set<string>>, id: ID) => map.get(channelId)?.has(String(id)) ?? false;
        const namesInMap = <T extends { id: ID }>(
            entities: T[],
            map: Map<string, Set<string>>,
            name: (entity: T) => string,
        ) => entities.filter(e => inMap(map, e.id)).map(name).sort(byCodePoint);

        const productIdsInStore = new Set(
            productStores.filter(ps => String(ps.storeId) === channelId).map(ps => String(ps.productId)),
        );
        const collectionIdsInStore = new Set(
            collectionStores
                .filter(cs => String(cs.storeId) === channelId)
                .map(cs => String(cs.collectionId)),
        );
        const stockLocationIdsInStore = new Set(
            stockLocationStores
                .filter(sl => String(sl.storeId) === channelId)
                .map(sl => String(sl.stockLocationId)),
        );
        const rawCurrencies = channel.availableCurrencyCodes;
        const currencies = Array.isArray(rawCurrencies)
            ? [...rawCurrencies]
            : String(rawCurrencies ?? '')
                  .split(',')
                  .filter(Boolean);

        result[code] = {
            variants: listings
                .filter(l => String(l.storeId) === channelId)
                .map(l => l.productVariant.sku)
                .sort(byCodePoint),
            facets: namesInMap(facets, facetChannelMap, f => f.code),
            facetValues: namesInMap(facetValues, facetValueChannelMap, v => v.code),
            optionGroups: namesInMap(optionGroups, optionGroupChannelMap, g => g.code),
            assets: namesInMap(assets, assetChannelMap, a => a.translations[0].name),
            shippingMethods: namesInMap(shippingMethods, shippingMethodChannelMap, m => m.code),
            paymentMethods: namesInMap(paymentMethods, paymentMethodChannelMap, m => m.code),
            currencies: currencies.sort(byCodePoint),
            pricesIncludeTax: Boolean(channel.pricesIncludeTax),
            taxZone: channel.taxZoneName ?? '',
            seller: channel.sellerName ?? '',
            products: products
                .filter(p => productIdsInStore.has(String(p.id)))
                .map(p => p.translations[0].slug)
                .sort(byCodePoint),
            prices: prices
                .filter(p => isChannelPrice(p, channel))
                .map(p => `${p.productVariant.sku} ${p.priceList.currencyCode} ${String(p.price)}`)
                .sort(byCodePoint),
            stockLocations:
                stockLocationChannelMap.size > 0
                    ? namesInMap(stockLocations, stockLocationChannelMap, l => l.name)
                    : stockLocations
                          .filter(l => stockLocationIdsInStore.has(String(l.id)))
                          .map(l => l.name)
                          .sort(byCodePoint),
            collections: collections
                .filter(c => !c.isRoot && collectionIdsInStore.has(String(c.id)))
                .map(c => c.translations[0].name)
                .sort(byCodePoint),
            promotions: namesInMap(promotions, promotionChannelMap, p => p.translations[0].name),
            admins: administrators
                .filter(a => assignedUserIds.includes(a.user.id))
                .map(a => a.firstName)
                .sort(byCodePoint),
            apiKeys: apiKeys
                .filter(k => assignedUserIds.includes(k.user.id))
                .map(k => k.translations[0].name)
                .sort(byCodePoint),
            apiKeyAssignments: apiKeys
                .filter(k => assignedUserIds.includes(k.user.id))
                .map(k => k.translations[0].name)
                .sort(byCodePoint),
            settings: settings
                .filter(
                    e => e.scope?.endsWith(`store:${channelId}`) || e.scope?.endsWith(`channel:${channelId}`),
                )
                .map(e => `${e.key} ${JSON.stringify(e.value)}`)
                .sort(byCodePoint),
            customers: customers
                .filter(c =>
                    customerLinks.some(
                        l => String(l.customerId) === String(c.id) && String(l.storeId) === channelId,
                    ),
                )
                .map(c =>
                    [c.emailAddress, c.pool?.code, ...c.groups.map(g => g.name).sort(byCodePoint)].join(' '),
                )
                .sort(byCodePoint),
            orders: orders
                .filter(o => inMap(orderChannelMap, o.id))
                .map(o => `${o.type} ${o.state} ${o.currencyCode}`)
                .sort(byCodePoint),
        };
    }
    return result;
}

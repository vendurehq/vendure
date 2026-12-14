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
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import { TestServer } from '@vendure/testing';
import { DataSource, FindOptionsRelations, IsNull } from 'typeorm';

import { DEFAULT } from './types';
import {
    V3ChannelEntity,
    V3OrderChannel,
    V3PaymentMethodChannel,
    V3PromotionChannel,
    V3ShippingMethodChannel,
} from './v3-channel-tables';

export interface ChannelSummary {
    currencies: string[];
    pricesIncludeTax: boolean;
    taxZone: string;
    seller: string;
    products: string[];
    variants: string[];
    facets: string[];
    facetValues: string[];
    /** Missing once the migration has dropped the v3 table */
    optionGroups?: string[];
    /** Missing once the migration has dropped the v3 table */
    assets?: string[];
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

/** The ids of the Channels of each entity, by the entity's id. */
type ChannelIds = Map<string, Set<string>>;

function channelIdsOf(rows: Array<{ entityId: ID; channelId: ID }>): ChannelIds {
    const result: ChannelIds = new Map();
    for (const { entityId, channelId } of rows) {
        const ids = result.get(String(entityId)) ?? new Set<string>();
        ids.add(String(channelId));
        result.set(String(entityId), ids);
    }
    return result;
}

/**
 * The Channels of each Facet, FacetValue, ProductOptionGroup or Asset in its v3 table, which v4
 * has no entity for. Its v4 Store rows only hold custom field values. Once the migration has dropped
 * the table, a Facet or FacetValue gets the Stores which read it: every Store if it is global, else
 * its owner Store. An option group or Asset gets undefined: a Store also reads the option groups of
 * the Products it lists, and only library Assets, which this summary does not model.
 */
async function v3ChannelIds<T extends { id: ID; ownerStoreId?: ID | null; ownerSellerId?: ID | null }>(
    connection: DataSource,
    channels: V3ChannelEntity[],
    legacyTable: string,
    idColumn: string,
    entities: T[],
    afterDrop: 'byOwner' | 'omit',
): Promise<ChannelIds | undefined> {
    const queryRunner = connection.createQueryRunner();
    try {
        const esc = (name: string) => connection.driver.escape(name);
        const hasTable = await queryRunner.hasTable(legacyTable);
        if (!hasTable && afterDrop === 'omit') {
            return undefined;
        }
        const rows: Array<{ entityId: ID; channelId: ID }> = hasTable
            ? await queryRunner.query(
                  `SELECT ${esc(idColumn)} AS ${esc('entityId')}, ${esc('channelId')} AS ${esc('channelId')}
                   FROM ${esc(legacyTable)}`,
              )
            : entities.flatMap(entity =>
                  channels
                      .filter(c =>
                          entity.ownerStoreId != null
                              ? String(entity.ownerStoreId) === String(c.id)
                              : entity.ownerSellerId == null,
                      )
                      .map(c => ({ entityId: entity.id, channelId: c.id })),
              );
        return channelIdsOf(rows);
    } finally {
        await queryRunner.release();
    }
}

/**
 * Reads the Channel-scoped data of a loaded fixture from the database, keyed by Channel code.
 * The default Channel lists everything of the other Channels too, as in v3. The Store of a Channel
 * has the Channel's id, so the Store rows of an entity name its Channels.
 */
export async function summarizeChannels(server: TestServer): Promise<Record<string, ChannelSummary>> {
    const connection = server.app.get(TransactionalConnection).rawConnection;
    const channels = await connection
        .getRepository(V3ChannelEntity)
        .find({ relations: { seller: true, defaultTaxZone: true } });
    const find = <T extends object>(
        entity: new (...args: any[]) => T,
        ...relations: Array<keyof T & string>
    ) =>
        connection.getRepository<T>(entity).find({
            relations: Object.fromEntries(relations.map(r => [r, true])) as FindOptionsRelations<T>,
        });
    const rowsOf = async <T extends object>(
        entity: new (...args: any[]) => T,
        entityId: keyof T & string,
        channelId: keyof T & string,
    ) =>
        channelIdsOf(
            (await connection.getRepository<T>(entity).find()).map(row => ({
                entityId: row[entityId] as ID,
                channelId: row[channelId] as ID,
            })),
        );

    const products = await find(Product, 'translations');
    const productChannels = await rowsOf(ProductStore, 'productId', 'storeId');
    // A Store's prices are the entries of its base lists, the default Channel's the global default lists
    const prices = await connection.getRepository(PriceListEntry).find({
        where: { minQuantity: 1, priceList: { ownerSellerId: IsNull() } },
        relations: { priceList: true, productVariant: true },
    });
    const isChannelPrice = (entry: PriceListEntry, channel: V3ChannelEntity) =>
        channel.code === V3_DEFAULT_CHANNEL_CODE
            ? entry.priceList.ownerStoreId == null && entry.priceList.code.startsWith('default-')
            : entry.priceList.isBase && String(entry.priceList.ownerStoreId) === String(channel.id);
    const stockLocations = await find(StockLocation);
    const stockLocationChannels = await rowsOf(StockLocationStore, 'stockLocationId', 'storeId');
    const collections = await find(Collection, 'translations');
    const collectionChannels = await rowsOf(CollectionStore, 'collectionId', 'storeId');
    const promotions = await find(Promotion, 'translations');
    const promotionChannels = await rowsOf(V3PromotionChannel, 'promotionId', 'channelId');
    const assignments = await find(RoleAssignment, 'user');
    const administrators = await find(Administrator, 'user');
    const customers = await find(Customer, 'groups', 'pool');
    // A Customer is in a Channel through its link to the Channel's Store
    const customerLinks = await connection.getRepository(CustomerStore).find();
    const orders = await find(Order);
    const orderChannels = await rowsOf(V3OrderChannel, 'orderId', 'channelId');

    const apiKeys = await find(ApiKey, 'translations', 'user');
    const settings = await find(SettingsStoreEntry);

    // A variant is in a Store through its shop Listing
    const listings = await connection
        .getRepository(Listing)
        .find({ where: { sellerId: IsNull() }, relations: { productVariant: true } });
    const facets = await find(Facet);
    const facetChannels =
        (await v3ChannelIds(connection, channels, 'facet_channels_channel', 'facetId', facets, 'byOwner')) ??
        new Map();
    const facetValues = await find(FacetValue);
    const facetValueChannels =
        (await v3ChannelIds(
            connection,
            channels,
            'facet_value_channels_channel',
            'facetValueId',
            facetValues,
            'byOwner',
        )) ?? new Map();
    const optionGroups = await find(ProductOptionGroup);
    const optionGroupChannels = await v3ChannelIds(
        connection,
        channels,
        'product_option_group_channels_channel',
        'productOptionGroupId',
        optionGroups,
        'omit',
    );
    const assets = await find(Asset, 'translations');
    const assetChannels = await v3ChannelIds(
        connection,
        channels,
        'asset_channels_channel',
        'assetId',
        assets,
        'omit',
    );
    const shippingMethods = await find(ShippingMethod);
    const shippingMethodChannels = await rowsOf(V3ShippingMethodChannel, 'shippingMethodId', 'channelId');
    const paymentMethods = await find(PaymentMethod);
    const paymentMethodChannels = await rowsOf(V3PaymentMethodChannel, 'paymentMethodId', 'channelId');

    const result: Record<string, ChannelSummary> = {};
    for (const channel of channels) {
        const inChannel =
            <T extends { id: ID }>(channelIds: ChannelIds) =>
            (entity: T) =>
                channelIds.get(String(entity.id))?.has(String(channel.id)) ?? false;
        const code = channel.code === V3_DEFAULT_CHANNEL_CODE ? DEFAULT : channel.code;
        // A grant on a v3 Channel is an assignment in the Store with the Channel's id
        const assignedUserIds = assignments
            .filter(a => a.storeId != null && String(a.storeId) === String(channel.id))
            .map(a => a.user.id);
        const namesInChannel = <T extends { id: ID }>(
            entities: T[],
            channelIds: ChannelIds,
            name: (entity: T) => string,
        ) => entities.filter(inChannel(channelIds)).map(name).sort();
        result[code] = {
            variants: listings
                .filter(l => String(l.storeId) === String(channel.id))
                .map(l => l.productVariant.sku)
                .sort(),
            facets: namesInChannel(facets, facetChannels, f => f.code),
            facetValues: namesInChannel(facetValues, facetValueChannels, v => v.code),
            ...(optionGroupChannels && {
                optionGroups: namesInChannel(optionGroups, optionGroupChannels, g => g.code),
            }),
            ...(assetChannels && {
                assets: namesInChannel(assets, assetChannels, a => a.translations[0].name),
            }),
            shippingMethods: namesInChannel(shippingMethods, shippingMethodChannels, m => m.code),
            paymentMethods: namesInChannel(paymentMethods, paymentMethodChannels, m => m.code),
            currencies: [...channel.availableCurrencyCodes].sort(),
            pricesIncludeTax: channel.pricesIncludeTax,
            taxZone: channel.defaultTaxZone?.name ?? '',
            seller: channel.seller?.name ?? '',
            products: namesInChannel(products, productChannels, p => p.translations[0].slug),
            prices: prices
                .filter(p => isChannelPrice(p, channel))
                .map(p => `${p.productVariant.sku} ${p.priceList.currencyCode} ${String(p.price)}`)
                .sort(),
            stockLocations: namesInChannel(stockLocations, stockLocationChannels, l => l.name),
            collections: namesInChannel(
                collections.filter(c => !c.isRoot),
                collectionChannels,
                c => c.translations[0].name,
            ),
            promotions: namesInChannel(promotions, promotionChannels, p => p.translations[0].name),
            admins: administrators
                .filter(a => assignedUserIds.includes(a.user.id))
                .map(a => a.firstName)
                .sort(),
            // A key belongs to no Channel: it is in the Channels where its User holds a Role
            apiKeys: apiKeys
                .filter(k => assignedUserIds.includes(k.user.id))
                .map(k => k.translations[0].name)
                .sort(),
            apiKeyAssignments: apiKeys
                .filter(k => assignedUserIds.includes(k.user.id))
                .map(k => k.translations[0].name)
                .sort(),
            settings: settings
                .filter(
                    e =>
                        e.scope?.endsWith(`store:${channel.id}`) ||
                        e.scope?.endsWith(`channel:${channel.id}`),
                )
                .map(e => `${e.key} ${JSON.stringify(e.value)}`)
                .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
            customers: customers
                .filter(c =>
                    customerLinks.some(
                        l =>
                            String(l.customerId) === String(c.id) && String(l.storeId) === String(channel.id),
                    ),
                )
                .map(c => [c.emailAddress, c.pool?.code, ...c.groups.map(g => g.name).sort()].join(' '))
                .sort(),
            orders: orders
                .filter(inChannel(orderChannels))
                .map(o => `${o.type} ${o.state} ${o.currencyCode}`)
                .sort(),
        };
    }
    return result;
}

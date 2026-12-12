import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    Administrator,
    ApiKey,
    Asset,
    Channel,
    Collection,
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
    Promotion,
    RoleAssignment,
    SettingsStoreEntry,
    ShippingMethod,
    StockLocation,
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

/**
 * Gives each Facet, FacetValue, ProductOptionGroup or Asset the Channels of its v3 table, which v4
 * has no entity for. Its v4 Store rows only hold custom field values. Once the migration has dropped
 * the table, a Facet or FacetValue gets the Stores which read it: every Store if it is global, else
 * its owner Store. An option group or Asset gets undefined: a Store also reads the option groups of
 * the Products it lists, and only library Assets, which this summary does not model.
 */
async function withV3Channels<
    T extends { id: ID; channels: Channel[]; ownerStoreId?: ID | null; ownerSellerId?: ID | null },
>(
    connection: DataSource,
    legacyTable: string,
    idColumn: string,
    entities: T[],
    afterDrop: 'byOwner' | 'omit',
): Promise<T[] | undefined> {
    const channels = await connection.getRepository(Channel).find();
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
        for (const entity of entities) {
            entity.channels = rows
                .filter(row => String(row.entityId) === String(entity.id))
                .map(row => ({ id: row.channelId }) as Channel);
        }
        return entities;
    } finally {
        await queryRunner.release();
    }
}

/**
 * Reads the Channel-scoped data of a loaded fixture from the database, keyed by Channel code.
 * The default Channel lists everything of the other Channels too, as in v3.
 */
export async function summarizeChannels(server: TestServer): Promise<Record<string, ChannelSummary>> {
    const connection = server.app.get(TransactionalConnection).rawConnection;
    const channels = await connection
        .getRepository(Channel)
        .find({ relations: { seller: true, defaultTaxZone: true } });
    const find = <T extends object>(
        entity: new (...args: any[]) => T,
        ...relations: Array<keyof T & string>
    ) =>
        connection.getRepository<T>(entity).find({
            relations: Object.fromEntries(relations.map(r => [r, true])) as FindOptionsRelations<T>,
        });

    const products = await find(Product, 'channels', 'translations');
    // A Store's prices are the entries of its base lists, the default Channel's the global default lists
    const prices = await connection.getRepository(PriceListEntry).find({
        where: { minQuantity: 1, priceList: { ownerSellerId: IsNull() } },
        relations: { priceList: true, productVariant: true },
    });
    const isChannelPrice = (entry: PriceListEntry, channel: Channel) =>
        channel.code === DEFAULT_CHANNEL_CODE
            ? entry.priceList.ownerStoreId == null && entry.priceList.code.startsWith('default-')
            : entry.priceList.isBase && String(entry.priceList.ownerStoreId) === String(channel.id);
    const stockLocations = await find(StockLocation, 'channels');
    const collections = await find(Collection, 'channels', 'translations');
    const promotions = await find(Promotion, 'channels', 'translations');
    const assignments = await find(RoleAssignment, 'user');
    const administrators = await find(Administrator, 'user');
    const customers = await find(Customer, 'groups', 'pool');
    // A Customer is in a Channel through its link to the Channel's Store, which has the Channel's id
    const customerLinks = await connection.getRepository(CustomerStore).find();
    const orders = await find(Order, 'channels');

    const apiKeys = await find(ApiKey, 'translations', 'user');
    const settings = await find(SettingsStoreEntry);

    // A variant is in a Store through its shop Listing
    const listings = await connection
        .getRepository(Listing)
        .find({ where: { sellerId: IsNull() }, relations: { productVariant: true } });
    const facets =
        (await withV3Channels(
            connection,
            'facet_channels_channel',
            'facetId',
            await find(Facet),
            'byOwner',
        )) ?? [];
    const facetValues =
        (await withV3Channels(
            connection,
            'facet_value_channels_channel',
            'facetValueId',
            await find(FacetValue),
            'byOwner',
        )) ?? [];
    const optionGroups = await withV3Channels(
        connection,
        'product_option_group_channels_channel',
        'productOptionGroupId',
        await find(ProductOptionGroup),
        'omit',
    );
    const assets = await withV3Channels(
        connection,
        'asset_channels_channel',
        'assetId',
        await find(Asset, 'translations'),
        'omit',
    );
    const shippingMethods = await find(ShippingMethod, 'channels');
    const paymentMethods = await find(PaymentMethod, 'channels');

    const result: Record<string, ChannelSummary> = {};
    for (const channel of channels) {
        const inChannel = (entity: { channels: Channel[] }) =>
            entity.channels.some(c => String(c.id) === String(channel.id));
        const code = channel.code === DEFAULT_CHANNEL_CODE ? DEFAULT : channel.code;
        // A grant on a v3 Channel is an assignment in the Store with the Channel's id
        const assignedUserIds = assignments
            .filter(a => a.storeId != null && String(a.storeId) === String(channel.id))
            .map(a => a.user.id);
        const namesInChannel = <T extends { channels: Channel[] }>(
            entities: T[],
            name: (entity: T) => string,
        ) => entities.filter(inChannel).map(name).sort();
        result[code] = {
            variants: listings
                .filter(l => String(l.storeId) === String(channel.id))
                .map(l => l.productVariant.sku)
                .sort(),
            facets: namesInChannel(facets, f => f.code),
            facetValues: namesInChannel(facetValues, v => v.code),
            ...(optionGroups && { optionGroups: namesInChannel(optionGroups, g => g.code) }),
            ...(assets && { assets: namesInChannel(assets, a => a.translations[0].name) }),
            shippingMethods: namesInChannel(shippingMethods, m => m.code),
            paymentMethods: namesInChannel(paymentMethods, m => m.code),
            currencies: [...channel.availableCurrencyCodes].sort(),
            pricesIncludeTax: channel.pricesIncludeTax,
            taxZone: channel.defaultTaxZone?.name ?? '',
            seller: channel.seller?.name ?? '',
            products: products
                .filter(inChannel)
                .map(p => p.translations[0].slug)
                .sort(),
            prices: prices
                .filter(p => isChannelPrice(p, channel))
                .map(p => `${p.productVariant.sku} ${p.priceList.currencyCode} ${String(p.price)}`)
                .sort(),
            stockLocations: stockLocations
                .filter(inChannel)
                .map(l => l.name)
                .sort(),
            collections: collections
                .filter(c => !c.isRoot && inChannel(c))
                .map(c => c.translations[0].name)
                .sort(),
            promotions: promotions
                .filter(inChannel)
                .map(p => p.translations[0].name)
                .sort(),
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
                .filter(inChannel)
                .map(o => `${o.type} ${o.state} ${o.currencyCode}`)
                .sort(),
        };
    }
    return result;
}

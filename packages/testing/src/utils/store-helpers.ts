import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import gql from 'graphql-tag';

import { SimpleGraphQLClient } from '../simple-graphql-client';

/**
 * @description
 * The input of {@link createStore}. Only the `code` is required.
 *
 * @docsCategory testing
 * @docsPage Store helpers
 * @since 4.0.0
 */
export interface CreateStoreHelperInput {
    code: string;
    /** Defaults to `<code>-token` */
    token?: string;
    /** Defaults to `en` */
    defaultLanguageCode?: LanguageCode;
    /** Defaults to `USD` */
    currencyCode?: CurrencyCode;
    /** Defaults to `false` */
    pricesIncludeTax?: boolean;
    /** Defaults to the first Zone */
    defaultTaxZoneId?: string;
    /** Defaults to the first Zone */
    defaultShippingZoneId?: string;
    /** Defaults to `[currencyCode]` */
    availableCurrencyCodes?: CurrencyCode[];
    /** Defaults to `[defaultLanguageCode]` */
    availableLanguageCodes?: LanguageCode[];
    /**
     * The Seller of the Store's Channel. Defaults to the default Seller.
     * TODO(v4-channels P11-2): remove with `CreateChannelInput.sellerId`.
     */
    sellerId?: string;
    /** Defaults to the default CustomerPool */
    customerPoolId?: string;
    taxCountryCode?: string;
    trackInventory?: boolean;
    outOfStockThreshold?: number;
    customFields?: Record<string, unknown>;
}

/**
 * @description
 * What {@link createStore} returns.
 *
 * @docsCategory testing
 * @docsPage Store helpers
 * @since 4.0.0
 */
export interface CreatedStore {
    storeId: string;
    /** The token of the Store's SalesChannel */
    token: string;
    /** The Store's default Market */
    defaultMarketId: string;
}

/**
 * @description
 * The input of {@link createMarket}. The `storeId` is needed in a global context.
 *
 * @docsCategory testing
 * @docsPage Store helpers
 * @since 4.0.0
 */
export interface CreateMarketHelperInput {
    storeId?: string;
    code: string;
    currencyCode: CurrencyCode;
    /** Defaults to `en` */
    defaultLanguageCode?: LanguageCode;
    availableLanguageCodes?: LanguageCode[];
    /** Defaults to `false` */
    pricesIncludeTax?: boolean;
    taxCountryCode?: string;
    defaultTaxZoneId?: string;
    defaultShippingZoneId?: string;
    countryIds?: string[];
    /** Defaults to the Store's stock locations */
    stockLocationIds?: string[];
}

/**
 * @description
 * The input of {@link createSalesChannel}. The `storeId` is needed in a global context.
 *
 * @docsCategory testing
 * @docsPage Store helpers
 * @since 4.0.0
 */
export interface CreateSalesChannelHelperInput {
    storeId?: string;
    code: string;
    /** Defaults to `<code>-token` */
    token?: string;
    /** Defaults to the Store's default Market if it is allowed, and otherwise the first allowed one */
    defaultMarketId?: string;
    /** Defaults to every Market of the Store */
    allowedMarketIds?: string[];
    /** Defaults to `ALL_EXCEPT` */
    assortment?: 'ALL_EXCEPT' | 'ONLY';
    /** Defaults to all of the Store's */
    stockLocationIds?: string[];
}

const CREATE_SALES_CHANNEL = gql`
    mutation CreateSalesChannelHelper($input: CreateSalesChannelInput!) {
        createSalesChannel(input: $input) {
            id
            code
            token
        }
    }
`;

const CREATE_CHANNEL = gql`
    mutation CreateStoreHelper($input: CreateChannelInput!) {
        createChannel(input: $input) {
            ... on Channel {
                id
                token
            }
            ... on ErrorResult {
                message
            }
        }
    }
`;

const ZONES = gql`
    query StoreHelperZones {
        zones(options: { take: 1, sort: { id: ASC } }) {
            items {
                id
            }
        }
    }
`;

const DEFAULT_MARKET = gql`
    query StoreHelperMarkets($storeId: ID) {
        markets(storeId: $storeId) {
            items {
                id
                isDefault
            }
        }
    }
`;

const CREATE_MARKET = gql`
    mutation CreateMarketHelper($input: CreateMarketInput!) {
        createMarket(input: $input) {
            id
            code
        }
    }
`;

/**
 * @description
 * Creates a Store, with its default Market and its SalesChannel, through the Admin API of the
 * client, which must be logged in as an administrator who may create Channels. While Channel
 * still exists, a Store is created by creating a Channel.
 *
 * @example
 * ```ts
 * const { storeId, token } = await createStore(adminClient, { code: 'de', currencyCode: CurrencyCode.EUR });
 * shopClient.setChannelToken(token);
 * ```
 *
 * @docsCategory testing
 * @docsPage Store helpers
 * @docsWeight 0
 * @since 4.0.0
 */
export async function createStore(
    adminClient: SimpleGraphQLClient,
    input: CreateStoreHelperInput,
): Promise<CreatedStore> {
    let firstZoneId: string | undefined;
    if (!input.defaultTaxZoneId || !input.defaultShippingZoneId) {
        const { zones } = await adminClient.query<{ zones: { items: Array<{ id: string }> } }>(ZONES);
        firstZoneId = zones.items[0]?.id;
        if (!firstZoneId) {
            throw new Error('createStore() needs a Zone for the default tax and shipping zones');
        }
    }
    const { code, token, currencyCode: inputCurrencyCode, ...rest } = input;
    const currencyCode = inputCurrencyCode ?? CurrencyCode.USD;
    const { createChannel } = await adminClient.query<{
        createChannel: { id: string; token: string } | { message: string };
    }>(CREATE_CHANNEL, {
        input: {
            ...rest,
            code,
            token: token ?? `${code}-token`,
            defaultLanguageCode: input.defaultLanguageCode ?? LanguageCode.en,
            defaultCurrencyCode: currencyCode,
            pricesIncludeTax: input.pricesIncludeTax ?? false,
            defaultTaxZoneId: input.defaultTaxZoneId ?? firstZoneId,
            defaultShippingZoneId: input.defaultShippingZoneId ?? firstZoneId,
        },
    });
    if (!('id' in createChannel)) {
        throw new Error(`createStore() failed: ${createChannel.message}`);
    }
    const { markets } = await adminClient.query<{
        markets: { items: Array<{ id: string; isDefault: boolean }> };
    }>(DEFAULT_MARKET, { storeId: createChannel.id });
    const defaultMarket = markets.items.find(market => market.isDefault);
    if (!defaultMarket) {
        throw new Error(`createStore() found no default Market for the Store ${createChannel.id}`);
    }
    return { storeId: createChannel.id, token: createChannel.token, defaultMarketId: defaultMarket.id };
}

/**
 * @description
 * Creates a Market through the Admin API of the client, in the given Store, or in the Store of
 * the client's context.
 *
 * @example
 * ```ts
 * const { id } = await createMarket(adminClient, { storeId, code: 'ch', currencyCode: CurrencyCode.CHF });
 * shopClient.setMarketCode('ch');
 * ```
 *
 * @docsCategory testing
 * @docsPage Store helpers
 * @since 4.0.0
 */
export async function createMarket(
    adminClient: SimpleGraphQLClient,
    input: CreateMarketHelperInput,
): Promise<{ id: string; code: string }> {
    const { createMarket: market } = await adminClient.query<{ createMarket: { id: string; code: string } }>(
        CREATE_MARKET,
        {
            input: {
                ...input,
                defaultLanguageCode: input.defaultLanguageCode ?? LanguageCode.en,
                pricesIncludeTax: input.pricesIncludeTax ?? false,
            },
        },
    );
    return market;
}

/**
 * @description
 * Creates a SalesChannel through the Admin API of the client, in the given Store, or in the Store
 * of the client's context. Shop API requests name it by its token.
 *
 * @example
 * ```ts
 * const { token } = await createSalesChannel(adminClient, { code: 'app' });
 * shopClient.setChannelToken(token);
 * ```
 *
 * @docsCategory testing
 * @docsPage Store helpers
 * @since 4.0.0
 */
export async function createSalesChannel(
    adminClient: SimpleGraphQLClient,
    input: CreateSalesChannelHelperInput,
): Promise<{ id: string; code: string; token: string }> {
    const { createSalesChannel: salesChannel } = await adminClient.query<{
        createSalesChannel: { id: string; code: string; token: string };
    }>(CREATE_SALES_CHANNEL, { input: { ...input, token: input.token ?? `${input.code}-token` } });
    return salesChannel;
}

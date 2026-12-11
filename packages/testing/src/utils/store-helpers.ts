import { CurrencyCode, LanguageCode, StoreGlobalCatalog } from '@vendure/common/lib/generated-types';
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
    /** Extra currencies beyond `currencyCode` get an additional Market each (`<code>-<currency>`) */
    availableCurrencyCodes?: CurrencyCode[];
    /** Defaults to `[defaultLanguageCode]` */
    availableLanguageCodes?: LanguageCode[];
    /** Defaults to the default CustomerPool */
    poolId?: string;
    /** Alias for `poolId` */
    customerPoolId?: string;
    /** Defaults to `SELECTED` */
    globalCatalog?: StoreGlobalCatalog | 'ALL' | 'SELECTED';
    /**
     * Temporary Wave 1 shim for legacy seller-channel tests (`order-split-shipping`,
     * `scope-visibility`); remove in Wave 2 when `Channel` and `CreateChannelInput.sellerId` go.
     * @deprecated
     */
    sellerId?: string;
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

const CREATE_STORE = gql`
    mutation CreateStoreHelper($input: CreateStoreInput!) {
        createStore(input: $input) {
            id
            defaultMarket {
                id
            }
            defaultSalesChannel {
                token
            }
        }
    }
`;

// Temporary Wave 1 fallback when `sellerId` is supplied (remove in Wave 2 with `Channel`).
const CREATE_SELLER_CHANNEL = gql`
    mutation CreateSellerChannelHelper($input: CreateChannelInput!) {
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

const ZONES = gql`
    query StoreHelperZones {
        zones(options: { take: 1, sort: { id: ASC } }) {
            items {
                id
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
 * Creates a Store, with its default Market and its default SalesChannel, through the Admin API of
 * the client, which must be logged in as an administrator who may create Stores in a global
 * context.
 *
 * @example
 * ```ts
 * const { storeId, token } = await createStore(adminClient, { code: 'de', currencyCode: CurrencyCode.EUR });
 * shopClient.setSalesChannelToken(token);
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
    const currencyCode = input.currencyCode ?? CurrencyCode.USD;
    const defaultLanguageCode = input.defaultLanguageCode ?? LanguageCode.en;
    const pricesIncludeTax = input.pricesIncludeTax ?? false;
    const defaultTaxZoneId = input.defaultTaxZoneId ?? firstZoneId!;
    const defaultShippingZoneId = input.defaultShippingZoneId ?? firstZoneId!;
    const resolvedToken = input.token ?? `${input.code}-token`;
    const resolvedPoolId = input.poolId ?? input.customerPoolId;

    // Temporary Wave 1 fallback for legacy seller-channel core e2e specs (`order-split-shipping`,
    // `scope-visibility`). Remove in Wave 2 once those specs are ported off seller-channels.
    if (input.sellerId !== undefined) {
        const { createChannel } = await adminClient.query<{
            createChannel: { id: string; token: string } | { message: string };
        }>(CREATE_SELLER_CHANNEL, {
            input: {
                code: input.code,
                token: resolvedToken,
                defaultLanguageCode,
                defaultCurrencyCode: currencyCode,
                pricesIncludeTax,
                defaultTaxZoneId,
                defaultShippingZoneId,
                sellerId: input.sellerId,
                ...(input.availableCurrencyCodes !== undefined
                    ? { availableCurrencyCodes: input.availableCurrencyCodes }
                    : {}),
                ...(input.availableLanguageCodes !== undefined
                    ? { availableLanguageCodes: input.availableLanguageCodes }
                    : {}),
                ...(resolvedPoolId !== undefined ? { customerPoolId: resolvedPoolId } : {}),
                ...(input.globalCatalog !== undefined ? { globalCatalog: input.globalCatalog } : {}),
                ...(input.taxCountryCode !== undefined ? { taxCountryCode: input.taxCountryCode } : {}),
                ...(input.trackInventory !== undefined ? { trackInventory: input.trackInventory } : {}),
                ...(input.outOfStockThreshold !== undefined
                    ? { outOfStockThreshold: input.outOfStockThreshold }
                    : {}),
                ...(input.customFields !== undefined ? { customFields: input.customFields } : {}),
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

    const { createStore: created } = await adminClient.query<{
        createStore: {
            id: string;
            defaultMarket: { id: string };
            defaultSalesChannel: { token: string };
        };
    }>(CREATE_STORE, {
        input: {
            code: input.code,
            token: resolvedToken,
            defaultLanguageCode,
            currencyCode,
            pricesIncludeTax,
            defaultTaxZoneId,
            defaultShippingZoneId,
            ...(input.availableLanguageCodes !== undefined
                ? { availableLanguageCodes: input.availableLanguageCodes }
                : {}),
            ...(input.taxCountryCode !== undefined ? { taxCountryCode: input.taxCountryCode } : {}),
            ...(resolvedPoolId !== undefined ? { poolId: resolvedPoolId } : {}),
            ...(input.globalCatalog !== undefined ? { globalCatalog: input.globalCatalog } : {}),
            ...(input.trackInventory !== undefined ? { trackInventory: input.trackInventory } : {}),
            ...(input.outOfStockThreshold !== undefined
                ? { outOfStockThreshold: input.outOfStockThreshold }
                : {}),
            ...(input.customFields !== undefined ? { customFields: input.customFields } : {}),
        },
    });

    const extraCurrencies = [...new Set(input.availableCurrencyCodes ?? [])].filter(c => c !== currencyCode);
    for (const extraCurrency of extraCurrencies) {
        await createMarket(adminClient, {
            storeId: created.id,
            code: `${input.code}-${extraCurrency.toLowerCase()}`,
            currencyCode: extraCurrency,
            defaultLanguageCode,
            availableLanguageCodes: input.availableLanguageCodes,
            pricesIncludeTax,
            taxCountryCode: input.taxCountryCode,
            defaultTaxZoneId,
            defaultShippingZoneId,
        });
    }

    return {
        storeId: created.id,
        token: created.defaultSalesChannel.token,
        defaultMarketId: created.defaultMarket.id,
    };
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
 * shopClient.setSalesChannelToken(token);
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

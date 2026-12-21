import { AssortmentMode } from '@vendure/common/lib/generated-types';
import { idSchema, int32Schema, shortText } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { countryCodeSchema, currencyCodeSchema, languageCodeSchema } from './setup-schemas';

export const storeGlobalCatalogSchema = z
    .enum(AssortmentMode)
    .describe(
        'Which globally owned products and collections the store sells: "ALL_EXCEPT" (all but the paused ones) or "ONLY" (those listed in it).',
    );

/** Fields for `create_store`, matching `CreateStoreInput`. */
export const createStoreFieldsSchema = z.strictObject({
    code: shortText.describe(
        'Unique store code, e.g. "uk-store". Also used for its default market and sales channel.',
    ),
    token: shortText.describe(
        'Unique sales channel token for the store default sales channel. Clients send it in the vendure-token or vendure-sales-channel-token header.',
    ),
    defaultLanguageCode: languageCodeSchema.describe(
        'Default language of the store and its default market. Must be one of the languages available on the server.',
    ),
    availableLanguageCodes: z
        .array(languageCodeSchema)
        .max(100)
        .describe('Languages the default market offers. Must include the default language.')
        .optional(),
    currencyCode: currencyCodeSchema.describe('Currency of the store default market.'),
    pricesIncludeTax: z
        .boolean()
        .describe('Whether prices entered for the default market already include tax.'),
    defaultTaxZoneId: idSchema.describe(
        'Default tax zone of the default market when an order has no address yet.',
    ),
    defaultShippingZoneId: idSchema.describe(
        'Default shipping zone of the default market when an order has no address yet.',
    ),
    taxCountryCode: countryCodeSchema
        .nullable()
        .describe(
            'Code of the country whose tax rate the default market tax-inclusive prices include, e.g. "DE". Null clears it.',
        )
        .optional(),
    poolId: idSchema.describe('Customer pool ID. Defaults to the default customer pool.').optional(),
    globalCatalog: storeGlobalCatalogSchema.optional(),
    trackInventory: z.boolean().describe('Whether stock levels are tracked by default.').optional(),
    outOfStockThreshold: int32Schema
        .describe('Stock level at or below which a variant counts as out of stock.')
        .optional(),
});

/** Fields for `update_store`, matching `UpdateStoreInput`. */
export const updateStoreFieldsSchema = z.strictObject({
    code: shortText.describe('Unique store code.').optional(),
    token: shortText.describe('Unique token of the store default sales channel.').optional(),
    defaultLanguageCode: languageCodeSchema
        .describe('Default language of the store and its default market.')
        .optional(),
    poolId: idSchema.describe('Customer pool ID (only changeable in a global context).').optional(),
    globalCatalog: storeGlobalCatalogSchema.optional(),
    trackInventory: z.boolean().describe('Whether stock levels are tracked by default.').optional(),
    outOfStockThreshold: int32Schema
        .describe('Stock level at or below which a variant counts as out of stock.')
        .optional(),
});

/**
 * The generated `CreateStoreInput` types `taxCountryCode` as `string | undefined`. Core clears
 * the tax country for `null` or an empty string, so a `null` from the tool is sent as an empty string.
 */
export function withTaxCountryCodeForCore<T extends { taxCountryCode?: string | null }>(
    input: T,
): Omit<T, 'taxCountryCode'> & { taxCountryCode?: string } {
    const { taxCountryCode, ...rest } = input;
    return taxCountryCode === undefined ? rest : { ...rest, taxCountryCode: taxCountryCode ?? '' };
}

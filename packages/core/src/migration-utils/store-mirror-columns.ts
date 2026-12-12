import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { Store } from '../entity/store/store.entity';

/**
 * The columns of a Channel which the mirror reads. A Channel entity has them, and so does a row
 * of the v3 `channel` table which the migration reads with SQL.
 *
 * @internal
 */
export interface MirroredChannel {
    id: ID;
    code: string;
    token: string;
    defaultLanguageCode: LanguageCode;
    availableLanguageCodes: LanguageCode[] | null;
    defaultCurrencyCode: CurrencyCode;
    availableCurrencyCodes: CurrencyCode[] | null;
    pricesIncludeTax: boolean;
    taxCountryCode: string | null;
    trackInventory: boolean;
    outOfStockThreshold: number;
    defaultTaxZone: { id: ID } | null;
    defaultShippingZone: { id: ID } | null;
}

/**
 * While Channel still exists, each Channel is mirrored into one Store, one Market and one
 * SalesChannel. The Store has the Channel's primary key. The Market and SalesChannel are the
 * Store's default ones, which have the Channel's key too unless another row held it when the
 * Channel was created. These are the mirrored columns, by the entity and property they are written to,
 * with the Channel value each one takes. The SalesChannel's default Market is set when it is
 * created, and is its own setting from then on.
 *
 * @internal
 */
export const mirroredColumns = {
    Store: {
        code: (c: MirroredChannel) => c.code,
        defaultLanguageCode: (c: MirroredChannel) => c.defaultLanguageCode,
        trackInventory: (c: MirroredChannel) => c.trackInventory,
        outOfStockThreshold: (c: MirroredChannel) => c.outOfStockThreshold,
    },
    Market: {
        storeId: (c: MirroredChannel) => c.id,
        code: (c: MirroredChannel) => c.code,
        currencyCode: (c: MirroredChannel) => c.defaultCurrencyCode,
        defaultLanguageCode: (c: MirroredChannel) => c.defaultLanguageCode,
        availableLanguageCodes: (c: MirroredChannel) => c.availableLanguageCodes ?? [],
        pricesIncludeTax: (c: MirroredChannel) => c.pricesIncludeTax,
        taxCountryCode: (c: MirroredChannel) => c.taxCountryCode ?? null,
        defaultTaxZoneId: (c: MirroredChannel) => zoneId(c.defaultTaxZone),
        defaultShippingZoneId: (c: MirroredChannel) => zoneId(c.defaultShippingZone),
    },
    SalesChannel: {
        storeId: (c: MirroredChannel) => c.id,
        code: (c: MirroredChannel) => c.code,
        token: (c: MirroredChannel) => c.token,
    },
} as const;

/** @internal */
export type MirrorEntityName = keyof typeof mirroredColumns;

/**
 * The values of the mirrored columns of the entity, taken from the Channel.
 *
 * @internal
 */
export function mirrorValues(
    entityName: MirrorEntityName,
    channel: MirroredChannel,
): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(mirroredColumns[entityName])) {
        values[field] = (value as (c: MirroredChannel) => unknown)(channel);
    }
    return values;
}

function zoneId(zone: unknown): ID | null {
    // The zone is loaded with its id only. A bare id is accepted too.
    if (zone == null) {
        return null;
    }
    return typeof zone === 'object' ? (zone as { id: ID }).id : (zone as ID);
}

/**
 * Builds the Store which mirrors the given Channel from its columns alone, without a query. The
 * result has the Store's id and mirrored columns, but no custom fields and no pool. It is used where the rows cannot be loaded, such as a RequestContext built by
 * hand from a Channel, or serialized before the scope fields existed.
 *
 * There is no Market or SalesChannel, and the Store names neither default: a Channel's Market and
 * SalesChannel have the Channel's id only if no other row held that id when the Channel was
 * created, so their ids can't be known without a query.
 *
 * @internal
 */
export function storeMirrorFromChannel(channel: MirroredChannel): { store: Store } {
    return { store: new Store({ id: channel.id, ...mirrorValues('Store', channel) }) };
}

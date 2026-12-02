import { ID } from '@vendure/common/lib/shared-types';

import { Channel } from '../channel/channel.entity';
import { Market } from '../market/market.entity';
import { SalesChannel } from '../sales-channel/sales-channel.entity';

import { Store } from './store.entity';

/**
 * While Channel still exists, each Channel is mirrored into one Store, one Market and one
 * SalesChannel, which all have the Channel's primary key. These are the mirrored columns, by the
 * entity and property they are written to, with the Channel value each one takes.
 *
 * @internal
 */
export const mirroredColumns = {
    Store: {
        code: (c: Channel) => c.code,
        defaultLanguageCode: (c: Channel) => c.defaultLanguageCode,
        trackInventory: (c: Channel) => c.trackInventory,
        outOfStockThreshold: (c: Channel) => c.outOfStockThreshold,
    },
    Market: {
        storeId: (c: Channel) => c.id,
        code: (c: Channel) => c.code,
        currencyCode: (c: Channel) => c.defaultCurrencyCode,
        defaultLanguageCode: (c: Channel) => c.defaultLanguageCode,
        availableLanguageCodes: (c: Channel) => c.availableLanguageCodes ?? [],
        pricesIncludeTax: (c: Channel) => c.pricesIncludeTax,
        taxCountryCode: (c: Channel) => c.taxCountryCode ?? null,
        defaultTaxZoneId: (c: Channel) => zoneId(c.defaultTaxZone),
        defaultShippingZoneId: (c: Channel) => zoneId(c.defaultShippingZone),
    },
    SalesChannel: {
        storeId: (c: Channel) => c.id,
        code: (c: Channel) => c.code,
        token: (c: Channel) => c.token,
        defaultMarketId: (c: Channel) => c.id,
    },
} as const;

/** @internal */
export type MirrorEntityName = keyof typeof mirroredColumns;

/**
 * The values of the mirrored columns of the entity, taken from the Channel.
 *
 * @internal
 */
export function mirrorValues(entityName: MirrorEntityName, channel: Channel): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(mirroredColumns[entityName])) {
        values[field] = (value as (c: Channel) => unknown)(channel);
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
 * Builds the Store, Market and SalesChannel which mirror the given Channel from its columns
 * alone, without a query. The result has the mirror rows' ids and mirrored columns, but no
 * custom fields, and the Store has no pool. It is used where the rows cannot be loaded, such as
 * a RequestContext serialized before the scope fields existed.
 *
 * @internal
 */
export function storeMirrorFromChannel(channel: Channel): {
    store: Store;
    market: Market;
    salesChannel: SalesChannel;
} {
    const market = new Market({ id: channel.id, ...mirrorValues('Market', channel) });
    // The relations themselves, where the Channel has them, so that reads like
    // `ctx.market.defaultTaxZone` see the same objects as `ctx.channel.defaultTaxZone`.
    market.defaultTaxZone = channel.defaultTaxZone;
    market.defaultShippingZone = channel.defaultShippingZone;
    return {
        store: new Store({ id: channel.id, ...mirrorValues('Store', channel) }),
        market,
        salesChannel: new SalesChannel({ id: channel.id, ...mirrorValues('SalesChannel', channel) }),
    };
}

import { ID } from '@vendure/common/lib/shared-types';

import { Channel } from '../channel/channel.entity';

import { Store } from './store.entity';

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
export function storeMirrorFromChannel(channel: Channel): { store: Store } {
    return { store: new Store({ id: channel.id, ...mirrorValues('Store', channel) }) };
}

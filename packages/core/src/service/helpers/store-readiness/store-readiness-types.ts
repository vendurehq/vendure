import { ID } from '@vendure/common/lib/shared-types';
import i18next from 'i18next';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import {
    StoreReadinessFinding,
    StoreReadinessFix,
    StoreReadinessMissingPrices,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';
import { Market } from '../../../entity/market/market.entity';
import { Store } from '../../../entity/store/store.entity';
import { Zone } from '../../../entity/zone/zone.entity';

/** The default Market of a Store, from the Store's Markets. */
export function pickDefaultMarket(
    store: Pick<Store, 'defaultMarketId'>,
    markets: Market[],
): Market | undefined {
    return (
        markets.find(market => idsAreEqual(market.id, store.defaultMarketId)) ??
        (markets.length ? markets[0] : undefined)
    );
}

/** Zone members are Regions. Only countries count as places an order can ship to. */
export function countryMembers(zone: Zone) {
    return zone.members.filter(member => member.type === 'country');
}

/** The prefix of the i18n keys of the core checks' messages and fix descriptions. */
const MESSAGE_KEY_PREFIX = 'message.store-readiness.';

/** What a core check says about a finding, besides its translated message and fixes. */
export interface FindingDefinition {
    code: string;
    severity: StoreReadinessSeverity;
    /** The key of the message under `message.store-readiness` in the i18n messages. */
    messageKey: string;
    variables?: Record<string, unknown>;
    /** The keys of further sentences of the message, which take the same variables. */
    sentenceKeys?: string[];
    storeId?: ID;
    entityType?: string;
    entityId?: ID;
    countryCode?: string;
    taxCategoryId?: ID;
    missingPrices?: StoreReadinessMissingPrices;
    fixes?: StoreReadinessFix[];
}

/** A finding of a core check, with its message translated in the context of the check. */
export function finding(ctx: RequestContext, definition: FindingDefinition): StoreReadinessFinding {
    const { messageKey, variables, sentenceKeys, fixes, ...rest } = definition;
    return {
        ...rest,
        message: [messageKey, ...(sentenceKeys ?? [])].map(key => translate(ctx, key, variables)).join(' '),
        fixes: fixes ?? [],
    };
}

/** A fix of a core check, with its description translated in the context of the check. */
export function fix(
    ctx: RequestContext,
    id: string,
    input: Record<string, unknown>,
    descriptionKey: string,
    variables?: Record<string, unknown>,
): StoreReadinessFix {
    return { id, input, description: translate(ctx, descriptionKey, variables) };
}

/**
 * Translates a key under `message.store-readiness`, in the language of the request. A context
 * which no request created, such as one of a script, has no translation of its own, so the key
 * is translated in the context's language with the server's messages.
 */
export function translate(ctx: RequestContext, key: string, variables?: Record<string, unknown>): string {
    const fullKey = `${MESSAGE_KEY_PREFIX}${key}`;
    const text = ctx.translate(fullKey, variables);
    if (text !== fullKey || !i18next.isInitialized) {
        return text;
    }
    return i18next.t(fullKey, { ...variables, lng: ctx.languageCode });
}

/**
 * A Store has no list of the Zones it ships to, so every Zone with at least one enabled country
 * counts.
 */
export function findShippingZones(zones: Zone[]): Zone[] {
    return zones.filter(zone => countryMembers(zone).some(member => member.enabled));
}

/** The first enabled country of the Zone, ordered by code, so repeated checks use the same one. */
export function sampleCountryCode(zone: Zone): string | undefined {
    return countryMembers(zone)
        .filter(member => member.enabled)
        .map(member => member.code)
        .sort((a, b) => a.localeCompare(b))[0];
}

/** The finding of a Store without a Market, which has no context to check in. */
export function noMarketFinding(ctx: RequestContext, store: Store): StoreReadinessFinding {
    return finding(ctx, {
        code: 'store.no-market',
        severity: StoreReadinessSeverity.ERROR,
        messageKey: 'no-market',
        variables: { store: store.code },
        storeId: store.id,
    });
}

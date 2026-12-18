import { validateContentLanguageSearch } from '@/vdb/hooks/use-content-languages.js';

import { validateStoreIdSearch } from '../../../../common/settings-store/settings-store.js';

// Carry a single id through setup. No URL from the caller is ever navigated to.
export function validateSetupSearch(search: Record<string, unknown>): {
    storeId?: string;
    variantId?: string;
    lang?: string;
} {
    const { variantId } = search;
    const id =
        typeof variantId === 'number' && Number.isSafeInteger(variantId) ? String(variantId) : variantId;
    return {
        storeId: validateStoreIdSearch(search).storeId,
        variantId: typeof id === 'string' && /^[\w-]+$/.test(id) && id !== 'new' ? id : undefined,
        // The language of the page's translated fields
        ...validateContentLanguageSearch(search),
    };
}

type Market = { id: string; code: string };
type Channel = {
    allowedMarkets: Market[];
    defaultMarket?: Market | null;
};

export function allowsMarket(channel: Channel, marketId: string) {
    return !channel.allowedMarkets.length || channel.allowedMarkets.some(market => market.id === marketId);
}

// The order of the allowedMarkets relation is not the Market resolution order.
// Only name the first allowed Market when there's a single choice.
export function channelDefault(channel: Channel, storeDefault: Market) {
    if (channel.defaultMarket && allowsMarket(channel, channel.defaultMarket.id)) {
        return channel.defaultMarket;
    }
    if (allowsMarket(channel, storeDefault.id)) {
        return storeDefault;
    }
    return channel.allowedMarkets.length === 1 ? channel.allowedMarkets[0] : undefined;
}

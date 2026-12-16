import { validateStoreIdSearch } from '../../../../common/settings-store/settings-store.js';

// Carry a single id through setup. No URL from the caller is ever navigated to.
export function validateSetupSearch(search: Record<string, unknown>): { storeId?: string; variantId?: string } {
    const { variantId } = search;
    const id = typeof variantId === 'number' && Number.isSafeInteger(variantId) ? String(variantId) : variantId;
    return {
        storeId: validateStoreIdSearch(search).storeId,
        variantId: typeof id === 'string' && /^[\w-]+$/.test(id) && id !== 'new' ? id : undefined,
    };
}

type Channel = {
    allowedMarkets: { id: string }[];
    defaultMarket?: { id: string; code: string } | null;
};

export function allowsMarket(channel: Channel, marketId: string) {
    return !channel.allowedMarkets.length || channel.allowedMarkets.some(market => market.id === marketId);
}

// The order of the allowedMarkets relation is not the Market resolution order.
// When neither default is allowed we can explain the fallback, but can't name it.
export function channelDefault(channel: Channel, storeDefault: { id: string; code: string }) {
    if (channel.defaultMarket && allowsMarket(channel, channel.defaultMarket.id)) {
        return channel.defaultMarket;
    }
    return allowsMarket(channel, storeDefault.id) ? storeDefault : undefined;
}

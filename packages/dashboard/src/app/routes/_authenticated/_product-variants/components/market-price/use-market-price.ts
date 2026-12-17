import { formatMoneyInputValue } from '@/vdb/components/data-input/money-input-utils.js';
import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { getScopeHeaders, getScopeKey } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { useState } from 'react';
import { toast } from 'sonner';
import { uiConfig } from 'virtual:vendure-ui-config';

import { priceListEntriesQueryKey } from '../../../_price-lists/hooks/use-price-list-entries.js';
import {
    noPreviousData,
    usePriceOptions,
    variantPriceListEntriesQueryKey,
    type VariantPriceList,
} from '../../../_price-lists/hooks/use-variant-price-lists.js';
import {
    createPriceListDocument,
    priceListEntriesDocument,
    priceListListDocument,
} from '../../../_price-lists/price-lists.graphql.js';
import { parsePrice, validQuantity, type PriceRow } from '../../utils/variant-prices.js';
import type { VariantPriceEditor } from '../use-variant-price-editor.js';

import {
    findMarketPriceLists,
    marketPriceListCodes,
    marketPriceListInput,
    type MarketPriceTarget,
} from './dedicated-list.js';
import {
    marketPriceChannelsDocument,
    marketPriceMarketsDocument,
    marketPricePreviewDocument,
    saveMarketPriceDocument,
} from './market-price.graphql.js';
import {
    allowsMarket,
    defaultChannel,
    isStaleFailure,
    marketConflicts,
    previewChanges,
    previewDestinations,
    saveChanges,
    type MarketPriceChange,
    type MarketPriceState,
} from './market-price.js';

export interface PreviewBuyer {
    id: string;
    name: string;
}

/** A Store list prices a global product, or a product of that same Store. */
function storePrices(product: VariantPriceEditor['access']['product'], storeId: string) {
    return product?.kind === 'GLOBAL' || (product?.kind === 'STORE' && product.storeId === storeId);
}

export function useMarketPrice(editor: VariantPriceEditor, open: boolean) {
    const { t } = useLingui();
    const queryClient = useQueryClient();
    const { hasPermissions, hasGlobalPermissions } = usePermissions();
    const { toMinorUnits } = useLocalFormat();
    const precision = useServerConfig()?.moneyStrategyPrecision ?? 2;
    const { context, access } = editor;
    const variantId = editor.id;
    const { scope } = context;

    // A global writer works in the global context and names the Store. A Store writer works in
    // its own Store only: the server refuses a Store context that reaches for another Store.
    const global = access.globalLists;
    const headers = global ? WITHOUT_SCOPE_HEADERS : getScopeHeaders(scope, uiConfig.api);
    const scopeKey = global ? 'GLOBAL' : getScopeKey(scope);
    const can = (permissions: string[]) =>
        global ? hasGlobalPermissions(permissions) : hasPermissions(permissions);
    const canCreate = can(['CreateCatalog', 'CreatePriceList']);
    const stores = (context.canReadLists ? (context.stores.data?.items ?? []) : [])
        .map(item => item.store)
        .filter(
            store =>
                storePrices(access.product, store.id) &&
                (global || (scope?.kind === 'STORE' && scope.storeId === store.id && access.updateLists)),
        );

    const [storeChoice, setStoreChoice] = useState<string>();
    const [marketId, setMarketId] = useState<string>();
    const [channelChoice, setChannelChoice] = useState<string>();
    const [amount, setAmount] = useState('');
    const [prefilled, setPrefilled] = useState<string>();
    const [quantity, setQuantity] = useState('1');
    const [buyer, setBuyer] = useState<PreviewBuyer | null>(null);
    const [mode, setMode] = useState<'set' | 'remove'>('set');
    const [failure, setFailure] = useState<string>();
    const [saving, setSaving] = useState(false);
    const debouncedAmount = useDebounce(amount, 250);

    const preferred = scope?.kind === 'STORE' ? stores.find(store => store.id === scope.storeId) : undefined;
    const store =
        stores.find(item => item.id === storeChoice) ??
        preferred ??
        (stores.length === 1 ? stores[0] : undefined);

    // The dialog's reads carry the variant, Store and Market in their keys. None of them shows the
    // previous Store's or Market's data while the next one loads.
    const markets = useQuery({
        queryKey: ['marketPriceMarkets', scopeKey, store?.id],
        queryFn: async () =>
            (await api.query(marketPriceMarketsDocument, { storeId: store!.id }, headers)).markets,
        enabled: open && !!store,
        ...noPreviousData,
    });
    const marketItems = markets.data?.items ?? [];
    const market = marketItems.find(item => item.id === marketId);
    const target: MarketPriceTarget | undefined =
        store && market
            ? {
                  storeId: store.id,
                  marketId: market.id,
                  currencyCode: market.currencyCode,
                  pricesIncludeTax: market.pricesIncludeTax,
              }
            : undefined;

    const channels = useQuery({
        queryKey: ['marketPriceChannels', scopeKey, store?.id],
        queryFn: async () =>
            (await api.query(marketPriceChannelsDocument, { storeId: store!.id }, headers)).salesChannels,
        enabled: open && !!store,
        retry: false,
        ...noPreviousData,
    });
    const channelItems = channels.data?.items ?? [];
    const selling = market ? channelItems.filter(item => allowsMarket(item, market.id)) : [];
    const channel =
        selling.find(item => item.id === channelChoice) ??
        (market ? defaultChannel(channelItems, market.id) : undefined);

    async function loadState(at: MarketPriceTarget) {
        const { priceLists } = await api.query(
            priceListListDocument,
            { options: { filter: { code: { in: marketPriceListCodes(at) } }, take: 10 } },
            headers,
        );
        const found = findMarketPriceLists(priceLists.items, at);
        const entryOf = async (list: VariantPriceList | undefined) =>
            list
                ? (
                      await api.query(
                          priceListEntriesDocument,
                          {
                              priceListId: list.id,
                              options: {
                                  filter: { productVariantId: { eq: variantId! }, minQuantity: { eq: 1 } },
                                  take: 1,
                              },
                          },
                          headers,
                      )
                  ).priceListEntries.items[0]
                : undefined;
        // Never read entries for a list that is not the flow's own: it is never written.
        const [entry, otherEntry] = await Promise.all([
            found.mismatches.length ? undefined : entryOf(found.list),
            entryOf(found.other),
        ]);
        return { ...found, entry, otherEntry };
    }

    const stateKey = ['marketPriceState', scopeKey, variantId, target];
    const state = useQuery({
        queryKey: stateKey,
        queryFn: () => loadState(target!),
        enabled: open && !!target && !!variantId,
        ...noPreviousData,
    });
    const known: MarketPriceState | undefined = state.data;
    const foreign = state.data?.list && state.data.mismatches.length ? state.data.list : undefined;

    // Show the saved Market price in the field the first time it loads for a Market.
    const prefillKey = target && state.data ? JSON.stringify(stateKey) : undefined;
    if (prefillKey && prefilled !== prefillKey) {
        setPrefilled(prefillKey);
        const price = state.data?.entry?.type === 'FIXED_PRICE' ? state.data.entry.price : undefined;
        if (price != null && amount === '') setAmount(formatMoneyInputValue(price, precision));
    }

    const parse = (value: string) =>
        // parsePrice reads only the value and type of a row.
        parsePrice({ value, type: 'FIXED_PRICE' } as PriceRow, precision, toMinorUnits);
    const price = parse(amount);
    // Compare amounts, not text: formatting "109" as "109.00" on blur is the same price, and must
    // not hold back a Save that the same click is making.
    const previewed = parse(debouncedAmount) === price;
    const count = Number(quantity);
    const validCount = validQuantity(count);
    const change = (value: string): MarketPriceChange | undefined => {
        if (mode === 'remove') return known?.entry ? { kind: 'remove' } : undefined;
        const minor = parse(value);
        return minor === undefined ? undefined : { kind: 'set', price: minor };
    };

    const { destinations, hidden } = market
        ? previewDestinations(market, marketItems, channel)
        : { destinations: [], hidden: 0 };
    const selections =
        variantId && store && channel && validCount
            ? destinations.map(destination => ({
                  productVariantId: variantId,
                  storeId: store.id,
                  marketId: destination.marketId,
                  salesChannelId: channel.id,
                  quantity: count,
                  ...(destination.countryCode ? { destinationCountryCode: destination.countryCode } : {}),
                  ...(buyer ? { buyer: { customerId: buyer.id } } : {}),
              }))
            : [];
    // A first Market price needs a new list. Without the right to create one, show only what
    // buyers pay now: the server refuses to preview a price the role cannot save.
    const proposed =
        known && target && variantId && !foreign && (known.list || canCreate)
            ? previewChanges(change(debouncedAmount), known, target, variantId)
            : {};
    const selectionsKey = JSON.stringify(selections);
    const preview = useQuery({
        queryKey: ['marketPricePreview', scopeKey, selectionsKey, proposed],
        queryFn: async () =>
            (await api.query(marketPricePreviewDocument, { input: { selections, ...proposed } }, headers))
                .previewBuyerPrices,
        enabled: open && selections.length > 0 && !!known,
        retry: false,
        // While the amount is typed, keep the rows of the same buyers and destinations.
        placeholderData: (previous, previousQuery) =>
            previousQuery?.queryKey[2] === selectionsKey ? previous : undefined,
    });
    // The estimate of the change being saved: for the typed amount, or for the removal. Rows kept
    // from the previous amount do not count. Without sales channels or a valid quantity there is no
    // estimate to wait for, and a failed estimate says so in the dialog: neither holds back a save.
    const estimated =
        (mode === 'remove' || previewed) &&
        (selections.length === 0 || preview.isError || (preview.isSuccess && !preview.isPlaceholderData));

    const options = usePriceOptions(context);
    const entries = context.entries.data ?? [];
    const variantLists = entries.flatMap(entry => (entry.priceList ? [entry.priceList] : []));
    const lists = [...variantLists, ...options.lists, ...[known?.list, known?.other].filter(item => !!item)];
    const conflicts = target
        ? marketConflicts(
              [...variantLists, ...options.lists],
              target,
              new Set(variantLists.map(list => list.id)),
              new Set([state.data?.list?.id, state.data?.other?.id].filter(id => id != null)),
          )
        : [];
    // Conflicts come only from lists this role can read. Say so when some were not read.
    const listsIncomplete =
        !context.canReadLists || context.entries.isError || options.isError || !!options.hasNextPage;

    function reset() {
        setStoreChoice(undefined);
        setMarketId(undefined);
        setChannelChoice(undefined);
        setAmount('');
        setPrefilled(undefined);
        setQuantity('1');
        setBuyer(null);
        setMode('set');
        setFailure(undefined);
    }

    async function invalidate(listId?: string) {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['marketPriceState'] }),
            queryClient.invalidateQueries({ queryKey: ['marketPricePreview'] }),
            queryClient.invalidateQueries({ queryKey: variantPriceListEntriesQueryKey(variantId) }),
            queryClient.invalidateQueries({ queryKey: context.listKey }),
            ...(listId
                ? [queryClient.invalidateQueries({ queryKey: priceListEntriesQueryKey(listId) })]
                : []),
        ]);
    }

    /**
     * Creates the dedicated list. Another save may have created it a moment earlier: the code is
     * unique per Store, so only one list can exist. Use that one while it is still the flow's own.
     */
    async function createList(at: MarketPriceTarget, marketCode: string) {
        try {
            const { createPriceList } = await api.mutate(
                createPriceListDocument,
                { input: marketPriceListInput(at, marketCode) },
                headers,
            );
            return createPriceList.id;
        } catch (error) {
            const fresh = await loadState(at);
            if (!fresh.list || fresh.mismatches.length) throw error;
            return fresh.list.id;
        }
    }

    async function save() {
        const next = change(amount);
        if (!target || !market || !known || foreign || !variantId || !store || !next || saving) {
            return false;
        }
        setSaving(true);
        setFailure(undefined);
        let listId = known.list?.id;
        try {
            if (!listId) {
                if (next.kind === 'remove') return false;
                listId = await createList(target, market.code);
            }
            const { savePriceListEntryChanges: result } = await api.mutate(
                saveMarketPriceDocument,
                { input: saveChanges(next, known, listId, variantId) },
                headers,
            );
            if (!result.saved) {
                setFailure(
                    result.failures.some(isStaleFailure)
                        ? t`Someone else changed this Market price while you were editing. The prices below are current again. Check them and save again.`
                        : result.failures.map(item => item.message).join(' '),
                );
                await invalidate(listId);
                return false;
            }
            await invalidate(listId);
            toast.success(next.kind === 'remove' ? t`Market price removed` : t`Market price saved`);
            return true;
        } catch (error) {
            setFailure(
                isForbiddenError(error)
                    ? t`Your role cannot save prices for this Market. Ask an administrator who manages prices in ${store.code}.`
                    : error instanceof Error
                      ? error.message
                      : t`Could not save the Market price.`,
            );
            await invalidate(listId);
            return false;
        } finally {
            setSaving(false);
        }
    }

    return {
        stores,
        store,
        setStore: (id: string) => {
            setStoreChoice(id);
            setMarketId(undefined);
            setChannelChoice(undefined);
            setFailure(undefined);
        },
        markets,
        marketItems,
        // Only the first page of Markets and sales channels is read. Say so when a Store has more.
        marketsTruncated: !!markets.data && markets.data.totalItems > markets.data.items.length,
        market,
        setMarket: (id: string) => {
            setMarketId(id);
            setAmount('');
            setPrefilled(undefined);
            setMode('set');
            setFailure(undefined);
        },
        target,
        channels,
        channelsTruncated: !!channels.data && channels.data.totalItems > channels.data.items.length,
        selling,
        channel,
        setChannel: setChannelChoice,
        amount,
        setAmount: (value: string) => {
            setAmount(value);
            setFailure(undefined);
        },
        price,
        formatAmount: () => {
            if (price !== undefined) setAmount(formatMoneyInputValue(price, precision));
        },
        quantity,
        setQuantity,
        validCount,
        buyer,
        setBuyer,
        mode,
        setMode: (next: 'set' | 'remove') => {
            setMode(next);
            setFailure(undefined);
        },
        state,
        foreign,
        destinations,
        hidden,
        preview,
        previewStale: mode === 'set' && !previewed,
        conflicts,
        listsIncomplete,
        lists,
        canCreate,
        failure,
        saving,
        canSave:
            !!target &&
            !!known &&
            !foreign &&
            !!change(amount) &&
            // The operator sees what buyers pay after the change before saving it.
            estimated &&
            !saving &&
            (!!known.list || canCreate),
        save,
        reset,
    };
}

export type MarketPrice = ReturnType<typeof useMarketPrice>;

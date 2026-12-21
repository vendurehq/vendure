import { api } from '@/vdb/graphql/api.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { useQueries } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { marketPriceChannelsDocument } from '../../_product-variants/components/market-price/market-price.graphql.js';
import { priceEditorPreviewDocument } from '../components/price-editor/price-editor.graphql.js';
import type { EditorStores } from '../utils/price-editor-cells.js';
import { parseValue, type Draft } from '../utils/price-editor-drafts.js';
import {
    concurrencyLimit,
    PREVIEW_CONCURRENCY,
    reviewCounts,
    reviewPlan,
    reviewRequests,
    rowBlocker,
    rowKey,
    type NotChecked,
    type PreviewRow,
    type ReviewPlan,
    type ReviewRow,
    type StoreSalesChannels,
} from '../utils/price-editor-review.js';

/** A row of the review: its result, or why it has none. */
export type ReviewRowState = ReviewRow &
    ({ result: PreviewRow; notChecked?: undefined } | { result?: undefined; notChecked: NotChecked });

/** Before the Stores and Markets load, nothing is planned: no row, and no draft reaches no Market. */
const noPlan: ReviewPlan = { rows: [], sellerDrafts: [], unreached: [], notFullyChecked: [] };

/**
 * What buyers pay now and with the drafts. It reads the sales channels of the Stores the changes
 * reach, then previews the buyer prices in requests within the server's limits, three at a time. A
 * Store the role can't read or preview is not checked, and is never retried in a broader scope.
 * Mount it only while the review shows: it checks from the moment it mounts.
 */
export function usePriceEditorReview({
    drafts,
    stores,
    storesFailed,
    retryStores,
    global,
    precision,
    headers,
}: {
    drafts: Draft[];
    /** The Stores and their Markets, undefined until they load. */
    stores: EditorStores | undefined;
    storesFailed: boolean;
    retryStores: () => void;
    global: boolean;
    precision: number;
    headers: Record<string, string>;
}) {
    const [limit] = useState(() => concurrencyLimit(PREVIEW_CONCURRENCY));
    // A value that is not a price can't be checked. The review can't open while there is one.
    const prices = useMemo(
        () =>
            drafts.filter(
                draft => draft.change.kind !== 'set' || parseValue(draft.change, draft.list, precision).ok,
            ),
        [drafts, precision],
    );
    const storeIds = useMemo(
        () => [...new Set(reviewPlan(prices, stores, new Map(), global).rows.map(row => row.storeId))],
        [prices, stores, global],
    );
    const channelQueries = useQueries({
        queries: storeIds.map(storeId => ({
            queryKey: ['priceEditorReviewChannels', storeId, headers],
            retry: false,
            queryFn: async () =>
                (await api.query(marketPriceChannelsDocument, { storeId }, headers)).salesChannels.items,
        })),
    });
    const channels = new Map<string, StoreSalesChannels>(
        storeIds.map((storeId, index) => {
            const query = channelQueries[index];
            const state: StoreSalesChannels = query.data
                ? { kind: 'loaded', channels: query.data }
                : query.isError
                  ? { kind: isForbiddenError(query.error) ? 'forbidden' : 'error' }
                  : { kind: 'loading' };
            return [storeId, state];
        }),
    );
    // Each Store adds its rows to the requests once its sales channels arrive. The query keys hold
    // the inputs, so requests that are built again with the same input are not sent again.
    const plan = stores ? reviewPlan(prices, stores, channels, global) : noPlan;
    const requests = reviewRequests(
        plan.rows.filter(row => !rowBlocker(row, channels.get(row.storeId))),
        precision,
    );
    const previewQueries = useQueries({
        queries: requests.map(request => ({
            queryKey: ['priceEditorReview', request.input, headers],
            retry: false,
            queryFn: () =>
                limit(async () => {
                    const { previewBuyerPrices } = await api.query(
                        priceEditorPreviewDocument,
                        { input: request.input },
                        headers,
                    );
                    return previewBuyerPrices;
                }),
        })),
    });

    const results = new Map<string, PreviewRow>();
    const failed = new Map<string, NotChecked>();
    requests.forEach((request, index) => {
        const query = previewQueries[index];
        // A check that is running counts as not checked yet, also when it has earlier results.
        if (query.isFetching) {
            return;
        }
        for (const result of query.data ?? []) {
            results.set(
                rowKey({
                    variantId: result.productVariantId,
                    storeId: result.storeId,
                    marketId: result.marketId,
                    quantity: result.quantity,
                }),
                result,
            );
        }
        if (query.isError) {
            const reason = isForbiddenError(query.error) ? 'forbidden' : 'error';
            request.rows.forEach(row => failed.set(row.key, reason));
        }
    });
    const rows: ReviewRowState[] = plan.rows.map(row => {
        const result = results.get(row.key);
        if (result) {
            return { ...row, result };
        }
        return {
            ...row,
            notChecked: rowBlocker(row, channels.get(row.storeId)) ?? failed.get(row.key) ?? 'loading',
        };
    });
    const retries = [
        ...(storesFailed ? [retryStores] : []),
        ...[...channelQueries, ...previewQueries]
            .filter(query => query.isError && !isForbiddenError(query.error))
            .map(query => () => void query.refetch()),
    ];
    return {
        /** Whether the Stores and Markets that the checks need are loaded. */
        stores: stores ? ('loaded' as const) : storesFailed ? ('failed' as const) : ('loading' as const),
        rows,
        sellerDrafts: plan.sellerDrafts,
        unreached: plan.unreached,
        notFullyChecked: plan.notFullyChecked,
        counts: reviewCounts(plan.rows, results),
        /** Every check has returned or failed. */
        settled: !!stores && rows.every(row => row.notChecked !== 'loading'),
        requests: {
            done: previewQueries.filter(query => !query.isPending && !query.isFetching).length,
            total: requests.length,
        },
        retry: retries.length ? () => retries.forEach(retry => retry()) : undefined,
    };
}

export type PriceEditorReview = ReturnType<typeof usePriceEditorReview>;

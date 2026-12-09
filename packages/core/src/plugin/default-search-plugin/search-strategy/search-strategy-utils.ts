import {
    Coordinate,
    CurrencyCode,
    PriceRange,
    SearchResult,
    SearchResultAsset,
    SearchResultSortParameter,
    SinglePrice,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';

import { RequestContext } from '../../../api/common/request-context';
import { NotPurchasableReason } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { toApiNotPurchasableReason } from '../../../service/helpers/utils/not-purchasable-reason';
import { getReadableOwners } from '../../../service/helpers/utils/owner-scope';

/**
 * The reasons which the index records, from the closest to being purchasable. A grouped result
 * gives the reason of its variant with the lowest rank. A disabled variant ranks after them all.
 */
export const NOT_PURCHASABLE_RANKS = [
    'OUT_OF_STOCK',
    'PRICE_MISSING',
    'MARKET_EXCLUDED',
    'NOT_LISTED',
] as const;

/**
 * @description
 * Maps a row of the {@link SqlSearchStrategy} statement to a SearchResult. A row without a
 * price has a `null` price: the variant has no price in the Market, or the context has no Market.
 * An Asset which the context does not see, such as one owned by another Store, is left out.
 *
 * @docsCategory DefaultSearchPlugin
 */
export function mapToSearchResult(ctx: RequestContext, raw: any, grouped: boolean): SearchResult {
    const priceOf = (min: unknown, max: unknown, value: unknown): PriceRange | SinglePrice | null => {
        if (grouped) {
            return min == null || max == null ? null : { min: Number(min), max: Number(max) };
        }
        return value == null ? null : { value: Number(value) };
    };
    const assetOf = (prefix: 'product' | 'productVariant'): SearchResultAsset | undefined => {
        const id = raw[`${prefix}AssetId`];
        const visible = isVisibleTo(
            ctx,
            raw[`${prefix}AssetOwnerStoreId`],
            raw[`${prefix}AssetOwnerSellerId`],
        );
        return id == null || !visible
            ? undefined
            : {
                  id,
                  preview: raw[`${prefix}Preview`],
                  focalPoint: parseFocalPoint(raw[`${prefix}PreviewFocalPoint`]),
              };
    };
    const storeIds = splitIds(raw.storeIds);
    // Without a Market, nothing can be bought. A grouped result can be bought when a variant can.
    const reason: NotPurchasableReason | null =
        raw.purchasable == null
            ? 'NOT_LISTED'
            : toBoolean(raw.purchasable)
              ? null
              : (NOT_PURCHASABLE_RANKS[Number(raw.notPurchasableRank)] ?? 'NOT_LISTED');
    return {
        sku: raw.sku,
        slug: raw.slug,
        price: priceOf(raw.minPrice, raw.maxPrice, raw.price),
        priceWithTax: priceOf(raw.minPriceWithTax, raw.maxPriceWithTax, raw.priceWithTax),
        enabled: toBoolean(raw.enabled),
        currencyCode: (raw.currencyCode ?? null) as CurrencyCode,
        productVariantId: raw.productVariantId,
        productId: raw.productId,
        productName: raw.productName,
        productVariantName: raw.productVariantName,
        description: raw.description,
        facetIds: splitIds(raw.facetIds),
        facetValueIds: splitIds(raw.facetValueIds),
        collectionIds: splitIds(raw.collectionIds),
        // TODO(v4-channels P11-2): channelIds is deprecated, and has the ids of the Stores, which are those of their Channels while Channel exists.
        channelIds: storeIds,
        storeIds,
        productAsset: assetOf('product'),
        productVariantAsset: assetOf('productVariant'),
        score: Number(raw.score) || 0,
        purchasable: {
            isPurchasable: reason == null,
            reason: reason == null ? null : toApiNotPurchasableReason(ctx, reason),
        },
        offerPriceRange: rangeOf(raw.offerMinPrice, raw.offerMaxPrice),
        offerPriceRangeWithTax: rangeOf(raw.offerMinPriceWithTax, raw.offerMaxPriceWithTax),
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-ignore
        inStock: raw.inStock == null ? null : toBoolean(raw.inStock),
    } as SearchResult;
}

/**
 * A price range from a minimum and maximum, or undefined when either is missing.
 */
export function rangeOf(min: unknown, max: unknown): PriceRange | undefined {
    return min == null || max == null ? undefined : { min: Number(min), max: Number(max) };
}

/**
 * Parses an aggregate of `[id, count]` pairs, as JSON text or as parsed JSON, into a map of id to
 * count.
 */
export function parseCountPairs(value: unknown): Map<ID, number> {
    const result = new Map<ID, number>();
    const pairs = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
    if (Array.isArray(pairs)) {
        for (const pair of pairs) {
            if (Array.isArray(pair) && pair[0] != null) {
                result.set(String(pair[0]), Number(pair[1]));
            }
        }
    }
    return result;
}

/** Whether the context sees an Asset of the given owner: see `getReadableOwners()` */
function isVisibleTo(ctx: RequestContext, ownerStoreId: ID | null, ownerSellerId: ID | null): boolean {
    const owners = getReadableOwners(ctx);
    if (!owners) {
        return true;
    }
    return owners.some(owner => {
        if (owner.kind === 'seller') {
            return ownerSellerId != null && idsAreEqual(ownerSellerId, owner.sellerId);
        }
        if (owner.kind === 'store') {
            return ownerSellerId == null && ownerStoreId != null && idsAreEqual(ownerStoreId, owner.storeId);
        }
        return ownerSellerId == null && ownerStoreId == null;
    });
}

/** The ids of a JSON array aggregate: see `SearchSqlDialect.idArray` */
function splitIds(value: unknown): string[] {
    const ids = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
    if (!Array.isArray(ids)) {
        return [];
    }
    return unique(ids.filter(id => id != null).map(id => String(id)));
}

function toBoolean(value: unknown): boolean {
    return value === true || value === 1 || value === '1' || value === 't' || value === 'true';
}

function parseFocalPoint(focalPoint: any): Coordinate | undefined {
    if (focalPoint && typeof focalPoint === 'string') {
        try {
            return JSON.parse(focalPoint);
        } catch (e: any) {
            // fall though
        }
    }
    return;
}

/**
 * Returns true if the given sort parameter actually specifies a field to sort by.
 *
 * Clients built with GraphQL code generation commonly send `sort: {}` when the user has
 * not selected any sort order. Since an empty object is truthy, it must not be treated as
 * an explicit sort, otherwise no ordering would be applied at all and the relevance
 * ordering which applies when searching by term would be silently suppressed.
 */
export function hasSortParameter(sort?: SearchResultSortParameter | null): sort is SearchResultSortParameter {
    return sort != null && Object.values(sort).some(value => value != null);
}

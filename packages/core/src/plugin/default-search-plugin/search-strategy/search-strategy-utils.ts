import {
    Coordinate,
    CurrencyCode,
    PriceRange,
    PurchasableStatus,
    SearchResult,
    SearchResultAsset,
    SearchResultSortParameter,
    SinglePrice,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';

import { RequestContext } from '../../../api/common/request-context';
import { NotPurchasableCause } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { getReadScope } from '../../../service/helpers/scope/owner-scope';
import { toApiNotPurchasableReason } from '../../../service/helpers/utils/not-purchasable-reason';

/**
 * The reasons which the index records, from the closest to being purchasable. A grouped result
 * gives the reason of its variant with the lowest rank. A disabled variant ranks after them all.
 */
export const NOT_PURCHASABLE_RANKS = [
    'OUT_OF_STOCK',
    'PRICE_MISSING',
    'NOT_IN_MARKET',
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
    const reason: NotPurchasableCause | null =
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
        sellerId: raw.defaultSellerId ?? undefined,
        currencyCode: (raw.currencyCode ?? null) as CurrencyCode,
        productVariantId: raw.productVariantId,
        productId: raw.productId,
        productName: raw.productName,
        productVariantName: raw.productVariantName,
        description: raw.description,
        facetIds: splitIds(raw.facetIds),
        facetValueIds: splitIds(raw.facetValueIds),
        collectionIds: splitIds(raw.collectionIds),
        storeIds,
        productAsset: assetOf('product'),
        productVariantAsset: assetOf('productVariant'),
        score: Number(raw.score) || 0,
        purchasable: toSearchPurchasableStatus(ctx, [reason]),
        offerPriceRange: rangeOf(raw.offerMinPrice, raw.offerMaxPrice),
        offerPriceRangeWithTax: rangeOf(raw.offerMinPriceWithTax, raw.offerMaxPriceWithTax),
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-ignore
        inStock: raw.inStock == null ? null : toBoolean(raw.inStock),
    } as SearchResult;
}

/**
 * @description
 * The `SearchResult.purchasable` of a result, from the reason of each of its variants, which is
 * `null` for a variant that can be bought. A grouped result can be bought when one of its variants
 * can. Otherwise it has the reason closest to being purchasable, in the form which the API of the
 * context gives: the Shop API does not say why a variant is unavailable.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
export function toSearchPurchasableStatus(
    ctx: RequestContext,
    reasons: Array<NotPurchasableCause | null>,
): { isPurchasable: boolean; reason: PurchasableStatus['reason'] | null } {
    if (reasons.includes(null)) {
        return { isPurchasable: true, reason: null };
    }
    const closest = NOT_PURCHASABLE_RANKS.find(reason => reasons.includes(reason)) ?? 'NOT_LISTED';
    return {
        isPurchasable: false,
        reason: toApiNotPurchasableReason(ctx, closest) as PurchasableStatus['reason'],
    };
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

/** Whether the result shows an Asset of the given owner: the rule of `isAssetShownWithHost()` */
function isVisibleTo(ctx: RequestContext, ownerStoreId: ID | null, ownerSellerId: ID | null): boolean {
    const owners = getReadScope(ctx).owners;
    if (!owners) {
        return true;
    }
    if (!ctx.isSellerContext && ownerSellerId != null) {
        // The Store sells the Products of its Sellers, so it shows their images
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

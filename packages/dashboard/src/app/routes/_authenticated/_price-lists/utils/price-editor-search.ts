import { PRICE_LIST_PERMISSIONS } from '../../_product-variants/utils/variant-prices.js';

/** Variants per page of the price editor. */
export const PRICE_EDITOR_PAGE_SIZE = 25;

/** The most ids a source names: selected variants or products. */
export const MAX_SOURCE_IDS = 100;

/** The most price lists the editor shows side by side. */
export const MAX_PRICE_COLUMNS = 20;

/**
 * Where the rows of the price editor come from: selected variants, the variants of selected
 * products, the variants a price list has entries for, or the variants without a price in a Market.
 */
export type PriceEditorSource =
    | { kind: 'variants'; ids: string[] }
    | { kind: 'products'; ids: string[] }
    | { kind: 'list'; id: string }
    | { kind: 'missing'; marketId: string };

export interface PriceEditorSearch {
    /** The source, as `sourceParam` writes it. */
    source?: string;
    /** The ids of the price lists shown as columns, in order, comma separated. */
    lists?: string;
    page?: number;
}

// Entity ids are numbers or UUIDs. Anything else in the URL is dropped.
const ID = /^[\w-]{1,64}$/;

/** Valid, unique ids in their order, at most `max` of them. */
export function parseIds(value: unknown, max: number): string[] {
    if (typeof value !== 'string' && typeof value !== 'number') {
        return [];
    }
    const ids = String(value)
        .split(',')
        .map(id => id.trim())
        .filter(id => ID.test(id));
    return [...new Set(ids)].slice(0, max);
}

export function parseSource(value: unknown): PriceEditorSource | undefined {
    if (typeof value !== 'string') {
        return;
    }
    const separator = value.indexOf(':');
    if (separator < 0) {
        return;
    }
    const kind = value.slice(0, separator);
    const rest = value.slice(separator + 1);
    if (kind === 'variants' || kind === 'products') {
        const ids = parseIds(rest, MAX_SOURCE_IDS);
        return ids.length ? { kind, ids } : undefined;
    }
    if ((kind === 'list' || kind === 'missing') && ID.test(rest)) {
        return kind === 'list' ? { kind, id: rest } : { kind, marketId: rest };
    }
}

export function sourceParam(source: PriceEditorSource) {
    switch (source.kind) {
        case 'variants':
        case 'products':
            return `${source.kind}:${source.ids.join(',')}`;
        case 'list':
            return `list:${source.id}`;
        case 'missing':
            return `missing:${source.marketId}`;
    }
}

/**
 * The search of the price editor. Only known values pass, ids are capped, and the source is
 * written again in its normal form, so one view has one URL.
 */
export function validatePriceEditorSearch(search: Record<string, unknown>): PriceEditorSearch {
    const source = parseSource(search.source);
    const lists = parseIds(search.lists, MAX_PRICE_COLUMNS);
    const page = Number(search.page);
    return {
        source: source && sourceParam(source),
        lists: lists.length ? lists.join(',') : undefined,
        page: Number.isSafeInteger(page) && page > 1 ? page : undefined,
    };
}

/**
 * Whether a role can open the price editor. It reads the variants and their price lists, and
 * ReadCatalog covers both.
 */
export function canOpenPriceEditor(hasPermissions: (permissions: string[]) => boolean) {
    return hasPermissions(['ReadCatalog', 'ReadProduct']) && hasPermissions(['ReadCatalog', 'ReadPriceList']);
}

/** Whether the role can change price lists, so the price editor edits rather than compares. */
export function canEditPrices(hasPermissions: (permissions: string[]) => boolean) {
    return hasPermissions(PRICE_LIST_PERMISSIONS);
}

/** The link that opens the price editor on a source. */
export function priceEditorLink(source: PriceEditorSource) {
    return { to: '/price-lists/edit-prices', search: { source: sourceParam(source) } } as const;
}

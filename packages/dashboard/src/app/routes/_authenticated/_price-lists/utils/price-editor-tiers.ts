import { validQuantity } from '../../_product-variants/utils/variant-prices.js';

import type { EditorVariant } from './price-editor-cells.js';
import type { Draft } from './price-editor-drafts.js';

/** A row of the editor: a variant at quantity 1, or one of its quantity tiers under it. */
export interface EditorRow<V extends EditorVariant = EditorVariant> {
    key: string;
    variant: V;
    minQuantity: number;
    /** The variant's tiers above quantity 1, shown or not. The same on each row of the variant. */
    tiers: number[];
}

export function rowKey(variantId: string, minQuantity: number) {
    return `${variantId}:${minQuantity}`;
}

/**
 * The editor's rows: each variant at quantity 1, and under it the tiers of the variants whose
 * tiers show. A variant's tiers are the quantities above 1 that one of the lists on screen holds
 * an entry at, a draft is at, or that the operator added. A tier whose entries have removal
 * drafts stays until the save, so the removals show.
 */
export function editorRows<V extends EditorVariant>(
    variants: V[],
    listIds: ReadonlySet<string>,
    drafts: Iterable<Draft>,
    added: ReadonlyMap<string, ReadonlySet<number>>,
    showsTiers: (variantId: string) => boolean,
): Array<EditorRow<V>> {
    const drafted = new Map<string, number[]>();
    for (const draft of drafts) {
        if (draft.minQuantity > 1 && listIds.has(draft.list.id)) {
            drafted.set(draft.variant.id, [...(drafted.get(draft.variant.id) ?? []), draft.minQuantity]);
        }
    }
    return variants.flatMap(variant => {
        const quantities = new Set([...(drafted.get(variant.id) ?? []), ...(added.get(variant.id) ?? [])]);
        for (const entry of variant.entries) {
            if (entry.minQuantity > 1 && listIds.has(entry.priceListId)) {
                quantities.add(entry.minQuantity);
            }
        }
        const tiers = [...quantities].sort((a, b) => a - b);
        const shown = showsTiers(variant.id) ? tiers : [];
        return [1, ...shown].map(minQuantity => ({
            key: rowKey(variant.id, minQuantity),
            variant,
            minQuantity,
            tiers,
        }));
    });
}

/** Why a typed minimum quantity can't start a new tier: it is not a quantity, or the tier exists. */
export type NewTierError = 'notAQuantity' | 'exists';

/**
 * Whether a typed minimum quantity can start a new tier of a variant. A tier starts at 2 or more,
 * because quantity 1 is the variant's own row. Each list holds one entry per variant and minimum
 * quantity, so a tier that exists is never added twice.
 */
export function newTierError(text: string, tiers: readonly number[]): NewTierError | undefined {
    const value = text.trim();
    const quantity = /^\d{1,10}$/.test(value) ? Number(value) : Number.NaN;
    if (!validQuantity(quantity) || quantity < 2) {
        return 'notAQuantity';
    }
    if (tiers.includes(quantity)) {
        return 'exists';
    }
}

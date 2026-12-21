import type { ResultOf, VariablesOf } from '@/vdb/graphql/graphql.js';

import { expectation } from '../../../../common/prices/market-price/market-price.js';
import { MAX_ENTRY_CHANGES } from '../../../../common/prices/price-list-input.js';
import type { savePriceListEntryChangesDocument } from '../price-lists.graphql.js';

import { parseValue, type Draft } from './price-editor-drafts.js';

export type SaveInput = VariablesOf<typeof savePriceListEntryChangesDocument>['input'];
export type SaveFailure = ResultOf<
    typeof savePriceListEntryChangesDocument
>['savePriceListEntryChanges']['failures'][number];

/** One request of a save: changes in one write scope, which the server saves all or none of. */
export interface SavePart<S> {
    scope: S;
    drafts: Draft[];
    input: SaveInput;
    /** The cell of each upsert and removal of the input, in order, to map failures back. */
    upsertKeys: string[];
    removalKeys: string[];
}

/**
 * Splits drafts into the parts that `savePriceListEntryChanges` takes: at most `max` changes, all
 * in one write scope, and every change of a variant in the same part. A variant's buyer price
 * depends on its own entries only, so a part never leaves one of them half saved. Drafts keep
 * their order. A draft that the role can't write has no scope, and is returned in `denied`.
 */
export function saveParts<S>(
    drafts: Draft[],
    scopeOf: (draft: Draft) => S | undefined,
    precision: number,
    max = MAX_ENTRY_CHANGES,
) {
    const scopes = new Map<string, { scope: S; variants: Map<string, Draft[]> }>();
    const denied: Draft[] = [];
    for (const draft of drafts) {
        const scope = scopeOf(draft);
        if (!scope) {
            denied.push(draft);
            continue;
        }
        const scopeKey = JSON.stringify(scope);
        const group = scopes.get(scopeKey) ?? { scope, variants: new Map<string, Draft[]>() };
        group.variants.set(draft.variant.id, [...(group.variants.get(draft.variant.id) ?? []), draft]);
        scopes.set(scopeKey, group);
    }
    const parts: Array<SavePart<S>> = [];
    for (const { scope, variants } of scopes.values()) {
        let current: Draft[] = [];
        const flush = () => {
            if (current.length) {
                parts.push(savePart(scope, current, precision));
            }
            current = [];
        };
        for (const changes of variants.values()) {
            if (current.length + changes.length > max) {
                flush();
            }
            // Only a variant with more changes than a part takes is split.
            for (let start = 0; start < changes.length; start += max) {
                if (start > 0) {
                    flush();
                }
                current.push(...changes.slice(start, start + max));
            }
        }
        flush();
    }
    return { parts, denied };
}

/**
 * The upserts and removals of drafts, without the entries they expect: what a buyer price preview
 * applies. Every draft must hold a price.
 */
export function entryChanges(drafts: Draft[], precision: number) {
    const upserts = drafts.flatMap(draft => {
        const { change } = draft;
        if (change.kind !== 'set') {
            return [];
        }
        const parsed = parseValue(change, draft.list, precision);
        if (!parsed.ok) {
            throw new Error(`The draft of ${draft.key} is not a price`);
        }
        const amount = parsed.amount;
        return [
            {
                draft,
                upsert: {
                    priceListId: draft.list.id,
                    entry: {
                        productVariantId: draft.variant.id,
                        minQuantity: draft.minQuantity,
                        type: change.type,
                        ...(change.type === 'FIXED_PRICE' ? { price: amount } : { percentage: amount }),
                    },
                },
            },
        ];
    });
    const removals = drafts.flatMap(draft =>
        draft.change.kind === 'remove'
            ? [
                  {
                      draft,
                      removal: {
                          priceListId: draft.list.id,
                          productVariantId: draft.variant.id,
                          minQuantity: draft.minQuantity,
                      },
                  },
              ]
            : [],
    );
    return { upserts, removals };
}

function savePart<S>(scope: S, drafts: Draft[], precision: number): SavePart<S> {
    const { upserts, removals } = entryChanges(drafts, precision);
    return {
        scope,
        drafts,
        upsertKeys: upserts.map(({ draft }) => draft.key),
        removalKeys: removals.map(({ draft }) => draft.key),
        input: {
            upserts: upserts.map(({ draft, upsert }) => ({ ...upsert, expected: expectation(draft.read) })),
            removals: removals.map(({ draft, removal }) => ({
                ...removal,
                expected: expectation(draft.read),
            })),
        },
    };
}

/** The cell of each failure of a part. */
export function failedCells(
    part: Pick<SavePart<unknown>, 'upsertKeys' | 'removalKeys'>,
    failures: SaveFailure[],
) {
    return new Map(
        failures.flatMap(failure => {
            const key = (failure.kind === 'UPSERT' ? part.upsertKeys : part.removalKeys)[failure.index];
            return key ? [[key, failure] as const] : [];
        }),
    );
}

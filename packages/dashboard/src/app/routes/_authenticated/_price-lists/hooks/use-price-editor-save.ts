import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';
import { getScopeHeaders } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

import { isStaleFailure } from '../../../../common/prices/market-price/market-price.js';
import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';
import {
    PRICE_LIST_PERMISSIONS,
    priceTarget,
    readOf,
    type EntryRead,
} from '../../../../common/prices/variant-prices.js';
import {
    priceEditorVariantsDocument,
    validatePriceEditorChangesDocument,
} from '../components/price-editor/price-editor.graphql.js';
import { savePriceListEntryChangesDocument } from '../price-lists.graphql.js';
import {
    applyDrafts,
    cellKey,
    dropSaved,
    noDrafts,
    parseValue,
    rebaseDrafts,
    redoDrafts,
    undoDrafts,
    type Draft,
    type DraftState,
} from '../utils/price-editor-drafts.js';
import { failedCells, saveParts, type SaveFailure } from '../utils/price-editor-save.js';

import { ENTRIES_PER_VARIANT } from './use-price-editor-data.js';

/** Why a cell was not saved. `stale`: someone else changed its entry since it was read. */
export interface CellFailure {
    message: string;
    stale: boolean;
}

/** Where a save is: checking every part, or saving them one after another. */
export interface SaveProgress {
    phase: 'checking' | 'saving';
    done: number;
    parts: number;
}

/** How the last save ended, for the notice above the grid. Undefined after a full save. */
export interface SaveOutcome {
    saved: number;
    total: number;
    stale: boolean;
    /** A request that failed outright, such as a lost connection. */
    error?: string;
    /** The changed prices could not be read again. Their drafts stay, and a retry reads them again. */
    reloadError?: string;
}

/**
 * The drafts of the price editor and their save. Every edit is a draft until Save. Save checks
 * every part first, and a failing check stops it before anything is written. Then it saves the
 * parts in order, each one fully or not at all, and stops at the first part that fails: the parts
 * before it stay saved, and the drafts of the rest stay with their errors.
 */
export function usePriceEditorSave(scope: DashboardScope | undefined, readHeaders: Record<string, string>) {
    const { t } = useLingui();
    const queryClient = useQueryClient();
    const { hasGlobalPermissions, hasPermissions } = usePermissions();
    const precision = useServerConfig()?.moneyStrategyPrecision ?? 2;
    const globalLists = hasGlobalPermissions(PRICE_LIST_PERMISSIONS);
    const updateLists = hasPermissions(PRICE_LIST_PERMISSIONS);
    const [{ state, failures }, setEditor] = useState<{
        state: DraftState;
        failures: ReadonlyMap<string, CellFailure>;
    }>({ state: noDrafts, failures: new Map() });
    const [progress, setProgress] = useState<SaveProgress>();
    const [outcome, setOutcome] = useState<SaveOutcome>();
    const [reloading, setReloading] = useState(false);

    // Only list writes: a price that the role can set only through the variant stays read-only here.
    const writeScope = useCallback(
        (list: VariantPriceList, minQuantity = 1) => {
            const target = priceTarget(list, minQuantity, {
                product: undefined,
                scope,
                globalLists,
                updateLists,
                globalProducts: false,
                updateProducts: false,
            });
            return target?.kind === 'list' ? target.scope : undefined;
        },
        [scope, globalLists, updateLists],
    );
    const canEdit = useCallback(
        (list: VariantPriceList, minQuantity = 1) => !!writeScope(list, minQuantity),
        [writeScope],
    );

    /** Changes the drafts, and forgets the failures of the cells whose draft changed. */
    const update = useCallback((next: (current: DraftState) => DraftState) => {
        setEditor(current => {
            const result = next(current.state);
            const touched = (key: string) => current.state.drafts.get(key) !== result.drafts.get(key);
            return {
                state: result,
                failures: new Map([...current.failures].filter(([key]) => !touched(key))),
            };
        });
    }, []);

    const drafts = useMemo(() => [...state.drafts.values()], [state.drafts]);
    const invalid = drafts.filter(
        draft => draft.change.kind === 'set' && !parseValue(draft.change, draft.list, precision).ok,
    ).length;
    const parts = useMemo(
        () =>
            invalid
                ? 0
                : saveParts(drafts, draft => writeScope(draft.list, draft.minQuantity), precision).parts
                      .length,
        [drafts, invalid, writeScope, precision],
    );

    const failureOf = (failure: SaveFailure): CellFailure =>
        isStaleFailure(failure)
            ? { message: t`Changed by someone else since you opened it`, stale: true }
            : { message: failure.message, stale: false };

    const save = async () => {
        if (invalid || !drafts.length || progress) {
            return;
        }
        const { parts: requests, denied } = saveParts(
            drafts,
            draft => writeScope(draft.list, draft.minQuantity),
            precision,
        );
        const found = new Map<string, CellFailure>(
            denied.map(draft => [draft.key, { message: t`Your role can't change this list`, stale: false }]),
        );
        const saved = new Set<string>();
        let error: string | undefined;
        const headersOf = (target: NonNullable<ReturnType<typeof writeScope>>) =>
            target.kind === 'GLOBAL' ? WITHOUT_SCOPE_HEADERS : getScopeHeaders(target, uiConfig.api);
        try {
            if (!denied.length) {
                for (const [index, part] of requests.entries()) {
                    setProgress({ phase: 'checking', done: index, parts: requests.length });
                    const { validatePriceListEntryChanges: result } = await api.query(
                        validatePriceEditorChangesDocument,
                        { input: part.input },
                        headersOf(part.scope),
                    );
                    for (const [key, failure] of failedCells(part, result.failures)) {
                        found.set(key, failureOf(failure));
                    }
                }
            }
            if (!found.size) {
                for (const [index, part] of requests.entries()) {
                    setProgress({ phase: 'saving', done: index, parts: requests.length });
                    const { savePriceListEntryChanges: result } = await api.mutate(
                        savePriceListEntryChangesDocument,
                        { input: part.input },
                        headersOf(part.scope),
                    );
                    if (!result.saved) {
                        for (const draft of part.drafts) {
                            found.set(draft.key, {
                                message: t`Another price in this part failed.`,
                                stale: false,
                            });
                        }
                        for (const [key, failure] of failedCells(part, result.failures)) {
                            found.set(key, failureOf(failure));
                        }
                        break;
                    }
                    part.drafts.forEach(draft => saved.add(draft.key));
                }
            }
        } catch (cause) {
            error = cause instanceof Error ? cause.message : t`Could not save the prices`;
        } finally {
            // The saved prices are read again before their drafts go, so no cell shows the old price.
            if (saved.size) {
                await queryClient.invalidateQueries({ queryKey: ['priceEditorVariants'] });
                queryClient.removeQueries({ queryKey: ['priceEditorVariants'], type: 'inactive' });
            }
            setProgress(undefined);
        }
        setEditor(current => ({ state: dropSaved(current.state, saved), failures: found }));
        const total = drafts.length;
        const stale = [...found.values()].some(failure => failure.stale);
        setOutcome(saved.size === total ? undefined : { saved: saved.size, total, stale, error });
        return { saved: saved.size, total };
    };

    /**
     * Reads the entries that someone else changed again, and puts the drafts over them. Save then
     * expects what is stored now. When the read fails, the drafts and their errors stay as they are.
     */
    const reload = async () => {
        const stale = drafts.filter(draft => failures.get(draft.key)?.stale);
        if (!stale.length || reloading) {
            return;
        }
        const variantIds = [...new Set(stale.map(draft => draft.variant.id))];
        const listIds = [...new Set(stale.map(draft => draft.list.id))];
        const reads = new Map<string, EntryRead | undefined>(stale.map(draft => [draft.key, undefined]));
        setReloading(true);
        try {
            for (let start = 0; start < variantIds.length; start += 100) {
                const ids = variantIds.slice(start, start + 100);
                const { productVariants } = await api.query(
                    priceEditorVariantsDocument,
                    {
                        options: { filter: { id: { in: ids } }, take: ids.length },
                        entries: { take: ENTRIES_PER_VARIANT, filter: { priceListId: { in: listIds } } },
                    },
                    readHeaders,
                );
                for (const variant of productVariants.items) {
                    for (const entry of variant.priceListEntries.items) {
                        const key = cellKey(entry.priceListId, variant.id, entry.minQuantity);
                        if (reads.has(key)) {
                            reads.set(key, readOf(entry));
                        }
                    }
                }
            }
        } catch {
            setOutcome(
                previous =>
                    previous && {
                        ...previous,
                        reloadError: t`Could not read the changed prices again. Your changes are kept.`,
                    },
            );
            return;
        } finally {
            setReloading(false);
        }
        await queryClient.invalidateQueries({ queryKey: ['priceEditorVariants'] });
        setEditor(current => ({
            state: rebaseDrafts(current.state, reads, precision),
            failures: new Map([...current.failures].filter(([key]) => !reads.has(key))),
        }));
        setOutcome(previous => previous && { ...previous, stale: false, reloadError: undefined });
    };

    return {
        drafts: state.drafts,
        failures,
        precision,
        canEdit,
        invalid,
        parts,
        progress,
        outcome,
        reloading,
        dismissOutcome: () => setOutcome(undefined),
        canUndo: state.undo.length > 0 && !progress,
        canRedo: state.redo.length > 0 && !progress,
        apply: (changes: Array<{ key: string; draft: Draft | undefined }>) =>
            !progress && update(current => applyDrafts(current, changes)),
        undo: () => !progress && update(undoDrafts),
        redo: () => !progress && update(redoDrafts),
        save,
        reload,
    };
}

export type PriceEditorSave = ReturnType<typeof usePriceEditorSave>;

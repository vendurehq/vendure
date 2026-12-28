import { useCallback, useMemo, useRef, useState } from 'react';

export interface StoreFieldDraft {
    isDirty: boolean;
    isValid: boolean;
}

/**
 * The unsaved values of the Store-scoped custom fields, which each Store holds in a form of its own.
 * Every Store saves with its own request, so that one refused Store does not stop the others: it
 * keeps its values and shows its error.
 */
export function useStoreFieldDrafts() {
    const [drafts, setDrafts] = useState<ReadonlyMap<string, StoreFieldDraft>>(new Map());
    const [saving, setSaving] = useState(false);
    const saves = useRef(new Map<string, () => Promise<boolean>>());

    /** Called by the form of a Store when its state changes. */
    const report = useCallback((storeId: string, draft: StoreFieldDraft) => {
        setDrafts(previous => new Map(previous).set(storeId, draft));
    }, []);
    const registerSave = useCallback((storeId: string, save: () => Promise<boolean>) => {
        saves.current.set(storeId, save);
    }, []);
    /** Called when the form of a Store leaves the page, as when the variant is no longer listed there. */
    const discard = useCallback((storeId: string) => {
        saves.current.delete(storeId);
        setDrafts(previous => new Map([...previous].filter(([id]) => id !== storeId)));
    }, []);

    const dirty = [...drafts].flatMap(([storeId, { isDirty }]) => (isDirty ? [storeId] : []));

    /** Saves every Store with changes. False when any of them is not saved. */
    async function save() {
        setSaving(true);
        try {
            let saved = true;
            for (const storeId of dirty) {
                saved = !!(await saves.current.get(storeId)?.()) && saved;
            }
            return saved;
        } finally {
            setSaving(false);
        }
    }

    const form = useMemo(() => ({ report, registerSave, discard }), [report, registerSave, discard]);
    return {
        /** What the form of a Store needs. */
        form,
        isDirty: dirty.length > 0,
        valid: [...drafts.values()].every(({ isDirty, isValid }) => !isDirty || isValid),
        saving,
        save,
    };
}

export type StoreFieldDrafts = ReturnType<typeof useStoreFieldDrafts>;

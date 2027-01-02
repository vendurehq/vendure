import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { StoreSelector } from '@/vdb/components/shared/store-selector.js';
import { Trans } from '@lingui/react/macro';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import type { Control, UseFormReturn } from 'react-hook-form';

/**
 * Keeps the Store of a new Market or SalesChannel in its form. The page's `store` search param sets
 * it, so that the other fields and the scope of the page follow the Store. When it changes, the
 * fields which pick records of the Store go back to their `storeFields` values.
 */
export function useNewRecordStore(
    form: UseFormReturn<any>,
    {
        isNew,
        storeId,
        storeFields,
    }: { isNew: boolean; storeId?: string; storeFields: Record<string, unknown> },
) {
    const lastStoreId = useRef(storeId);
    useEffect(() => {
        if (!isNew) {
            return;
        }
        // A picked Store takes away the "required" error
        form.setValue('storeId', storeId ?? null, { shouldValidate: !!storeId });
        if (lastStoreId.current && lastStoreId.current !== storeId) {
            for (const [name, value] of Object.entries(storeFields)) {
                form.setValue(name, value);
            }
        }
        lastStoreId.current = storeId;
    }, [isNew, storeId]);
}

/** The Store of a new Market or SalesChannel, in a shop with several Stores. */
export function SettingsPageStoreField({ form }: Readonly<{ form: UseFormReturn<any> }>) {
    const navigate = useNavigate();
    const pickStore = (store: string) =>
        navigate({
            to: '.',
            search: (prev: Record<string, unknown>) => ({ ...prev, store }),
            // A field of the form: "Back" leaves the page, and the form keeps its unsaved changes
            replace: true,
            ignoreBlocker: true,
        });
    return (
        <FormFieldWrapper
            // The form has the type of the update, which has no Store
            control={form.control as Control<{ storeId?: string | null }>}
            name="storeId"
            label={<Trans>Store</Trans>}
            render={({ field }) => (
                <StoreSelector
                    variant="field"
                    value={field.value ?? undefined}
                    onChange={storeId => void pickStore(storeId)}
                />
            )}
        />
    );
}

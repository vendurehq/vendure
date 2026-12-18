import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FormProvider, useForm } from 'react-hook-form';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CustomFieldsForm } from './custom-fields-form.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    scope: {} as Record<string, unknown>,
    customFields: [] as object[],
    params: {} as { id?: string },
}));

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal<object>()),
    useParams: () => mocks.params,
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => mocks.scope }));
vi.mock('@/vdb/hooks/use-custom-field-config.js', () => ({
    useCustomFieldConfig: () => mocks.customFields,
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { displayLanguage: 'en' } }),
}));
vi.mock('@/vdb/hooks/use-content-languages.js', () => ({
    useContentLanguages: () => ({ contentLanguage: 'en' }),
}));
vi.mock('@/vdb/hooks/use-default-language-code.js', () => ({ useDefaultLanguageCode: () => 'en' }));
// The virtual module of the admin API schema, which these modules read, does not exist in a test
vi.mock('@/vdb/framework/form-engine/custom-form-component.js', () => ({ CustomFormComponent: () => null }));
vi.mock('../../framework/form-engine/form-control-adapter.js', () => ({
    FormControlAdapter: ({ field }: { field: { name: string; value?: string; disabled?: boolean } }) => (
        <input name={field.name} defaultValue={field.value ?? ''} disabled={field.disabled} />
    ),
}));
vi.mock('@/vdb/components/data-input/struct-form-input.js', () => ({ StructFormInput: () => null }));
vi.mock('@/vdb/components/data-input/custom-field-list-input.js', () => ({
    CustomFieldListInput: () => null,
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const stores = { items: [{ id: '1', code: 'store-1' }], totalItems: 2, hasNextPage: false };
const allStores = { scope: { kind: 'GLOBAL' }, stores, isLoading: false };
const inStore = {
    scope: { kind: 'STORE', storeId: '1' },
    store: { id: '1', code: 'store-1' },
    stores,
    isLoading: false,
};

const PROMPT = 'Each Store has its own value. Pick a Store to edit it.';
const NEW_RECORD_HINT = 'Each Store has its own value. You can set it after you save.';

describe('CustomFieldsForm with a Store-scoped field', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        mocks.params = { id: '1' };
        mocks.customFields = [
            { name: 'infoUrl', type: 'string', scope: 'global' },
            { name: 'storeNote', type: 'string', scope: 'store' },
        ];
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => act(() => root.unmount()));

    function Form({ disabled }: Readonly<{ disabled?: boolean }>) {
        const form = useForm<any>({ defaultValues: { customFields: { infoUrl: '', storeNote: null } } });
        return (
            <FormProvider {...form}>
                <CustomFieldsForm entityType="Product" control={form.control} disabled={disabled} />
            </FormProvider>
        );
    }

    function render(scope: Record<string, unknown>, disabled?: boolean) {
        mocks.scope = scope;
        act(() =>
            root.render(
                <I18nProvider i18n={i18n}>
                    <Form disabled={disabled} />
                </I18nProvider>,
            ),
        );
    }

    const input = (name: string) =>
        container.querySelector<HTMLInputElement>(`input[name="customFields.${name}"]`);
    const hint = () => container.querySelector('[data-testid="store-needed-hint"]');

    it('disables only that field without a Store, and offers the Stores', () => {
        render(allStores);

        expect(input('storeNote')?.disabled).toBe(true);
        expect(input('infoUrl')?.disabled).toBeFalsy();
        expect(container.querySelectorAll('[data-testid="store-needed-hint"]')).toHaveLength(1);
        expect(hint()?.querySelector('[data-testid="pick-a-store-prompt"]')?.textContent).toBe(PROMPT);
    });

    it('offers no Stores on the page of a new record', () => {
        mocks.params = { id: 'new' };
        render(allStores);

        expect(input('storeNote')?.disabled).toBe(true);
        expect(hint()?.textContent).toBe(NEW_RECORD_HINT);
        expect(container.querySelector('[data-testid="pick-a-store-prompt"]')).toBeNull();
    });

    it('edits the field in a Store, and names the Store', () => {
        render(inStore);

        expect(input('storeNote')?.disabled).toBeFalsy();
        expect(hint()).toBeNull();
        expect(container.querySelector('[data-testid="store-scoped-hint"]')?.textContent).toContain(
            'store-1',
        );
    });

    it('edits the field in All Stores with a single Store', () => {
        render({ ...allStores, store: inStore.store, stores: { ...stores, totalItems: 1 } });

        expect(input('storeNote')?.disabled).toBeFalsy();
        expect(hint()).toBeNull();
    });

    it('offers no Stores for a field which is not editable in a Store either', () => {
        render(allStores, true);
        expect(hint()).toBeNull();

        mocks.customFields = [{ name: 'storeNote', type: 'string', scope: 'store', readonly: true }];
        render(allStores);
        expect(hint()).toBeNull();
    });

    it('waits for the scope before it offers the Stores', () => {
        render({ ...allStores, isLoading: true });

        expect(input('storeNote')?.disabled).toBe(true);
        expect(hint()).toBeNull();
    });
});

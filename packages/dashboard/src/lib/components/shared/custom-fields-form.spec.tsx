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
        mocks.customFields = [
            { name: 'infoUrl', type: 'string', scope: 'GLOBAL' },
            { name: 'storeNote', type: 'string', scope: 'STORE' },
        ];
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        localStorage.clear();
    });

    type FormProps = Readonly<{ disabled?: boolean; canPickStore?: boolean }>;

    function Form(props: FormProps) {
        const form = useForm<any>({ defaultValues: { customFields: { infoUrl: '', storeNote: null } } });
        return (
            <FormProvider {...form}>
                <CustomFieldsForm entityType="Product" control={form.control} {...props} />
            </FormProvider>
        );
    }

    function render(scope: Record<string, unknown>, props: FormProps = { canPickStore: true }) {
        mocks.scope = scope;
        act(() =>
            root.render(
                <I18nProvider i18n={i18n}>
                    <Form {...props} />
                </I18nProvider>,
            ),
        );
    }

    const input = (name: string) => {
        const element = container.querySelector<HTMLInputElement>(`input[name="customFields.${name}"]`);
        expect(element, `the input of ${name}`).not.toBeNull();
        return element!;
    };
    const hint = () => container.querySelector('[data-testid="store-needed-hint"]');

    it('disables only that field without a Store, and offers the Stores', () => {
        render(allStores);

        expect(input('storeNote').disabled).toBe(true);
        expect(input('infoUrl').disabled).toBe(false);
        expect(container.querySelectorAll('[data-testid="store-needed-hint"]')).toHaveLength(1);
        expect(hint()?.querySelector('[data-testid="pick-a-store-prompt"]')?.textContent).toBe(PROMPT);
    });

    it('offers no Stores unless the form can pick one, as in the form of a new record', () => {
        render(allStores, {});

        expect(input('storeNote').disabled).toBe(true);
        expect(hint()?.textContent).toBe(NEW_RECORD_HINT);
        expect(container.querySelector('[data-testid="pick-a-store-prompt"]')).toBeNull();
    });

    it('offers no Stores on a page whose scope is fixed', () => {
        render({ ...allStores, isScopeFixed: true });

        expect(input('storeNote').disabled).toBe(true);
        expect(hint()?.textContent).toBe("Each Store has its own value. You can't edit it on this page.");
        expect(container.querySelector('[data-testid="pick-a-store-prompt"]')).toBeNull();
    });

    it('edits the field in a Store, and names the Store', () => {
        render(inStore);

        expect(input('storeNote').disabled).toBe(false);
        expect(hint()).toBeNull();
        expect(container.querySelector('[data-testid="store-scoped-hint"]')?.textContent).toContain(
            'store-1',
        );
    });

    it.each([
        [2, true],
        [1, false],
    ])(
        'with %i Stores at the last visit, shows the name of the Store while the Stores load: %s',
        (totalItems, isShown) => {
            render({ ...inStore, stores: { ...stores, totalItems } });
            act(() => root.unmount());
            root = createRoot(container);

            render({ ...inStore, stores: { items: [], totalItems: 0, isLoading: true } });

            expect(!!container.querySelector('[data-testid="store-scoped-hint"]')).toBe(isShown);
        },
    );

    it('edits the field in All Stores with a single Store', () => {
        render({ ...allStores, store: inStore.store, stores: { ...stores, totalItems: 1 } });

        expect(input('storeNote').disabled).toBe(false);
        expect(hint()).toBeNull();
    });

    it('offers no Stores for a field which is not editable in a Store either', () => {
        render(allStores, { canPickStore: true, disabled: true });
        expect(hint()).toBeNull();

        mocks.customFields = [{ name: 'storeNote', type: 'string', scope: 'STORE', readonly: true }];
        render(allStores);
        expect(hint()).toBeNull();
    });

    it('waits for the scope before it offers the Stores', () => {
        render({ ...allStores, isLoading: true });

        expect(input('storeNote').disabled).toBe(true);
        expect(hint()).toBeNull();
    });
});

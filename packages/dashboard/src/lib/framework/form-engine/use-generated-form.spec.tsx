import type { TypedDocumentNode } from '@graphql-typed-document-node/core';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FieldInfo } from '../document-introspection/get-document-structure.js';

import { GeneratedFormSubmitMeta, useGeneratedForm } from './use-generated-form.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const storeScope = {
    scope: { kind: 'STORE', storeId: '1' },
    market: { defaultLanguageCode: 'en' },
    store: { defaultLanguageCode: 'en' },
};
const allStoresScope = { scope: { kind: 'GLOBAL' } };
const mocks = vi.hoisted(() => ({ scope: {} as object, inputFields: [] as object[] }));
mocks.scope = storeScope;

vi.mock('../../hooks/use-scope.js', () => ({ useScope: () => mocks.scope }));

vi.mock('../../hooks/use-server-config.js', () => ({
    useServerConfig: () => ({ availableLanguages: ['en'] }),
}));

// Mirrors `CreateStockLocationInput`: every custom field is nullable in the GraphQL input type,
// whatever its `nullable` setting in the custom field config.
const inputFields: FieldInfo[] = [
    { name: 'name', type: 'String', nullable: false, list: false, isPaginatedList: false, isScalar: true },
    {
        name: 'customFields',
        type: 'CreateStockLocationCustomFieldsInput',
        nullable: true,
        list: false,
        isPaginatedList: false,
        isScalar: false,
        typeInfo: [
            {
                name: 'defaultMinStock',
                type: 'Int',
                nullable: true,
                list: false,
                isPaginatedList: false,
                isScalar: true,
            },
        ],
    },
];

vi.mock('virtual:admin-api-schema', () => {
    return import('../document-introspection/testing-utils.js').then(m => m.getMockSchemaInfo());
});

vi.mock('../document-introspection/get-document-structure.js', async importOriginal => ({
    ...(await importOriginal<object>()),
    getOperationVariablesFields: () => mocks.inputFields,
}));

mocks.inputFields = inputFields;

// The document is only read through the mocked `getOperationVariablesFields` above.
const createDocument = {} as TypedDocumentNode<any, { input: any }>;

const customFieldConfig = [{ name: 'defaultMinStock', type: 'int', nullable: false }] as any;

async function renderForm(initialEntity?: Record<string, any>) {
    let form: ReturnType<typeof useGeneratedForm>['form'] | undefined;
    let isValid: boolean | undefined;
    let setEntity: (entity: Record<string, any>) => void = () => undefined;
    let firstRenderValues: Record<string, any> | undefined;
    function Probe() {
        const [entity, set] = useState(initialEntity);
        setEntity = set;
        form = useGeneratedForm({
            document: createDocument,
            varName: 'input',
            entity,
            customFieldConfig,
            setValues: e => ({ name: e.name, customFields: e.customFields }),
        }).form;
        isValid = form.formState.isValid;
        firstRenderValues ??= structuredClone(form.getValues());
        return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => {
        root.render(createElement(Probe));
    });
    return {
        getForm: () => form as NonNullable<typeof form>,
        getIsValid: () => isValid,
        getFirstRenderValues: () => firstRenderValues,
        setEntity: (entity: Record<string, any>) => act(async () => setEntity(entity)),
        unmount: () => act(() => root.unmount()),
    };
}

const existingStockLocation = { id: '1', name: 'Warehouse', customFields: { defaultMinStock: 5 } };

// #5241: a nullable: false int custom field must not leave a create form invalid at mount
describe('useGeneratedForm with a nullable: false custom field', () => {
    it('create form is valid once the required built-in fields are filled', async () => {
        const { getForm, getIsValid, unmount } = await renderForm(undefined);
        await act(async () => {
            getForm().setValue('name', 'Warehouse', { shouldValidate: true });
        });
        expect(getIsValid()).toBe(true);
        let valid: boolean | undefined;
        await act(async () => {
            valid = await getForm().trigger();
        });
        expect(valid).toBe(true);
        unmount();
    });

    it('update form still rejects a cleared value', async () => {
        const { getForm, getIsValid, unmount } = await renderForm(existingStockLocation);
        expect(getIsValid()).toBe(true);
        await act(async () => {
            getForm().setValue('customFields.defaultMinStock' as any, null, { shouldValidate: true });
        });
        expect(getIsValid()).toBe(false);
        unmount();
    });

    // `useGeneratedForm` is public, and an extension may pass an entity loaded after the first render.
    it('switches to the update schema when the entity arrives after the first render', async () => {
        const { getForm, setEntity, unmount } = await renderForm(undefined);
        let validBefore: boolean | undefined;
        await act(async () => {
            validBefore = await getForm().trigger('customFields.defaultMinStock' as any);
        });
        expect(validBefore).toBe(true);
        await setEntity(existingStockLocation);
        expect(getForm().getValues('customFields.defaultMinStock' as any)).toBe(5);
        await act(async () => {
            getForm().setValue('customFields.defaultMinStock' as any, null);
        });
        let validAfter: boolean | undefined;
        await act(async () => {
            validAfter = await getForm().trigger();
        });
        expect(validAfter).toBe(false);
        unmount();
    });
});

// OSS-1316 — a loaded entity must show on the first render, so a switch does not slide into place
describe('useGeneratedForm first render', () => {
    it('renders a loaded entity on the first render', async () => {
        const { getFirstRenderValues, getForm, unmount } = await renderForm(existingStockLocation);
        expect(getFirstRenderValues()).toMatchObject({
            name: 'Warehouse',
            customFields: { defaultMinStock: 5 },
        });
        expect(getForm().formState.isDirty).toBe(false);
        unmount();
    });
});

// A Store-scoped custom field has a value per Store, so the server refuses any value for it, also
// null, in a request without a Store.
describe('useGeneratedForm with a Store-scoped custom field', () => {
    const customField = (name: string, type: string, list = false): FieldInfo => ({
        name,
        type,
        nullable: true,
        list,
        isPaginatedList: false,
        isScalar: true,
    });
    const fields: FieldInfo[] = [
        inputFields[0],
        {
            ...inputFields[1],
            typeInfo: [
                customField('color', 'String'),
                customField('storeNote', 'String'),
                customField('storeMinStock', 'Int'),
                customField('storeAssetId', 'ID'),
                customField('storeAssetsIds', 'ID', true),
            ],
        },
    ];
    const config = [
        { name: 'color', type: 'string', nullable: true, scope: 'global' },
        { name: 'storeNote', type: 'string', nullable: true, scope: 'store', defaultValue: 'New' },
        { name: 'storeMinStock', type: 'int', nullable: false, scope: 'store', defaultValue: 3 },
        { name: 'storeAsset', type: 'relation', nullable: true, scope: 'store' },
        { name: 'storeAssets', type: 'relation', nullable: true, list: true, scope: 'store' },
    ] as any;

    afterEach(() => {
        mocks.scope = storeScope;
        mocks.inputFields = inputFields;
    });

    /** Renders the form in the scope, makes the change, and returns what it submits. */
    async function submit(
        scope: object,
        entity: Record<string, any> | undefined,
        change: Record<string, unknown>,
        { disabled = [], nested = false }: { disabled?: string[]; nested?: boolean } = {},
    ) {
        mocks.scope = scope;
        mocks.inputFields = nested ? [{ ...inputFields[1], name: 'input', typeInfo: fields }] : fields;
        const onSubmit = vi.fn<(values: any, meta?: GeneratedFormSubmitMeta) => void>();
        let generated: ReturnType<typeof useGeneratedForm> | undefined;
        function Probe() {
            generated = useGeneratedForm({
                document: createDocument,
                varName: 'input',
                entity,
                customFieldConfig: config,
                setValues: e =>
                    nested
                        ? { input: { name: e.name, customFields: e.customFields } }
                        : { name: e.name, customFields: e.customFields },
                onSubmit,
            });
            for (const name of disabled) {
                generated.form.register(name as any, { disabled: true });
            }
            return null;
        }
        const root = createRoot(document.createElement('div'));
        await act(async () => root.render(createElement(Probe)));
        await act(async () => {
            for (const [name, value] of Object.entries(change)) {
                generated?.form.setValue(name as any, value as any, { shouldDirty: true });
            }
        });
        await act(async () => {
            await generated?.submitHandler({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as any);
        });
        act(() => root.unmount());
        expect(onSubmit).toHaveBeenCalledOnce();
        const [values, meta] = onSubmit.mock.calls[0];
        return {
            values,
            changedFields: [...(meta?.changedFields ?? [])],
            changedCustomFields: meta?.changedCustomFields && [...meta.changedCustomFields],
        };
    }

    const entityInAllStores = {
        id: '1',
        name: 'Laptop',
        customFields: {
            color: 'red',
            storeNote: null,
            storeMinStock: null,
            storeAsset: null,
            storeAssets: [],
        },
    };

    const entityInStore = {
        ...entityInAllStores,
        customFields: { ...entityInAllStores.customFields, storeMinStock: 3, storeNote: 'Here' },
    };

    it('leaves the fields out of an update without a Store', async () => {
        const { values, changedFields } = await submit(allStoresScope, entityInAllStores, {
            'customFields.color': 'blue',
        });

        expect(values.customFields).toEqual({ color: 'blue' });
        expect(changedFields).toContain('customFields');
    });

    it('does not count them as a change of the custom fields without a Store', async () => {
        const { changedFields, changedCustomFields } = await submit(allStoresScope, entityInAllStores, {
            name: 'Laptop 2',
        });

        expect(changedFields).toEqual(['name']);
        expect(changedCustomFields).toEqual([]);
    });

    it('submits emptied relations as changed custom fields', async () => {
        const entity = {
            ...entityInAllStores,
            customFields: {
                ...entityInAllStores.customFields,
                storeMinStock: 3,
                storeAsset: { id: '7' },
                storeAssets: [{ id: '8' }],
            },
        };
        const { values, changedCustomFields } = await submit(storeScope, entity, {
            'customFields.storeAssetId': null,
            'customFields.storeAssetsIds': [],
        });

        expect(values.customFields).toMatchObject({ storeAssetId: null, storeAssetsIds: [] });
        expect(changedCustomFields).toEqual(['storeAssetId', 'storeAssetsIds']);
    });

    it('does not count a disabled custom field as changed, but one emptied to undefined', async () => {
        const { values, changedCustomFields } = await submit(
            storeScope,
            entityInStore,
            { 'customFields.storeNote': undefined },
            { disabled: ['customFields.color'] },
        );

        expect(values.customFields).not.toHaveProperty('color');
        expect(changedCustomFields).toEqual(['storeNote']);
    });

    it('does not name the changed custom fields of a nested input', async () => {
        const { changedCustomFields } = await submit(
            storeScope,
            entityInStore,
            { 'input.customFields.color': 'blue' },
            { nested: true },
        );

        expect(changedCustomFields).toBeUndefined();
    });

    it('leaves the fields out of a create without a Store, also one with a default value', async () => {
        const { values } = await submit(allStoresScope, undefined, {
            name: 'Laptop',
            'customFields.color': 'blue',
        });

        expect(values).toEqual({ name: 'Laptop', customFields: { color: 'blue' } });
    });

    it('sends the fields in a Store, also while the Store is still loading', async () => {
        const entity = {
            ...entityInAllStores,
            customFields: { ...entityInAllStores.customFields, storeMinStock: 3 },
        };
        for (const scope of [storeScope, { scope: storeScope.scope }]) {
            const { values, changedCustomFields } = await submit(scope, entity, {
                'customFields.storeNote': 'Only here',
            });

            expect(values.customFields).toMatchObject({
                color: 'red',
                storeNote: 'Only here',
                storeMinStock: 3,
                storeAssetId: null,
                storeAssetsIds: [],
            });
            expect(changedCustomFields).toEqual(['storeNote']);
        }
    });
});

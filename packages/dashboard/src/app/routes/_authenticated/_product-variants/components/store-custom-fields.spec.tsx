import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StoreCustomFields } from './store-custom-fields.js';
import { useStoreFieldDrafts, type StoreFieldDrafts } from './use-store-field-drafts.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { query, mutate } = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query, mutate }, WITHOUT_SCOPE_HEADERS: {} }));
vi.mock('@/vdb/utils/scope.js', async importOriginal => ({
    ...(await importOriginal<typeof import('@/vdb/utils/scope.js')>()),
    getScopeHeaders: ({ storeId }: { storeId: string }) => ({ store: storeId }),
}));
vi.mock('@/vdb/hooks/use-custom-field-config.js', () => {
    const fields = [
        { name: 'shelfCode', type: 'string', nullable: true, scope: 'STORE' },
        { name: 'storeNote', type: 'string', nullable: true, scope: 'STORE' },
        { name: 'material', type: 'string', nullable: true, scope: 'GLOBAL' },
    ];
    return { useCustomFieldConfig: () => fields };
});
// The real form needs the providers of the whole app. This one shows its Store-scoped fields.
vi.mock('@/vdb/components/shared/custom-fields-form.js', async () => {
    const { useFormContext } = await import('react-hook-form');
    return {
        CustomFieldsForm: ({
            formPathPrefix,
            fieldScope,
            disabled,
        }: {
            formPathPrefix: string;
            fieldScope: string;
            disabled: boolean;
        }) => {
            const { register } = useFormContext();
            return fieldScope === 'STORE'
                ? ['shelfCode', 'storeNote'].map(name => (
                      <input
                          key={name}
                          aria-label={name}
                          disabled={disabled}
                          {...register(`${formPathPrefix}.customFields.${name}`)}
                      />
                  ))
                : null;
        },
    };
});

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

describe('StoreCustomFields', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;
    let drafts: StoreFieldDrafts;
    let values: Record<string, { shelfCode: string | null; storeNote: string | null }>;

    beforeEach(() => {
        vi.resetAllMocks();
        values = {
            alpha: { shelfCode: 'A-1', storeNote: 'Front' },
            beta: { shelfCode: 'B-1', storeNote: null },
        };
        query.mockImplementation(async (_document, _variables, { store }: { store: string }) => ({
            productVariant: { id: 'v1', customFields: { ...values[store] } },
        }));
        mutate.mockImplementation(async (_document, { input }, { store }: { store: string }) => {
            Object.assign(values[store], input.customFields);
            return { updateProductVariant: { id: 'v1' } };
        });
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    });

    afterEach(() => {
        act(() => root.unmount());
        client.clear();
        container.remove();
    });

    function Page({ codes }: { codes: string[] }) {
        drafts = useStoreFieldDrafts();
        return (
            <StoreCustomFields
                variantId="v1"
                stores={codes.map(code => ({ id: code, code }))}
                drafts={drafts}
                disabled={false}
            />
        );
    }

    async function render(codes = ['alpha', 'beta']) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <Page codes={codes} />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
    }

    const store = (code: string) => within(screen.getByTestId(`store-custom-fields-${code}`));
    const field = (code: string, name: string) => store(code).getByLabelText<HTMLInputElement>(name);
    async function type(code: string, name: string, value: string) {
        await act(async () => {
            fireEvent.input(field(code, name), { target: { value } });
        });
    }
    async function save() {
        let saved: boolean | undefined;
        await act(async () => {
            saved = await drafts.save();
        });
        return saved;
    }
    const sent = () => mutate.mock.calls.map(([, { input }, { store: id }]) => [id, input]);

    it('says that no Store has the variant, when no Store sells it', async () => {
        await render([]);
        expect(container.textContent).toBe('No Store has this variant.');
        expect(query).not.toHaveBeenCalled();
    });

    it('reads the values of each Store through that Store', async () => {
        await render();
        await waitFor(() => expect(field('alpha', 'shelfCode').value).toBe('A-1'));
        expect(field('beta', 'shelfCode').value).toBe('B-1');
        expect(query.mock.calls.map(([, , headers]) => headers)).toEqual([
            { store: 'alpha' },
            { store: 'beta' },
        ]);
        expect(drafts.isDirty).toBe(false);
    });

    it('sends only the changed values, each through its Store', async () => {
        await render();
        await waitFor(() => expect(field('beta', 'shelfCode').value).toBe('B-1'));
        await type('beta', 'shelfCode', 'B-2');
        expect(drafts.isDirty).toBe(true);
        expect(await save()).toBe(true);
        expect(sent()).toEqual([['beta', { id: 'v1', customFields: { shelfCode: 'B-2' } }]]);
        expect(drafts.isDirty).toBe(false);
        expect(field('beta', 'shelfCode').value).toBe('B-2');
    });

    it('saves the other Stores when one refuses, which keeps its value and shows the error', async () => {
        await render();
        await waitFor(() => expect(field('beta', 'shelfCode').value).toBe('B-1'));
        await type('alpha', 'shelfCode', 'A-2');
        await type('beta', 'shelfCode', 'B-2');
        mutate.mockRejectedValueOnce(new Error('The code is taken.'));
        expect(await save()).toBe(false);
        expect(sent().map(([id]) => id)).toEqual(['alpha', 'beta']);
        expect(values.beta.shelfCode).toBe('B-2');
        expect(field('alpha', 'shelfCode').value).toBe('A-2');
        expect(screen.getByTestId('store-custom-fields-alpha').textContent).toContain(
            'Not saved. The code is taken.',
        );
        expect(screen.getByTestId('store-custom-fields-beta').textContent).not.toContain('Not saved');

        // The next save sends only what is not saved yet.
        mutate.mockClear();
        expect(await save()).toBe(true);
        expect(sent()).toEqual([['alpha', { id: 'v1', customFields: { shelfCode: 'A-2' } }]]);
        expect(screen.getByTestId('store-custom-fields-alpha').textContent).not.toContain('Not saved');
    });

    it('keeps a value that is not saved when the values load again', async () => {
        await render();
        await waitFor(() => expect(field('alpha', 'shelfCode').value).toBe('A-1'));
        await type('alpha', 'shelfCode', 'A-2');
        values.alpha.storeNote = 'Back';
        await act(async () => {
            await client.refetchQueries();
        });
        expect(field('alpha', 'shelfCode').value).toBe('A-2');
    });

    it('drops the unsaved values of a Store that leaves the page', async () => {
        await render();
        await waitFor(() => expect(field('beta', 'shelfCode').value).toBe('B-1'));
        await type('alpha', 'shelfCode', 'A-2');
        await type('beta', 'shelfCode', 'B-2');
        await render(['alpha']);
        expect(drafts.isDirty).toBe(true);
        expect(await save()).toBe(true);
        expect(sent().map(([id]) => id)).toEqual(['alpha']);
        expect(drafts.isDirty).toBe(false);
    });

    it('loads the values of many Stores only when they are opened', async () => {
        const codes = Array.from({ length: 8 }, (_, index) => `store-${index}`);
        for (const code of codes) {
            values[code] = { shelfCode: code, storeNote: null };
        }
        await render(codes);
        expect(query).not.toHaveBeenCalled();
        expect(screen.queryByTestId('store-custom-fields-store-6')).toBeNull();
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Show all 8 Stores' }));
        });
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Show the values of store-6' }));
        });
        await waitFor(() => expect(field('store-6', 'shelfCode').value).toBe('store-6'));
        expect(query).toHaveBeenCalledOnce();
    });
});

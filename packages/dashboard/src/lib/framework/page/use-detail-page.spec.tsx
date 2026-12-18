import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parse } from 'graphql';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiQuery = vi.hoisted(() => vi.fn());
const apiMutate = vi.hoisted(() => vi.fn());
const localScope = vi.hoisted(() => ({ value: undefined as unknown }));
const customFieldConfig = vi.hoisted(() => ({ value: [] as unknown[] }));
const form = vi.hoisted(() => ({
    onSubmit: undefined as undefined | ((values: unknown, meta?: unknown) => void),
}));

vi.mock('../../graphql/api.js', () => ({ api: { query: apiQuery, mutate: apiMutate } }));
vi.mock('../../hooks/use-local-scope.js', () => ({ useLocalScope: () => localScope.value }));
vi.mock('../../hooks/use-custom-field-config.js', () => ({
    useCustomFieldConfig: () => customFieldConfig.value,
}));
vi.mock('../../hooks/use-extended-detail-query.js', () => ({
    useExtendedDetailQuery: (doc: unknown) => doc,
}));
vi.mock('../../hooks/use-redirect-to-list-on-not-found.js', () => ({
    useRedirectToListOnNotFound: () => {},
}));
vi.mock('../document-introspection/add-custom-fields.js', () => ({ addCustomFields: (doc: unknown) => doc }));
vi.mock('@tanstack/react-router', () => ({
    useRouter: () => ({ invalidate: vi.fn() }),
    useParams: () => ({}),
}));
vi.mock('../form-engine/use-generated-form.js', () => ({
    useGeneratedForm: (options: { onSubmit: (values: unknown, meta?: unknown) => void }) => {
        form.onSubmit = options.onSubmit;
        return {
            form: { reset: vi.fn(), getValues: vi.fn(), formState: { isDirty: false, isValid: true } },
            submitHandler: vi.fn(),
        };
    },
}));

import { NEW_ENTITY_PATH } from '../../constants.js';

import { getDetailQueryOptions, useDetailPage } from './use-detail-page.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const queryDocument = parse('query Thing($id: ID!) { thing(id: $id) { id name } }');
const createDocument = parse(
    'mutation CreateThing($input: CreateThingInput!) { createThing(input: $input) { id } }',
);
const updateDocument = parse(
    'mutation UpdateThing($input: UpdateThingInput!) { updateThing(input: $input) { id } }',
);

const storeTwo = { requestHeaders: { 'vendure-store': '2' }, queryKey: 'local-scope:STORE:2::' };

interface DetailPageProps {
    id: string;
    createRequestHeaders?: () => Record<string, string>;
    sendOnlyChangedFields?: boolean;
    transformUpdateInput?: (input: any) => any;
}

function DetailPage(props: Readonly<DetailPageProps>) {
    useDetailPage({
        queryDocument: queryDocument as any,
        createDocument: createDocument as any,
        updateDocument: updateDocument as any,
        entityName: 'Thing',
        sendOnlyChangedFields: props.sendOnlyChangedFields ?? false,
        params: { id: props.id },
        createRequestHeaders: props.createRequestHeaders,
        transformUpdateInput: props.transformUpdateInput,
        setValuesForUpdate: (thing: any) => ({ id: thing.id, name: thing.name }),
    });
    return null;
}

describe('useDetailPage() in a page scope', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;

    beforeEach(() => {
        container = document.createElement('div');
        root = createRoot(container);
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        localScope.value = undefined;
        customFieldConfig.value = [];
        form.onSubmit = undefined;
        apiQuery.mockReset().mockResolvedValue({ thing: { id: '5', name: 'Fern' } });
        apiMutate.mockReset().mockResolvedValue({ createThing: { id: '6' }, updateThing: { id: '5' } });
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
    });

    async function render(props: Parameters<typeof DetailPage>[0]) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <Suspense fallback={null}>
                        <DetailPage {...props} />
                    </Suspense>
                </QueryClientProvider>,
            );
        });
        await act(() => vi.waitFor(() => expect(form.onSubmit).toBeDefined()));
    }

    async function submit(values: unknown, meta?: unknown) {
        await act(async () => form.onSubmit?.(values, meta));
        await act(() => vi.waitFor(() => expect(apiMutate).toHaveBeenCalled()));
    }

    // OSS-2005 — a detail page inside a LocalScopeProvider reads and saves in the page's scope
    it("reads the entity in the page's scope, under its own query key", async () => {
        localScope.value = storeTwo;
        await render({ id: '5' });

        expect(apiQuery).toHaveBeenCalledWith(queryDocument, { id: '5' }, storeTwo.requestHeaders);
        expect(
            queryClient
                .getQueryCache()
                .getAll()
                .map(entry => entry.queryKey),
        ).toEqual([['DetailPage', 'thing', { id: '5' }, 'local-scope:STORE:2::']]);
    });

    it("reads the entity in the Dashboard's scope outside a page scope", async () => {
        await render({ id: '5' });

        expect(apiQuery).toHaveBeenCalledWith(queryDocument, { id: '5' }, undefined);
        expect(
            queryClient
                .getQueryCache()
                .getAll()
                .map(entry => entry.queryKey),
        ).toEqual([['DetailPage', 'thing', { id: '5' }]]);
    });

    it("saves the entity in the page's scope", async () => {
        localScope.value = storeTwo;
        await render({ id: '5' });
        await submit({ id: '5', name: 'Cactus' });

        expect(apiMutate).toHaveBeenCalledWith(
            updateDocument,
            { input: { id: '5', name: 'Cactus' } },
            storeTwo.requestHeaders,
        );
    });

    describe('custom fields', () => {
        const config = [
            { name: 'storeNote', type: 'string' },
            { name: 'sizes', type: 'struct', list: true },
            { name: 'brand', type: 'relation' },
        ];
        const values = {
            id: '5',
            name: 'Fern',
            customFields: { storeNote: 'Here', sizes: [], brandId: null },
        };
        const meta = {
            changedFields: new Set(['id', 'customFields']),
            changedCustomFields: new Set(['storeNote', 'brandId']),
        };
        const changedOnly = { id: '5', customFields: { storeNote: 'Here', brandId: null } };

        beforeEach(() => {
            customFieldConfig.value = config;
        });

        it('sends only the changed ones, also a relation set to empty', async () => {
            await render({ id: '5', sendOnlyChangedFields: true });
            await submit(values, meta);

            expect(apiMutate).toHaveBeenCalledWith(updateDocument, { input: changedOnly }, undefined);
        });

        it('sends all of them when the page sends all fields', async () => {
            await render({ id: '5', sendOnlyChangedFields: false });
            await submit(values, meta);

            expect(apiMutate).toHaveBeenCalledWith(updateDocument, { input: values }, undefined);
        });

        it('sends all of them for a new entity', async () => {
            const { id: _id, ...newValues } = values;
            await render({ id: NEW_ENTITY_PATH, sendOnlyChangedFields: true });
            await submit(newValues, {});

            expect(apiMutate).toHaveBeenCalledWith(createDocument, { input: newValues }, undefined);
        });

        it('passes the changed ones to transformUpdateInput, and sends what it adds', async () => {
            const transformUpdateInput = vi.fn((input: any) => ({
                ...input,
                customFields: { ...input.customFields, reviewed: true },
            }));
            await render({ id: '5', sendOnlyChangedFields: true, transformUpdateInput });
            await submit(values, meta);

            expect(transformUpdateInput).toHaveBeenCalledWith(changedOnly);
            expect(apiMutate).toHaveBeenCalledWith(
                updateDocument,
                { input: { id: '5', customFields: { ...changedOnly.customFields, reviewed: true } } },
                undefined,
            );
        });
    });

    it("creates the entity in the page's scope", async () => {
        localScope.value = storeTwo;
        await render({ id: NEW_ENTITY_PATH });
        await submit({ name: 'Cactus' });

        expect(apiMutate).toHaveBeenCalledWith(
            createDocument,
            { input: { name: 'Cactus' } },
            storeTwo.requestHeaders,
        );
    });

    it("creates the entity with the page's createRequestHeaders before the page's scope", async () => {
        localScope.value = storeTwo;
        const ownerHeaders = { 'vendure-store': '3' };
        await render({ id: NEW_ENTITY_PATH, createRequestHeaders: () => ownerHeaders });
        await submit({ name: 'Cactus' });

        expect(apiMutate).toHaveBeenCalledWith(createDocument, { input: { name: 'Cactus' } }, ownerHeaders);
    });
});

describe('getDetailQueryOptions()', () => {
    it('keeps the query key and the request without a scope', async () => {
        apiQuery.mockReset().mockResolvedValue({});
        const options = getDetailQueryOptions(queryDocument, { id: '5' });

        expect(options.queryKey).toEqual(['DetailPage', 'thing', { id: '5' }]);
        await (options.queryFn as () => Promise<unknown>)();
        expect(apiQuery).toHaveBeenCalledWith(queryDocument, { id: '5' }, undefined);
    });
});

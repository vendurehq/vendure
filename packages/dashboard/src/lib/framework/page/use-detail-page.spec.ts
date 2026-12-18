import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useDetailPage } from './use-detail-page.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => {
    const entity = { id: '1', name: 'Existing' };
    const pendingFlags = { create: false, update: false };
    const capturedMutations: Record<
        'create' | 'update',
        { options: any; mutate: ReturnType<typeof vi.fn> } | undefined
    > = { create: undefined, update: undefined };
    let mutationCallIndex = 0;
    let capturedFormOptions: any;
    return {
        entity,
        pendingFlags,
        capturedMutations,
        getMutationCallIndex: () => mutationCallIndex,
        setMutationCallIndex: (value: number) => {
            mutationCallIndex = value;
        },
        nextMutationKey: () => {
            const key = mutationCallIndex % 2 === 0 ? 'create' : 'update';
            mutationCallIndex++;
            return key;
        },
        getCapturedFormOptions: () => capturedFormOptions,
        setCapturedFormOptions: (value: any) => {
            capturedFormOptions = value;
        },
    };
});

vi.mock('@tanstack/react-query', () => ({
    queryOptions: (options: any) => options,
    useQueryClient: () => ({ invalidateQueries: vi.fn() }),
    useSuspenseQuery: () => ({
        data: { collection: mocks.entity },
        isPending: false,
        isFetching: false,
        refetch: vi.fn(),
    }),
    useMutation: (options: any) => {
        const key = mocks.nextMutationKey();
        const mutate = vi.fn();
        mocks.capturedMutations[key] = { options, mutate };
        return { mutate, isPending: mocks.pendingFlags[key] };
    },
}));

vi.mock('@tanstack/react-router', () => ({
    useParams: () => ({}),
    useRouter: () => ({ invalidate: vi.fn() }),
}));

vi.mock('../../graphql/api.js', () => ({
    api: {
        query: vi.fn(),
        mutate: vi.fn(() => vi.fn()),
    },
}));

vi.mock('../../hooks/use-custom-field-config.js', () => ({
    useCustomFieldConfig: () => undefined,
}));

vi.mock('../../hooks/use-extended-detail-query.js', () => ({
    useExtendedDetailQuery: (document: any) => document,
}));

vi.mock('../../hooks/use-redirect-to-list-on-not-found.js', () => ({
    useRedirectToListOnNotFound: vi.fn(),
}));

vi.mock('../document-introspection/add-custom-fields.js', () => ({
    addCustomFields: (document: any) => document,
}));

vi.mock('../document-introspection/get-document-structure.js', () => ({
    getEntityName: () => 'Collection',
    getMutationName: () => 'createCollection',
    getQueryName: () => 'collection',
    getOperationVariablesFields: () => [],
}));

vi.mock('../form-engine/use-generated-form.js', () => ({
    useGeneratedForm: (options: any) => {
        mocks.setCapturedFormOptions(options);
        return {
            form: {
                formState: { isDirty: false, isValid: true },
                reset: vi.fn(),
                getValues: vi.fn(() => ({})),
            },
            submitHandler: vi.fn(),
        };
    },
}));

const fakeDocument = {} as any;

async function renderDetailPage(id: string) {
    let result: ReturnType<typeof useDetailPage> | undefined;
    function Probe() {
        result = useDetailPage({
            queryDocument: fakeDocument,
            createDocument: fakeDocument,
            updateDocument: fakeDocument,
            setValuesForUpdate: () => ({ name: 'Existing' }) as any,
            params: { id },
        });
        return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => {
        root.render(createElement(Probe));
    });
    return {
        getResult: () => result as NonNullable<typeof result>,
        getOnSubmit: () => mocks.getCapturedFormOptions().onSubmit,
        unmount: () => act(() => root.unmount()),
    };
}

describe('useDetailPage submit guard', () => {
    beforeEach(() => {
        mocks.pendingFlags.create = false;
        mocks.pendingFlags.update = false;
        mocks.setMutationCallIndex(0);
        mocks.capturedMutations.create = undefined;
        mocks.capturedMutations.update = undefined;
    });

    // #5707 — a double-click on Create must not fire the create mutation twice
    it('ignores a second create submit while the first mutation is in flight', async () => {
        const { getOnSubmit, unmount } = await renderDetailPage('new');
        const onSubmit = getOnSubmit();

        await act(async () => {
            onSubmit({ name: 'My collection' });
            onSubmit({ name: 'My collection' });
        });

        expect(mocks.capturedMutations.create?.mutate).toHaveBeenCalledTimes(1);

        const [, mutateOptions] = mocks.capturedMutations.create!.mutate.mock.calls[0];
        await act(async () => {
            mutateOptions.onSettled();
        });

        await act(async () => {
            onSubmit({ name: 'My collection' });
        });
        expect(mocks.capturedMutations.create?.mutate).toHaveBeenCalledTimes(2);
        unmount();
    });

    it('ignores a second update submit while the first mutation is in flight', async () => {
        const { getOnSubmit, unmount } = await renderDetailPage('1');
        const onSubmit = getOnSubmit();

        await act(async () => {
            onSubmit({ name: 'Renamed' }, { changedFields: new Set(['name']) });
            onSubmit({ name: 'Renamed' }, { changedFields: new Set(['name']) });
        });

        expect(mocks.capturedMutations.update?.mutate).toHaveBeenCalledTimes(1);
        unmount();
    });

    it('reports isPending while the create mutation is in flight', async () => {
        mocks.pendingFlags.create = true;
        const { getResult, unmount } = await renderDetailPage('new');
        expect(getResult().isPending).toBe(true);
        unmount();
    });
});

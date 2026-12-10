import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssignedFacetValues } from './assigned-facet-values.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// The design-system MultiSelect is tested in the design system. These tests check what
// AssignedFacetValues passes to it and does with what it reports.
let multiSelectProps: any;
vi.mock('@vendure-io/ui/components/molecules/multi-select', () => ({
    MultiSelect: (props: any) => {
        multiSelectProps = props;
        return null;
    },
}));

vi.mock('@lingui/react', () => ({
    useLingui: () => ({ _: (d: { message?: string; id: string }) => d.message ?? d.id }),
}));

// The search goes out at once, so a test does not wait for the debounce.
vi.mock('@uidotdev/usehooks', () => ({ useDebounce: (value: unknown) => value }));

const query = vi.fn();
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: (...args: unknown[]) => query(...args) } }));

const facetValue = (id: string, name: string, facetName: string) => ({
    id,
    name,
    code: name.toLowerCase(),
    facet: { id: `f-${facetName}`, name: facetName, code: facetName },
});

const electronics = facetValue('1', 'Electronics', 'category');
const apple = facetValue('2', 'Apple', 'brand');
const computers = facetValue('3', 'Computers', 'category');

const mounted: { container: HTMLElement; root: ReturnType<typeof createRoot> }[] = [];

async function render(props: Partial<Parameters<typeof AssignedFacetValues>[0]> = {}) {
    const onChange = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push({ container, root });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
        root.render(
            createElement(
                QueryClientProvider,
                { client: queryClient },
                createElement(AssignedFacetValues, {
                    value: [electronics.id],
                    facetValues: [electronics],
                    onChange,
                    ...props,
                }),
            ),
        );
    });
    if (props.canUpdate !== false) {
        // Let the first search resolve.
        await waitFor(() => expect(multiSelectProps.items).toBeDefined());
    }
    return { onChange };
}

/** Retries the assertion, rendering in act, until it passes. */
function waitFor(assertion: () => void) {
    return vi.waitFor(async () => {
        await act(async () => {});
        assertion();
    });
}

/** Resolves the next facet and facet value queries with these results. */
function respondWith(facetIds: string[], values: unknown[]) {
    query.mockImplementation(async (_document: unknown, variables: any) => {
        const filter = variables.options.filter;
        if (filter && 'name' in filter && !('_or' in filter) && variables.options.sort === undefined) {
            return { facets: { items: facetIds.map(id => ({ id })) } };
        }
        return { facetValues: { items: values } };
    });
}

beforeEach(() => {
    multiSelectProps = undefined;
    query.mockReset();
    respondWith([], [electronics, apple, computers]);
});

afterEach(() => {
    for (const { container, root } of mounted.splice(0)) {
        act(() => root.unmount());
        container.remove();
    }
});

// OSS-1719 — facet values are picked in the design-system MultiSelect chips field
describe('AssignedFacetValues', () => {
    it('shows the assigned values as chips, grouped by facet in the list', async () => {
        await render();

        expect(multiSelectProps.value).toEqual(['1']);
        expect(multiSelectProps.selectedItems).toEqual([electronics]);
        expect(multiSelectProps.itemToValue).toBe('id');
        expect(multiSelectProps.itemToLabel).toBe('name');
        expect(multiSelectProps.itemToGroup(apple)).toBe('brand');
        expect(multiSelectProps.items).toEqual([electronics, apple, computers]);
    });

    it('adds a picked value', async () => {
        const { onChange } = await render();

        act(() => multiSelectProps.onValueChange(['1', '2']));

        expect(onChange).toHaveBeenCalledWith(['1', '2']);
    });

    it('removes a value', async () => {
        const { onChange } = await render({ value: ['1', '2'], facetValues: [electronics, apple] });

        act(() => multiSelectProps.onValueChange(['2']));

        expect(onChange).toHaveBeenCalledWith(['2']);
    });

    it('searches facet values by their name and by their facet name', async () => {
        await render();
        respondWith(['f-brand'], [apple]);

        await act(async () => multiSelectProps.onSearchChange('br'));
        await waitFor(() => expect(multiSelectProps.items).toEqual([apple]));

        const valueQuery = query.mock.calls.at(-1)?.[1] as any;
        expect(valueQuery.options.filter).toEqual({
            _or: [{ name: { contains: 'br' } }, { facetId: { in: ['f-brand'] } }],
        });
        expect(multiSelectProps.items).toEqual([apple]);
    });

    it('reports loading while a search is in flight', async () => {
        await render();
        const pending: Array<() => void> = [];
        query.mockImplementation(
            (_document: unknown, variables: any) =>
                new Promise(resolve =>
                    pending.push(() =>
                        resolve(
                            variables.options.sort === undefined
                                ? { facets: { items: [] } }
                                : { facetValues: { items: [computers] } },
                        ),
                    ),
                ),
        );

        await act(async () => multiSelectProps.onSearchChange('x'));
        await waitFor(() => expect(pending).toHaveLength(1));
        expect(multiSelectProps.isLoading).toBe(true);
        // The previous results stay while the search loads.
        expect(multiSelectProps.items).toEqual([electronics, apple, computers]);

        await act(async () => pending[0]());
        await waitFor(() => expect(pending).toHaveLength(2));
        await act(async () => pending[1]());
        await waitFor(() => expect(multiSelectProps.isLoading).toBe(false));
        expect(multiSelectProps.items).toEqual([computers]);
    });

    it('is disabled and sends no query when the user cannot update', async () => {
        await render({ canUpdate: false });

        expect(multiSelectProps.disabled).toBe(true);
        expect(query).not.toHaveBeenCalled();
    });
});

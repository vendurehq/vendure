import type { api } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useLingui } from '@lingui/react/macro';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { MultiSelect } from '@vendure-io/ui/components/molecules/multi-select';
import { useState } from 'react';

// Interface for facet value type
interface FacetValue {
    id: string;
    name: string;
    code: string;
    facet: {
        id: string;
        name: string;
        code: string;
    };
}

interface AssignedFacetValuesProps {
    value?: string[] | null;
    facetValues: FacetValue[];
    canUpdate?: boolean;
    onChange?: (value: string[]) => void;
}

const searchFacetsDocument = graphql(`
    query SearchFacetsForAssignedFacetValues($options: FacetListOptions) {
        facets(options: $options) {
            items {
                id
            }
        }
    }
`);

const searchFacetValuesDocument = graphql(`
    query SearchAssignedFacetValues($options: FacetValueListOptions) {
        facetValues(options: $options) {
            items {
                id
                name
                code
                facet {
                    id
                    name
                    code
                }
            }
        }
    }
`);

/** The number of options the list shows for one search. */
const RESULT_LIMIT = 50;

/**
 * Searches the facet values whose name, or whose facet's name, contains the search. An empty
 * search returns the first values, so the list has options as soon as it opens.
 */
async function searchFacetValues(client: typeof api, search: string): Promise<FacetValue[]> {
    let facetIds: string[] = [];
    if (search) {
        const { facets } = await client.query(searchFacetsDocument, {
            options: { filter: { name: { contains: search } }, take: RESULT_LIMIT },
        });
        facetIds = facets.items.map(facet => facet.id);
    }
    const filter = search
        ? {
              _or: [
                  { name: { contains: search } },
                  ...(facetIds.length ? [{ facetId: { in: facetIds } }] : []),
              ],
          }
        : undefined;
    const { facetValues } = await client.query(searchFacetValuesDocument, {
        options: { filter, sort: { facetId: 'ASC' }, take: RESULT_LIMIT },
    });
    return facetValues.items;
}

export function AssignedFacetValues({
    value = [],
    facetValues,
    canUpdate = true,
    onChange,
}: Readonly<AssignedFacetValuesProps>) {
    const { t } = useLingui();
    const [search, setSearch] = useState('');
    const debouncedSearch = useDebounce(search.trim(), 200);
    // The facet values of the page's scope, such as the Store of the product page's link
    const scopedApi = useScopedApi();
    const localQueryKey = useLocalScope()?.queryKey;

    const { data: results, isFetching } = useQuery({
        queryKey: ['assignedFacetValues', debouncedSearch, localQueryKey],
        queryFn: () => searchFacetValues(scopedApi, debouncedSearch),
        enabled: canUpdate,
        // The previous results stay in the list while a search loads.
        placeholderData: keepPreviousData,
    });

    return (
        <MultiSelect<FacetValue>
            items={results}
            selectedItems={facetValues}
            value={value ?? []}
            onValueChange={ids => onChange?.(ids.map(String))}
            itemToValue="id"
            itemToLabel="name"
            itemToGroup={facetValue => facetValue.facet.name}
            onSearchChange={setSearch}
            // The search is debounced, so the list waits for the typed text to settle too.
            isLoading={isFetching || search.trim() !== debouncedSearch}
            placeholder={t`Search facet values…`}
            aria-label={t`Facet values`}
            disabled={!canUpdate}
        />
    );
}

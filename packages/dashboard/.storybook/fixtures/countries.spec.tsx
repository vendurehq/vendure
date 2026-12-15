import { api } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { composeStories } from '@storybook/react-vite';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    type CountryFilterParameter,
    type CountryListOptions,
    SortOrder,
    type StringOperators,
} from '@vendure/common/lib/generated-types';
import { act, useEffect, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as listPageStories from '../../src/lib/framework/page/list-page.stories.js';
import preview from '../preview.js';
import { CommonProviders } from '../providers.js';

import { countriesSampleData } from './countries.js';

// The stories read these browser APIs, which jsdom does not have, partly while they are imported
vi.hoisted(() => {
    globalThis.CSS = { supports: () => false, escape: (value: string) => value } as unknown as typeof CSS;
    globalThis.matchMedia ??= (() => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    })) as unknown as typeof matchMedia;
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const countriesDocument = graphql(`
    query OtherCountries($options: CountryListOptions) {
        countries(options: $options) {
            items {
                id
                name
            }
            totalItems
        }
    }
`);
const zonesDocument = graphql(`
    query OtherZones {
        zones {
            totalItems
        }
    }
`);
const updateCountryDocument = graphql(`
    mutation OtherUpdate($input: UpdateCountryInput!) {
        updateCountry(input: $input) {
            id
        }
    }
`);

const stories = composeStories(listPageStories, preview);

const apiResponses: Record<string, object> = {
    CountriesList: {
        countries: { items: [{ id: '1', name: 'Served Country', code: 'XS', enabled: true }], totalItems: 1 },
    },
    OtherCountries: { countries: { items: [{ id: '1', name: 'Other Country' }], totalItems: 1 } },
    OtherZones: { zones: { totalItems: 7 } },
    OtherUpdate: { updateCountry: { id: '1' } },
    Login: { login: { __typename: 'InvalidCredentialsError', message: 'No', errorCode: 'NO' } },
};

function ClearQueryCache() {
    const queryClient = useQueryClient();
    useEffect(() => queryClient.clear(), [queryClient]);
    return null;
}

describe('Countries sample data', () => {
    let container: HTMLDivElement;
    let root: Root;
    let apiIsDown: boolean;
    let responseOverrides: Record<string, object>;
    let requests: string[];

    beforeEach(async () => {
        apiIsDown = false;
        responseOverrides = {};
        vi.stubEnv('VITE_ADMIN_API_HOST', undefined);
        vi.stubEnv('VITE_ADMIN_API_PORT', undefined);
        // Stands in for the API: records the name of each operation, and sends nothing
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, { body }: RequestInit) => {
                const operation = /(?:query|mutation) (\w+)/.exec(String(body))?.[1] ?? 'unknown';
                requests.push(operation);
                if (apiIsDown) {
                    throw new Error('The API is down');
                }
                return Response.json({ data: responseOverrides[operation] ?? apiResponses[operation] ?? {} });
            }),
        );
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        // The stories which use the API share one query cache
        requests = [];
        await render(
            <CommonProviders>
                <ClearQueryCache />
            </CommonProviders>,
        );
        await render(null);
        requests = [];
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    });

    const render = (element: ReactElement | null) => act(async () => root.render(element));
    const rows = () => [...container.querySelectorAll('tbody tr')].map(row => row.textContent);
    const button = (name: string) =>
        [...container.querySelectorAll('button')].find(
            element => (element.getAttribute('aria-label') ?? element.textContent) === name,
        );
    const sampleRowsShow = () =>
        vi.waitFor(() => expect(rows()[0]).toContain('Argentina'), { timeout: 4000 });

    it.each(Object.entries(stories))(
        '%s lists countries, offers no changes and sends no request without an API',
        async (_name, Story) => {
            await render(<Story />);

            await sampleRowsShow();
            expect(rows()).toHaveLength(10);
            expect(container.textContent).toContain('of 28');
            expect(container.querySelector('[data-testid="dt-views-tabs"]')).toBeNull();
            expect(container.querySelector('thead')?.textContent).not.toContain('Actions');
            expect(requests).toEqual([]);
        },
    );

    describe('next to a story which uses the API', () => {
        let mutationResult: unknown;

        function OtherStory() {
            const { data: countries } = useQuery({
                queryKey: ['other-countries'],
                queryFn: () => api.query(countriesDocument, { options: { take: 1 } }),
            });
            const { data: zones } = useQuery({
                queryKey: ['other-zones'],
                queryFn: () => api.query(zonesDocument),
            });
            useEffect(() => {
                void api
                    .mutate(updateCountryDocument)({ input: { id: '1' } })
                    .then(result => (mutationResult = result));
            }, []);
            return (
                <p>
                    {countries?.countries.items[0].name}, {zones?.zones.totalItems} zones
                </p>
            );
        }
        const sample = <stories.WithSearch key="sample" />;
        const other = (
            <CommonProviders key="other">
                <OtherStory />
            </CommonProviders>
        );

        it.each([
            ['the sample story', [sample, other], other],
            ['the other story', [other, sample], sample],
        ])('keeps both apart, also after %s unmounts', async (_name, both, remaining) => {
            mutationResult = undefined;
            await render(<>{both}</>);

            await sampleRowsShow();
            await vi.waitFor(() =>
                expect(container.querySelector('p')?.textContent).toBe('Other Country, 7 zones'),
            );
            expect(mutationResult).toEqual(apiResponses.OtherUpdate);
            expect(requests).toEqual(
                expect.arrayContaining(['Login', 'OtherCountries', 'OtherZones', 'OtherUpdate']),
            );
            expect(requests).not.toContain('CountriesList');

            await render(<>{[remaining]}</>);
            requests = [];
            if (remaining === sample) {
                await act(async () => button('Go to next page')?.click());
                await vi.waitFor(() => expect(rows()[0]).toContain('France'));
                expect(requests).toEqual([]);
            } else {
                await expect(api.query(countriesDocument, {})).resolves.toEqual(apiResponses.OtherCountries);
                expect(requests).toEqual(['OtherCountries']);
            }
        });
    });

    describe.each([
        ['a host', 'http://localhost', undefined],
        ['a port', undefined, '3000'],
        ['a host and a port', 'http://localhost', '3000'],
    ])('with %s set', (_name, host, port) => {
        beforeEach(() => {
            vi.stubEnv('VITE_ADMIN_API_HOST', host);
            vi.stubEnv('VITE_ADMIN_API_PORT', port);
        });

        it('lists the countries of the API', async () => {
            await render(<stories.Complete />);

            await vi.waitFor(() => expect(rows()).toEqual([expect.stringContaining('Served Country')]), {
                timeout: 4000,
            });
            expect(requests).toEqual(expect.arrayContaining(['Login', 'CountriesList']));
            expect(container.querySelector('thead')?.textContent).toContain('Actions');
        });

        it('shows No results without Retry when the API has no countries', async () => {
            responseOverrides = { CountriesList: { countries: { items: [], totalItems: 0 } } };
            await render(<stories.Complete />);

            await vi.waitFor(() => expect(rows()).toEqual([expect.stringContaining('No results')]), {
                timeout: 4000,
            });
            expect(requests).toContain('CountriesList');
            expect(container.textContent).not.toContain("We couldn't load this list");
            expect(button('Retry')).toBeUndefined();
        });

        it('shows the list error when the API fails, and the countries after Retry', async () => {
            apiIsDown = true;
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            await render(<stories.WithDisabledColumns />);

            // The list query is retried three times
            await act(() => vi.advanceTimersByTimeAsync(10_000));

            expect(requests.filter(operation => operation === 'CountriesList')).toHaveLength(4);
            expect(rows()).toEqual([expect.stringContaining("We couldn't load this list")]);
            expect(container.textContent).not.toContain('No results');
            expect(container.textContent).not.toContain('Argentina');
            const retry = button('Retry');
            expect(retry?.disabled).toBe(false);

            apiIsDown = false;
            requests = [];
            await act(async () => retry?.click());

            await vi.waitFor(() => expect(rows()).toEqual([expect.stringContaining('Served Country')]));
            expect(requests.filter(operation => operation === 'CountriesList')).toHaveLength(1);
            expect(button('Retry')).toBeUndefined();
        });
    });

    describe('list options', () => {
        const list = (options: CountryListOptions) => {
            const { items, totalItems } = countriesSampleData({ options }).countries;
            return { codes: items.map(country => country.code), total: totalItems };
        };

        it('pages', () => {
            expect(list({ take: 2, skip: 26 })).toEqual({ codes: ['SE', 'CH'], total: 28 });
        });

        it('sorts', () => {
            expect(list({ take: 2, sort: { name: SortOrder.DESC } }).codes).toEqual(['CH', 'SE']);
            expect(list({ take: 2, sort: { enabled: SortOrder.ASC, name: SortOrder.DESC } }).codes).toEqual([
                'ZA',
                'KE',
            ]);
            expect(list({ take: 3, sort: { id: SortOrder.DESC } }).codes).toEqual(['CH', 'SE', 'ES']);
        });

        it('searches the name and the code', () => {
            const search = (term: string) =>
                list({ filter: { _or: [{ name: { contains: term } }, { code: { contains: term } }] } });

            expect(search('LAND').codes).toEqual(['FI', 'IS', 'IE', 'NL', 'NZ', 'CH']);
            expect(search('jp').codes).toEqual(['JP']);
            expect(search('zzz')).toEqual({ codes: [], total: 0 });
        });

        it.each<[string, CountryFilterParameter, string[]]>([
            ['eq', { code: { eq: 'JP' } }, ['JP']],
            ['notEq', { code: { notEq: 'JP' }, name: { contains: 'ja' } }, []],
            ['notContains', { name: { notContains: 'a' }, enabled: { eq: false } }, ['CL', 'EG']],
            ['in', { code: { in: ['SE', 'NO'] } }, ['NO', 'SE']],
            ['notIn', { enabled: { eq: false }, code: { notIn: ['CL', 'EG'] } }, ['IS', 'KE', 'ZA']],
            ['regex', { name: { regex: '^new' } }, ['NZ']],
            ['before', { createdAt: { before: '2026-01-02T00:00:00.000Z' } }, ['AR']],
            ['after', { createdAt: { after: '2026-01-28T00:00:00.000Z' } }, ['CH']],
            [
                'between',
                { updatedAt: { between: { start: '2026-02-02T00:00:00Z', end: '2026-02-04T00:00:00Z' } } },
                ['AU', 'AT'],
            ],
            ['isNull', { name: { isNull: true } }, []],
            [
                '_and with _or',
                { _and: [{ enabled: { eq: false } }], _or: [{ code: { eq: 'CL' } }, { code: { eq: 'CA' } }] },
                ['CL'],
            ],
        ])('filters with %s', (_operator, filter, codes) => {
            expect(list({ filter }).codes).toEqual(codes);
        });

        it('rejects a filter it cannot apply', () => {
            expect(() => list({ filter: { languageCode: { eq: 'en' } } })).toThrow('languageCode.eq');
            expect(() => list({ filter: { name: { startsWith: 'A' } as StringOperators } })).toThrow(
                'name.startsWith',
            );
            expect(() => list({ filter: { name: { regex: '[' } } })).toThrow('Invalid regular expression');
        });
    });
});

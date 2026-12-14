import { api } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { composeStories } from '@storybook/react-vite';
import { useQuery } from '@tanstack/react-query';
import { act, type ReactElement } from 'react';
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
    query Countries($options: CountryListOptions) {
        countries(options: $options) {
            items {
                id
                name
                code
                enabled
            }
            totalItems
        }
    }
`);
const deleteCountryDocument = graphql(`
    mutation DeleteCountry($id: ID!) {
        deleteCountry(id: $id) {
            result
        }
    }
`);
const zonesDocument = graphql(`
    query Zones {
        zones {
            totalItems
        }
    }
`);

const stories = composeStories(listPageStories, preview);

// OSS-1931
describe('Countries sample data', () => {
    let container: HTMLDivElement;
    let root: Root;
    const fetchMock = vi.fn(() => Promise.reject(new Error('No API in this test')));

    beforeEach(() => {
        vi.stubEnv('VITE_ADMIN_API_HOST', undefined);
        vi.stubEnv('VITE_ADMIN_API_PORT', undefined);
        vi.stubGlobal('fetch', fetchMock);
        fetchMock.mockClear();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    });

    const render = (element: ReactElement) => act(async () => root.render(element));
    const rows = () => [...container.querySelectorAll('tbody tr')].map(row => row.textContent);

    describe('without an API', () => {
        it.each(Object.entries(stories))('%s lists countries and sends no request', async (_name, Story) => {
            await render(<Story />);

            await vi.waitFor(() => expect(rows()[0]).toContain('Argentina'), { timeout: 4000 });
            expect(rows()).toHaveLength(10);
            expect(container.textContent).toContain('of 28');
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('refuses mutations and queries it has no data for', async () => {
            await render(
                <CommonProviders sampleData={countriesSampleData}>
                    <span />
                </CommonProviders>,
            );

            await expect(api.mutate(deleteCountryDocument, { id: '1' })).rejects.toThrow('read-only');
            await expect(api.mutate(deleteCountryDocument)({ id: '1' })).rejects.toThrow('read-only');
            await expect(api.query(zonesDocument)).rejects.toThrow('no sample data');
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('does not reach the next story', async () => {
            function CountryTotal() {
                const { data } = useQuery({
                    queryKey: ['countries'],
                    queryFn: () => api.query(countriesDocument, {}),
                });
                return <p>{data?.countries.totalItems ?? 'none'}</p>;
            }
            await render(
                <CommonProviders key="sample" sampleData={countriesSampleData}>
                    <CountryTotal />
                </CommonProviders>,
            );
            await vi.waitFor(() => expect(container.textContent).toBe('28'));
            expect(fetchMock).not.toHaveBeenCalled();

            await render(
                <CommonProviders key="next">
                    <CountryTotal />
                </CommonProviders>,
            );
            expect(container.textContent).toBe('none');
            expect(fetchMock).toHaveBeenCalled();
            await expect(api.query(countriesDocument, {})).rejects.toThrow('No API in this test');
        });
    });

    it.each([
        ['a host', 'http://localhost', undefined],
        ['a port', undefined, '3000'],
        ['a host and a port', 'http://localhost', '3000'],
    ])('uses the API when %s is set, also when it fails', async (_name, host, port) => {
        vi.stubEnv('VITE_ADMIN_API_HOST', host);
        vi.stubEnv('VITE_ADMIN_API_PORT', port);

        await render(<stories.BasicList />);

        expect(fetchMock).toHaveBeenCalled();
        await expect(api.query(countriesDocument, {})).rejects.toThrow('No API in this test');
        expect(container.textContent).not.toContain('Argentina');
    });

    describe('list options', () => {
        const list = (options: object) => {
            const result = countriesSampleData(countriesDocument, { options }) as {
                countries: { items: Array<{ code: string }>; totalItems: number };
            };
            return { codes: result.countries.items.map(c => c.code), total: result.countries.totalItems };
        };

        it('pages', () => {
            expect(list({ take: 2, skip: 26 })).toEqual({ codes: ['SE', 'CH'], total: 28 });
        });

        it('sorts', () => {
            expect(list({ take: 2, sort: { name: 'DESC' } }).codes).toEqual(['CH', 'SE']);
            expect(list({ take: 2, sort: { enabled: 'ASC', name: 'DESC' } }).codes).toEqual(['ZA', 'KE']);
            expect(list({ take: 3, sort: { id: 'DESC' } }).codes).toEqual(['CH', 'SE', 'ES']);
        });

        it('searches the name and the code', () => {
            const search = (term: string) =>
                list({ filter: { _or: [{ name: { contains: term } }, { code: { contains: term } }] } });

            expect(search('LAND').codes).toEqual(['FI', 'IS', 'IE', 'NL', 'NZ', 'CH']);
            expect(search('jp').codes).toEqual(['JP']);
            expect(search('zzz')).toEqual({ codes: [], total: 0 });
        });

        it('combines a filter with a search', () => {
            expect(
                list({
                    filter: {
                        _and: [
                            { enabled: { eq: false } },
                            { createdAt: { after: '2026-01-10T00:00:00.000Z' } },
                        ],
                        _or: [{ name: { contains: 'a' } }, { code: { contains: 'a' } }],
                    },
                }).codes,
            ).toEqual(['IS', 'KE', 'ZA']);
        });
    });
});

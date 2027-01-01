import { parse } from 'graphql';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ListPage } from './list-page.js';

const getViewOptionDefaults = vi.hoisted(() => vi.fn());

vi.mock('@/vdb/framework/data-table/data-table-extensions.js', () => ({
    getViewOptionDefaults,
}));

// Capture the props ListPage forwards to PaginatedListDataTable.
const captured: { props?: Record<string, any> } = {};

vi.mock('@/vdb/components/shared/paginated-list-data-table.js', () => ({
    PaginatedListDataTable: (props: Record<string, any>) => {
        captured.props = props;
        return null;
    },
}));

vi.mock('../layout-engine/page-layout.js', () => ({
    Page: ({ children }: any) => <>{children}</>,
    PageTitle: ({ children }: any) => <>{children}</>,
    PageActionBar: ({ children }: any) => <>{children}</>,
    PageLayout: ({ children }: any) => <>{children}</>,
    FullWidthPageBlock: ({ children }: any) => <>{children}</>,
}));

vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ setTableSettings: vi.fn(), settings: {} }),
}));

vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => vi.fn(),
}));

describe('ListPage prop forwarding', () => {
    const baseProps = {
        route: { useSearch: () => ({}), fullPath: '/' } as any,
        title: 'Test',
        listQuery: {} as any,
    };

    beforeEach(() => {
        captured.props = undefined;
        getViewOptionDefaults.mockReturnValue({});
    });

    it('forwards transformQueryKey, disableViewOptions and includeSelectionColumn to PaginatedListDataTable', () => {
        const transformQueryKey = (queryKey: any[]) => [...queryKey, 'extra'];

        renderToStaticMarkup(
            <ListPage
                {...baseProps}
                transformQueryKey={transformQueryKey}
                disableViewOptions={true}
                // false is the non-default value, so this asserts the value is really forwarded
                // rather than coinciding with PaginatedListDataTable's own default of true.
                includeSelectionColumn={false}
            />,
        );

        expect(captured.props).toBeDefined();
        expect(captured.props?.transformQueryKey).toBe(transformQueryKey);
        expect(captured.props?.disableViewOptions).toBe(true);
        expect(captured.props?.includeSelectionColumn).toBe(false);
    });
});

// #5785 - an extension can set a default sort for a built-in list page via
// viewOptionDefaults.defaultSort. URL sort wins, then the extension default, then
// the page's own defaultSort prop.
describe('ListPage default sort precedence', () => {
    beforeEach(() => {
        captured.props = undefined;
        getViewOptionDefaults.mockReturnValue({});
    });

    function renderList(props: Record<string, any>) {
        renderToStaticMarkup(
            <ListPage
                route={{ useSearch: () => props.search ?? {}, fullPath: '/' } as any}
                title="Test"
                listQuery={parse('query TestList { customers { items { id } totalItems } }')}
                pageId="customer-list"
                {...props}
            />,
        );
        return captured.props?.sorting;
    }

    it('applies the extension default sort when the URL has no sort param', () => {
        getViewOptionDefaults.mockReturnValue({
            defaultSort: [{ id: 'createdAt', desc: true }],
        });

        expect(renderList({})).toEqual([{ id: 'createdAt', desc: true }]);
        expect(getViewOptionDefaults).toHaveBeenCalledWith('customer-list', 'list-table');
    });

    it('lets the URL sort param win over the extension default sort', () => {
        getViewOptionDefaults.mockReturnValue({
            defaultSort: [{ id: 'createdAt', desc: true }],
        });

        expect(renderList({ search: { sort: '-emailAddress' } })).toEqual([
            { id: 'emailAddress', desc: true },
        ]);
    });

    it('lets the extension default sort win over the page defaultSort prop', () => {
        getViewOptionDefaults.mockReturnValue({
            defaultSort: [{ id: 'createdAt', desc: true }],
        });

        expect(renderList({ defaultSort: [{ id: 'name', desc: false }] })).toEqual([
            { id: 'createdAt', desc: true },
        ]);
    });

    it('falls back to the page defaultSort prop when there is no extension default', () => {
        expect(renderList({ defaultSort: [{ id: 'name', desc: false }] })).toEqual([
            { id: 'name', desc: false },
        ]);
    });

    it('lets an explicit empty extension defaultSort clear the page defaultSort prop', () => {
        getViewOptionDefaults.mockReturnValue({
            defaultSort: [],
        });

        expect(renderList({ defaultSort: [{ id: 'name', desc: false }] })).toEqual([]);
    });

    it('reapplies defaults after sorting is cleared, matching the existing page prop', () => {
        const defaultSort = [{ id: 'createdAt', desc: true }];
        expect(renderList({ search: { sort: '' }, defaultSort })).toEqual(defaultSort);
        getViewOptionDefaults.mockReturnValue({ defaultSort });
        expect(renderList({ search: { sort: '' } })).toEqual(defaultSort);
    });

    it('preserves multiple columns, ascending order and custom field ids', () => {
        const defaultSort = [
            { id: 'lastName', desc: false },
            { id: 'createdAt', desc: true },
            { id: 'customerRank', desc: false },
        ];
        getViewOptionDefaults.mockReturnValue({ defaultSort });
        expect(renderList({})).toEqual(defaultSort);
        expect(renderList({ search: { sort: 'emailAddress,-createdAt' } })).toEqual([
            { id: 'emailAddress', desc: false },
            { id: 'createdAt', desc: true },
        ]);
    });

    it('passes unsupported ids through just like the existing page default', () => {
        const defaultSort = [{ id: 'unsupportedField', desc: false }];
        expect(renderList({ defaultSort })).toEqual(defaultSort);
        getViewOptionDefaults.mockReturnValue({ defaultSort });
        expect(renderList({})).toEqual(defaultSort);
    });

    it('does not mutate the registered default sort', () => {
        const defaultSort = Object.freeze([Object.freeze({ id: 'createdAt', desc: true })]);
        getViewOptionDefaults.mockReturnValue({ defaultSort });
        expect(renderList({})).toEqual(defaultSort);
        expect(renderList({})).toEqual(defaultSort);
    });
});

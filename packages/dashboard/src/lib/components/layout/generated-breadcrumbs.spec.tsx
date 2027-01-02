import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    type NavMenuItem,
    type NavMenuSection,
    setNavMenuConfig,
} from '../../framework/nav-menu/nav-menu-extensions.js';
import { buildDashboardUserContext } from '../../framework/user-context/dashboard-user-context.js';

import { GeneratedBreadcrumbs } from './generated-breadcrumbs.js';
import { headerGrid } from './header-grid.js';

const routerState = vi.hoisted(() => ({
    pathname: '/',
    matches: [] as Array<{ pathname: string; status: string; loaderData?: { breadcrumb?: unknown } }>,
    /** The `staticData` of the route that matches a path, as `matchRoutes` finds it. */
    staticData: {} as Record<string, { pendingBreadcrumb?: unknown }>,
}));

const hasPermissions = vi.hoisted(() => vi.fn((_permissions: string[]) => true));

vi.mock('@/vdb/hooks/use-dashboard-user-context.js', () => {
    let ctx: unknown;
    return {
        useDashboardUserContext: () => {
            ctx ??= buildDashboardUserContext({
                administrator: {
                    id: '1',
                    firstName: 'Test',
                    lastName: 'Admin',
                    emailAddress: 'test@example.com',
                    user: { id: '1', identifier: 'test', roles: [] },
                },
                scope: { kind: 'STORE', storeId: '1' },
                customFields: undefined,
                hasPermissions: (permissions: string[]) => hasPermissions(permissions),
            });
            return { ctx, ready: true };
        },
    };
});

// The rules have their own specs. Here the shop has no use for the entries in `unusedIds`.
const unusedIds = vi.hoisted(() => new Set<string>());
vi.mock('./use-shop-nav-menu.js', () => ({
    useShopNavMenu: (menu: Array<NavMenuSection | NavMenuItem>) =>
        menu.map(section =>
            'items' in section
                ? { ...section, items: section.items?.filter(item => !unusedIds.has(item.id)) }
                : section,
        ),
}));

vi.mock('@tanstack/react-router', () => {
    type LinkProps = React.ComponentProps<'a'> & { to: string; search?: Record<string, string> };
    const createLink =
        (Anchor: React.ElementType) =>
        ({ to, search, ...props }: LinkProps) => {
            const query = new URLSearchParams(search).toString();
            // The router marks a link as current on each page below its path
            const active = routerState.pathname.startsWith(to) ? { 'aria-current': 'page' } : {};
            return <Anchor href={query ? `${to}?${query}` : to} {...props} {...active} />;
        };
    return {
        useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
            select({
                matches: routerState.matches,
                location: { pathname: routerState.pathname },
            }),
        useRouter: () => ({
            matchRoutes: (pathname: string) => {
                const id = pathname.split('/').at(-1);
                const staticData = routerState.staticData[pathname.replace(/\/[^/]+$/, '/$id')];
                return [{ params: { id }, staticData }];
            },
        }),
        Link: createLink('a'),
        createLink,
    };
});

vi.mock('@lingui/react', () => ({
    useLingui: () => ({ i18n: { t: (value: string) => value, messages: {} } }),
    // The Trans macro compiles to this runtime Trans
    Trans: ({ message, id }: { message?: string; id: string }) => <>{message ?? id}</>,
}));

function render(pathname: string, breadcrumb: unknown): string {
    routerState.pathname = pathname;
    routerState.matches = [{ pathname, status: 'success', loaderData: { breadcrumb } }];
    return renderToStaticMarkup(<GeneratedBreadcrumbs />);
}

/** The visible text of each crumb. A menu crumb ends in " v". */
function crumbTexts(markup: string): string[] {
    const html = document.createElement('div');
    html.innerHTML = markup;
    const crumbs = html.querySelectorAll(
        '[data-slot="breadcrumb-link"], a[href], [data-slot="breadcrumb-page"], [data-slot="breadcrumb-menu"]',
    );
    return (
        Array.from(crumbs)
            // The placeholder of a loading crumb has no name yet
            .filter(crumb => !crumb.querySelector('[data-slot="skeleton"]'))
            .map(crumb =>
                crumb.matches('[data-slot="breadcrumb-menu"]')
                    ? `${crumb.querySelector('[data-swap="in"]')?.textContent} v`
                    : (crumb.textContent ?? ''),
            )
    );
}

describe('GeneratedBreadcrumbs', () => {
    beforeEach(() => {
        localStorage.clear();
        routerState.staticData = {};
        hasPermissions.mockReset();
        hasPermissions.mockReturnValue(true);
        setNavMenuConfig({
            sections: [
                {
                    id: 'catalog',
                    title: 'Catalog',
                    placement: 'top',
                    items: [{ id: 'products', title: 'Products', url: '/products' }],
                },
                {
                    id: 'shop',
                    title: 'Items',
                    placement: 'top',
                    items: [
                        { id: 'items', title: 'Items', url: '/items' },
                        {
                            id: 'item-variants',
                            title: 'Item Variants',
                            url: '/item-variants',
                            requiresPermission: 'ReadCatalog',
                        },
                        { id: 'facets', title: 'Facets', url: '/facets', order: 100 },
                    ],
                },
                {
                    id: 'settings',
                    title: 'Settings',
                    placement: 'bottom',
                    items: [
                        { id: 'sellers', title: 'Sellers', url: '/sellers' },
                        { id: 'channels', title: 'Channels', url: '/channels' },
                    ],
                },
                {
                    id: 'customers',
                    title: 'Customers',
                    placement: 'top',
                    items: [
                        { id: 'customers', title: 'Customers', url: '/customers' },
                        { id: 'customer-groups', title: 'Customer Groups', url: '/customer-groups' },
                    ],
                },
            ],
        });
    });

    it('renders the last crumb as the current page and the others as links', () => {
        const markup = render('/products/1', [{ path: '/products', label: 'Products' }, 'Laptop']);

        expect(crumbTexts(markup)).toEqual(['Catalog', 'Products', 'Laptop']);
        expect(markup).toMatch(/href="\/products"[^>]*>Catalog<\/a>/);
        expect(markup).toMatch(/href="\/products"[^>]*>Products<\/a>/);
        expect(markup).toMatch(/<span[^>]*aria-current="page"[^>]*>Laptop<\/span>/);
        expect(markup.match(/aria-current="page"/g)).toHaveLength(1);
    });

    // OSS-2005 — the product of a variant opens in the Store of the variant page
    it('links a crumb with its search params', () => {
        const markup = render('/item-variants/1', [
            { path: '/products/7', label: 'Laptop', search: { store: '2' } },
            'Laptop 13',
        ]);

        expect(markup).toMatch(/href="\/products\/7\?store=2"[^>]*>Laptop<\/a>/);
    });

    // OSS-2105 — the page title is centered in the header, so it is not in the trail
    it('draws the page title after the trail', () => {
        const html = document.createElement('div');
        html.innerHTML = render('/products/1', [{ path: '/products', label: 'Products' }, 'Laptop']);

        const [list, title, ...others] = Array.from(html.querySelector('nav')?.children ?? []);
        expect(list.matches('ol')).toBe(true);
        expect(crumbTexts(list.outerHTML)).toEqual(['Catalog', 'Products']);
        expect(title.matches('[data-slot="breadcrumb-page"]')).toBe(true);
        expect(title.textContent).toBe('Laptop');
        expect(others).toEqual([]);
        // The separator before the title shows only in a narrow header, where the title follows the trail
        const separators = Array.from(html.querySelectorAll('[data-slot="breadcrumb-separator"]'));
        expect(separators.at(-1)?.classList).toContain(headerGrid.titleSeparator);
    });

    // OSS-2105 — with no page before it, there is no trail that the title could leave
    it('keeps an only crumb in the trail', () => {
        const html = document.createElement('div');
        html.innerHTML = render('/my-extension', 'My extension');

        expect(html.querySelector('ol [data-slot="breadcrumb-page"]')?.textContent).toBe('My extension');
        expect(html.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    });

    // OSS-1686 — below md the parent kept its width and the current page had none
    it('shortens the entities of the trail, and not the nav menu crumbs before them', () => {
        const markup = render('/item-variants/2', [
            { path: '/items', label: 'Items' },
            { path: '/items/1', label: 'Laptop' },
            'Laptop 13 inch',
        ]);

        expect(markup).toMatch(/<li[^>]*class="[^"]*shrink-0[^"]*"[^>]*><button/);
        expect(markup).toMatch(
            /<li[^>]*class="[^"]*min-w-0[^"]*"[^>]*><a href="\/items\/1"[^>]*>Laptop<\/a>/,
        );
    });

    // OSS-1237 — the customer detail page showed "Customers / Customers"
    it('drops a section crumb named like its item when the page has a crumb for that path', () => {
        const markup = render('/customers/1', [{ path: '/customers', label: <>Customers</> }, 'Jane Doe']);

        expect(crumbTexts(markup)).toEqual(['Customers v', 'Jane Doe']);
    });

    it('keeps the section crumb on a sibling page of that section', () => {
        const markup = render('/customer-groups/1', [
            { path: '/customer-groups', label: 'Customer Groups' },
            'VIP',
        ]);

        expect(crumbTexts(markup)).toEqual(['Customers', 'Customer Groups v', 'VIP']);
    });

    // OSS-1676 — the section crumb could not switch to the other pages of its section
    describe('section page menu', () => {
        it('makes the page crumb of the section a menu', () => {
            const markup = render('/channels/1', [{ path: '/channels', label: 'Channels' }, 'Default']);

            expect(crumbTexts(markup)).toEqual(['Settings', 'Channels v', 'Default']);
        });

        it('marks the menu as the current page on the list page', () => {
            const html = document.createElement('div');
            html.innerHTML = render('/items', [{ path: '/items', label: 'Items' }]);

            expect(crumbTexts(html.innerHTML)).toEqual(['Items v']);
            // The trail is all that the header shows, and its menu is the current page
            const parts = Array.from(html.querySelector('nav')?.children ?? []);
            expect(parts.map(part => part.tagName)).toEqual(['OL']);
            const current = Array.from(html.querySelectorAll('[aria-current="page"]'));
            expect(current).toHaveLength(1);
            expect(current[0].matches('ol > li:has(> [data-slot="breadcrumb-menu"])')).toBe(true);
        });

        // The variant page sits below its product: "Items / Items / Laptop" otherwise
        it('names the section one time when the trail goes through its main page', () => {
            const markup = render('/item-variants/2', [
                { path: '/items', label: 'Items' },
                { path: '/items/1', label: 'Laptop' },
                'Laptop 13 inch',
            ]);

            expect(crumbTexts(markup)).toEqual(['Items v', 'Laptop', 'Laptop 13 inch']);
        });

        it('shows no menu in a section with one page', () => {
            const markup = render('/products/1', [{ path: '/products', label: 'Products' }, 'Laptop']);

            expect(markup).not.toContain('breadcrumb-menu');
        });

        it('shows no menu on a page outside the nav menu', () => {
            const markup = render('/my-extension', [{ path: '/my-extension', label: 'My extension' }]);

            expect(crumbTexts(markup)).toEqual(['My extension']);
        });
    });

    it('collapses the crumbs before the parent into an ellipsis below md', () => {
        const markup = render('/products/1/variants/2', [
            { path: '/products', label: 'Products' },
            { path: '/products/1', label: 'Laptop' },
            'Laptop 13 inch',
        ]);

        expect(markup).toMatch(
            /<li[^>]*class="(?:[^"]* )?md:hidden[^"]*"[^>]*><span data-slot="breadcrumb-ellipsis"/,
        );
        expect(markup).toMatch(
            /<li[^>]*class="[^"]*max-md:hidden[^"]*"[^>]*><a href="\/products"[^>]*>Catalog<\/a>/,
        );
        expect(markup).toMatch(
            /<li[^>]*class="[^"]*max-md:hidden[^"]*"[^>]*><a href="\/products"[^>]*>Products<\/a>/,
        );
        expect(markup).not.toMatch(
            /<li[^>]*class="[^"]*max-md:hidden[^"]*"[^>]*><a href="\/products\/1"[^>]*>Laptop/,
        );
    });

    it('shows no ellipsis when the trail has only a parent and the current page', () => {
        const markup = render('/customers/1', [{ path: '/customers', label: 'Customers' }, 'Jane Doe']);

        expect(markup).not.toContain('breadcrumb-ellipsis');
        expect(markup).not.toContain('max-md:hidden');
    });

    describe('during a navigation', () => {
        const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
        let container: HTMLDivElement;
        let root: ReturnType<typeof createRoot>;

        beforeEach(() => {
            actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
            // jsdom has no layout. The menu crumb measures its label.
            Range.prototype.getBoundingClientRect = () => new DOMRect();
            vi.stubGlobal('CSS', { escape: (value: string) => value });
            container = document.createElement('div');
            document.body.append(container);
            root = createRoot(container);
        });

        afterEach(() => {
            act(() => root.unmount());
            container.remove();
            vi.unstubAllGlobals();
            delete actEnvironment.IS_REACT_ACT_ENVIRONMENT;
        });

        const show = (
            status: 'success' | 'pending' | 'error',
            pathname: string,
            breadcrumb?: unknown,
            location = pathname,
        ) => {
            routerState.pathname = location;
            routerState.matches = [{ pathname, status, loaderData: breadcrumb ? { breadcrumb } : undefined }];
            act(() => root.render(<GeneratedBreadcrumbs />));
            return crumbTexts(container.innerHTML);
        };
        const products = [{ path: '/products', label: 'Products' }];

        // The menu opens on mousedown, and mounts its popup after a tick
        const openMenu = async () => {
            await act(async () => {
                container
                    .querySelector('[data-slot="breadcrumb-menu"]')
                    ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
                await new Promise(resolve => setTimeout(resolve, 50));
            });
            return Array.from(document.querySelectorAll('[role="menuitemradio"]'));
        };

        // OSS-1676 — the options are the pages the sidebar lists: order and permissions
        it('lists the permitted pages of the section as links, in sidebar order', async () => {
            hasPermissions.mockImplementation(permissions => !permissions.includes('ReadCatalog'));
            show('success', '/items', [{ path: '/items', label: 'Items' }]);

            const options = await openMenu();

            expect(options.map(option => option.textContent)).toEqual(['Facets', 'Items']);
            expect(options.map(option => option.getAttribute('href'))).toEqual(['/facets', '/items']);
            expect(options.map(option => option.getAttribute('aria-checked'))).toEqual(['false', 'true']);
        });

        it('leaves out the pages that the sidebar leaves out, except the current one', async () => {
            unusedIds.add('facets');
            show('success', '/items', [{ path: '/items', label: 'Items' }]);
            const inMenu = (await openMenu()).map(option => option.textContent);
            expect(inMenu).toContain('Items');
            expect(inMenu).not.toContain('Facets');

            show('success', '/facets', [{ path: '/facets', label: 'Facets' }]);
            expect((await openMenu()).map(option => option.textContent)).toContain('Facets');
        });

        it('closes the menu when the page changes', async () => {
            show('success', '/items', [{ path: '/items', label: 'Items' }]);
            expect(await openMenu()).not.toHaveLength(0);

            show('success', '/facets', [{ path: '/facets', label: 'Facets' }]);

            expect(
                container.querySelector('[data-slot="breadcrumb-menu"]')?.getAttribute('aria-expanded'),
            ).toBe('false');
        });
        const menu = () => container.querySelector('[data-slot="breadcrumb-menu"]');

        // The label of the menu eases to each new width. A pick keeps the menu, so its label swaps.
        it('keeps the menu mounted when a pick opens another page of the section', () => {
            show('success', '/items', [{ path: '/items', label: 'Items' }]);
            const before = menu();

            show('success', '/facets', [{ path: '/facets', label: 'Facets' }]);

            expect(menu()).toBe(before);
        });

        // OSS-1730 — the menu closes and gives the focus back to its button
        it('keeps the menu mounted when a pick on a detail page opens a list', async () => {
            show('success', '/items/1', [{ path: '/items', label: 'Items' }, 'Lamp']);
            const before = menu();
            expect(await openMenu()).not.toHaveLength(0);

            show('success', '/facets', [{ path: '/facets', label: 'Facets' }]);

            expect(menu()).toBe(before);
        });

        const showsLoadingCrumb = () => container.querySelector('[data-slot="skeleton"]') !== null;

        // OSS-1486 — while the next page loads, the breadcrumb showed the previous page
        it('shows the crumbs of the next list page while it loads', () => {
            show('success', '/customers', [{ path: '/customers', label: 'Customers' }]);

            expect(show('pending', '/products')).toEqual(['Catalog', 'Products']);
            expect(showsLoadingCrumb()).toBe(false);
        });

        // OSS-1486 — the crumb that needs loader data is a skeleton until the data arrives
        it('shows a loading crumb for the entity of the next detail page', () => {
            show('success', '/products', products);

            expect(show('pending', '/products/1')).toEqual(['Catalog', 'Products']);
            expect(showsLoadingCrumb()).toBe(true);
            expect(show('success', '/products/1', [...products, 'Laptop'])).toEqual([
                'Catalog',
                'Products',
                'Laptop',
            ]);
            expect(showsLoadingCrumb()).toBe(false);
        });

        // OSS-1686 — the skeleton takes the line height of the current page, so nothing moves
        it('sizes the loading crumb from the line of the current page', () => {
            show('pending', '/products/1');

            const skeleton = container.querySelector('[data-slot="breadcrumb-page"] [data-slot="skeleton"]');
            expect(skeleton?.classList).toContain('h-[0.8lh]');
        });

        // OSS-1486 — the section crumb of the next page joined the crumbs of the current one
        it('never mixes the crumbs of the current and the next page', () => {
            show('success', '/products', products);

            // The location is the next page, the matches are still the current page
            const crumbs = show('success', '/products', products, '/customers/5');
            expect(crumbs).toEqual(['Customers v']);
            expect(crumbs).not.toContain('Products');
            expect(showsLoadingCrumb()).toBe(true);
        });

        describe('with a pending trail from the route', () => {
            const countSkeletons = () => container.querySelectorAll('[data-slot="skeleton"]').length;
            const pendingTrail = (entityCrumbs: number) => {
                routerState.staticData['/item-variants/$id'] = {
                    pendingBreadcrumb: { leading: [{ path: '/items', label: 'Items' }], entityCrumbs },
                };
            };

            // OSS-1725 — the variant trail runs through its product, but the row while it loaded did not
            it('draws the trail of the route, with a placeholder for each entity crumb', () => {
                pendingTrail(2);

                expect(show('pending', '/item-variants/1')).toEqual(['Items v']);
                expect(countSkeletons()).toBe(2);
                // The separators between the crumbs, not the one after the ellipsis below md
                const separators = Array.from(
                    container.querySelectorAll('[data-slot="breadcrumb-separator"]'),
                ).filter(separator => !separator.classList.contains('md:hidden'));
                expect(separators).toHaveLength(2);

                expect(
                    show('success', '/item-variants/1', [
                        { path: '/items', label: 'Items' },
                        { path: '/items/7', label: 'Lamp' },
                        'Lamp small',
                    ]),
                ).toEqual(['Items v', 'Lamp', 'Lamp small']);
                expect(countSkeletons()).toBe(0);
            });

            it('draws one placeholder for a route with one entity crumb', () => {
                pendingTrail(1);

                expect(show('pending', '/item-variants/1')).toEqual(['Items v']);
                expect(countSkeletons()).toBe(1);
            });

            it('does not link a placeholder crumb', () => {
                pendingTrail(2);
                show('pending', '/item-variants/1');

                const placeholders = Array.from(container.querySelectorAll('[data-slot="skeleton"]')).map(
                    skeleton => skeleton.closest('a'),
                );
                expect(placeholders).toEqual([null, null]);
            });

            it('keeps the row of the menu item for a new entity, which loads nothing', () => {
                pendingTrail(2);

                expect(show('pending', '/item-variants/new')).toEqual(['Items', 'Item Variants v']);
                expect(countSkeletons()).toBe(1);
            });

            it('keeps the row of the menu item for a route without a pending trail', () => {
                expect(show('pending', '/item-variants/1')).toEqual(['Items', 'Item Variants v']);
                expect(countSkeletons()).toBe(1);
            });
        });

        it('shows the crumbs of the page when the next page fails to load', () => {
            show('success', '/products', products);
            show('pending', '/customers/5');

            expect(show('error', '/customers/5')).toEqual(['Customers v']);
            expect(showsLoadingCrumb()).toBe(false);
        });
    });
});

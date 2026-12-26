import {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_OPENED_ROWS, useRestoreRowFocus, useRowFocus } from './use-restore-row-focus.js';

let ids = ['1', '2', '3'];

const RowLink = ({ to }: { to: string }) => (
    <a href={to} data-slot="data-table-row-link">
        {to}
    </a>
);

function ProductList() {
    const rowFocus = useRowFocus(true);
    useRestoreRowFocus(rowFocus, false);
    return (
        <main id="main-content" tabIndex={-1}>
            {/* The table of an extension, before the list */}
            <RowLink to="/reviews/1" />
            <RowLink to="/products/2" />
            <div ref={rowFocus.container} data-testid="list">
                {ids.map(id => (
                    <RowLink key={id} to={`/products/${id}`} />
                ))}
            </div>
        </main>
    );
}

describe('useRestoreRowFocus', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        ids = ['1', '2', '3'];
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    });

    async function renderApp() {
        const rootRoute = createRootRoute();
        const list = createRoute({
            getParentRoute: () => rootRoute,
            path: 'products',
            component: ProductList,
        });
        const detail = createRoute({
            getParentRoute: () => rootRoute,
            path: 'products/$id',
            component: () => <p>Product</p>,
        });
        const history = createMemoryHistory({ initialEntries: ['/products'] });
        const router = createRouter({ routeTree: rootRoute.addChildren([list, detail]), history });
        await act(async () => root.render(<RouterProvider router={router} />));
        const go = async (action: () => unknown) => {
            await act(async () => {
                action();
                // The focus comes after a frame and a timer
                await new Promise(resolve => setTimeout(resolve, 60));
            });
        };
        const open = (to: string) => go(() => router.navigate({ to }));
        return { history, router, go, open };
    }

    const listLinks = () => Array.from(container.querySelectorAll('[data-testid="list"] a'));

    it('focuses the opened row of the list each time the user goes back and forward', async () => {
        const { history, go, open } = await renderApp();
        await open('/products/2');
        for (let i = 0; i < 3; i++) {
            await go(() => history.back());
            expect(document.activeElement).toBe(listLinks()[1]);
            await go(() => history.forward());
            expect(container.textContent).toBe('Product');
        }
    });

    it('focuses the row in the place of a missing row, and no row of another table', async () => {
        const { history, go, open } = await renderApp();
        await open('/products/2');
        ids = ['1', '3'];
        await go(() => history.back());
        expect(document.activeElement).toBe(listLinks()[1]);
        expect(document.activeElement?.textContent).toBe('/products/3');
    });

    it('focuses the page when the list is empty, also with rows in another table', async () => {
        const { history, go, open } = await renderApp();
        await open('/products/2');
        ids = [];
        await go(() => history.back());
        expect(document.activeElement?.id).toBe('main-content');
    });

    it('forgets the rows of the oldest history entries', async () => {
        const { history, router, go } = await renderApp();
        const visits = MAX_OPENED_ROWS + 1;
        for (let i = 0; i < visits; i++) {
            await act(() => router.navigate({ to: '/products/2' }));
            await act(() => router.navigate({ to: '/products' }));
        }
        // The list is at the even places. Each jump goes to the product after a list, and Back from
        // there mounts that list again.
        const lastList = visits * 2;
        await go(() => history.go(1 - lastList));
        await go(() => history.back());
        expect(history.location.state.__TSR_index).toBe(0);
        expect(document.activeElement).toBe(document.body);
        await go(() => history.go(lastList - 1));
        await go(() => history.back());
        expect(history.location.state.__TSR_index).toBe(lastList - 2);
        expect(document.activeElement).toBe(listLinks()[1]);
    });
});

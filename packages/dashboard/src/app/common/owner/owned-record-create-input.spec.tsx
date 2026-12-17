import { act, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type CreateInput = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
    // The owner which the page's NewEntityOwnerScope gives it
    newOwner: {} as { canPickOwner: boolean; ownerInput?: CreateInput },
    // The create input transform which the page gives useDetailPage
    transformCreateInput: undefined as ((values: CreateInput) => CreateInput) | undefined,
}));

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal()),
    createFileRoute: () => (options: object) => ({ options, useParams: () => ({ id: 'new' }) }),
    useNavigate: () => vi.fn(),
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));
vi.mock('@/vdb/framework/page/detail-page-route-loader.js', () => ({ detailPageRouteLoader: () => vi.fn() }));
vi.mock('@/vdb/framework/page/use-detail-page.js', () => ({
    useDetailPage: (options: { transformCreateInput: (values: CreateInput) => CreateInput }) => {
        mocks.transformCreateInput = options.transformCreateInput;
        return { form: { formState: {}, watch: vi.fn() }, isPending: false };
    },
}));
// The test needs only the page's hooks, not its blocks
vi.mock('@/vdb/framework/layout-engine/page-layout.js', async importOriginal => ({
    ...(await importOriginal()),
    Page: () => null,
}));
vi.mock('./new-entity-owner-scope.js', () => ({
    NewEntityOwnerScope: ({ children }: { children: (newOwner: unknown) => ReactNode }) =>
        children(mocks.newOwner),
    newEntityOwnerBlock: () => null,
}));

import { Route as ShippingMethodRoute } from '../../routes/_authenticated/_shipping-methods/shipping-methods_.$id.js';
import { Route as StockLocationRoute } from '../../routes/_authenticated/_stock-locations/stock-locations_.$id.js';
import { Route as TaxRateRoute } from '../../routes/_authenticated/_tax-rates/tax-rates_.$id.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function getTransformCreateInput(route: unknown) {
    const Page = (route as { options: { component: ComponentType & { preload?: () => Promise<void> } } })
        .options.component;
    // The router plugin code-splits the page, so the lazy component loads it first
    await Page.preload?.();
    const root = createRoot(window.document.createElement('div'));
    await act(async () => root.render(<Page />));
    act(() => root.unmount());
    if (!mocks.transformCreateInput) {
        throw new Error('The page gave useDetailPage no transformCreateInput');
    }
    return mocks.transformCreateInput;
}

// The generated form sends the first OwnerKind, which the page must replace
const formValues = { name: 'New record', owner: { kind: 'GLOBAL' } };

// OSS-2005 — a new record is created for the owner picked on its page
describe.each([
    ['shipping method', ShippingMethodRoute],
    ['stock location', StockLocationRoute],
    ['tax rate', TaxRateRoute],
])('the create input of a new %s', (_, route) => {
    beforeEach(() => {
        mocks.transformCreateInput = undefined;
    });

    it('has the owner picked on the page', async () => {
        mocks.newOwner = { canPickOwner: true, ownerInput: { kind: 'STORE', storeId: '3' } };
        const transform = await getTransformCreateInput(route);

        expect(transform(formValues)).toMatchObject({
            name: 'New record',
            owner: { kind: 'STORE', storeId: '3' },
        });
    });

    it('has no owner for an administrator who cannot pick one, so the server uses the active Store', async () => {
        mocks.newOwner = { canPickOwner: false, ownerInput: undefined };
        const transform = await getTransformCreateInput(route);
        const input = transform(formValues);

        expect(input.name).toBe('New record');
        expect(input.owner).toBeUndefined();
    });
});

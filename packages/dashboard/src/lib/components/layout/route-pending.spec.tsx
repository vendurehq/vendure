import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { registerDashboardPageBlock } from '../../framework/layout-engine/layout-extensions.js';
import { DetailPageSkeletonLayout } from '../../framework/page/detail-page-skeleton.js';
import {
    createPlatformPromotionState,
    platformPromotionFixture,
} from '../../framework/platform-promotion/platform-promotion.fixture.js';
import { RoutePending } from './route-pending.js';

const pendingMatch = vi.hoisted(() => ({
    routeId: '',
    params: {} as Record<string, string>,
    staticData: {} as { pendingSkeleton?: 'list' | 'detail' | DetailPageSkeletonLayout },
}));

const testState = vi.hoisted(() => ({
    hidePromotion: true,
    customFields: [] as Array<{ name: string; ui?: { tab?: string } }>,
}));

vi.mock('@/vdb/hooks/use-platform-promotion.js', () => ({
    usePlatformPromotion: () => createPlatformPromotionState([], testState.hidePromotion),
}));

vi.mock('@/vdb/hooks/use-custom-field-config.js', () => ({
    useCustomFieldConfig: () => testState.customFields,
}));

vi.mock('@/vdb/hooks/use-server-config.js', async importOriginal => ({
    ...(await importOriginal<object>()),
    useIsServerConfigLoaded: () => true,
}));

vi.mock('@/vdb/hooks/use-mobile.js', () => ({
    useIsMobile: () => false,
}));

vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ hasPermissions: () => true }),
}));

vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { devMode: false } }),
}));

vi.mock('@tanstack/react-router', () => ({
    useMatch: () => pendingMatch,
    useParams: () => pendingMatch.params,
}));

// The Trans macro compiles to the runtime Trans of @lingui/react; `_` serves the compiled `t`
vi.mock('@lingui/react', () => ({
    Trans: ({ message, id }: { message?: string; id: string }) => <>{message ?? id}</>,
    useLingui: () => ({ _: (d: { message?: string; id: string }) => d.message ?? d.id }),
}));

function render(routeId: string, staticData: typeof pendingMatch.staticData = {}): string {
    pendingMatch.routeId = routeId;
    pendingMatch.staticData = staticData;
    return renderToStaticMarkup(<RoutePending />);
}

const skeletonKind = (markup: string) => markup.match(/data-skeleton="(\w+)"/)?.[1];

// OSS-1486 — a slow page change showed a centred spinner instead of the shape of the next page
describe('RoutePending', () => {
    it('shows the list page shape for a page without a path param', () => {
        const markup = render('/_authenticated/_products/products');

        expect(skeletonKind(markup)).toBe('list');
        expect(markup).toContain('role="status"');
        expect(markup).not.toContain('aria-busy');
    });

    it('shows the detail page shape for a page with a path param', () => {
        expect(skeletonKind(render('/_authenticated/_products/products_/$id'))).toBe('detail');
        expect(
            skeletonKind(
                render('/_authenticated/_orders/orders_/$aggregateOrderId_/seller-orders/$sellerOrderId'),
            ),
        ).toBe('detail');
    });

    it('shows the skeleton that the route declares', () => {
        expect(
            skeletonKind(
                render('/_authenticated/_global-settings/global-settings', { pendingSkeleton: 'detail' }),
            ),
        ).toBe('detail');
    });

    // OSS-1514 — every detail page loaded into the same generic form skeleton
    it('shows the blocks of the layout that the route declares, in their columns', () => {
        const markup = render('/_authenticated/_facets/facets_/$id', {
            pendingSkeleton: {
                pageId: 'skeleton-spec-page',
                blocks: [
                    { column: 'side', blockId: 'privacy', content: 'list', rows: 1 },
                    { column: 'main', blockId: 'main-form' },
                    { column: 'main', blockId: 'facet-values', content: 'table' },
                ],
            },
        });

        expect(skeletonKind(markup)).toBe('detail');
        expect(markup.match(/data-slot="data-table"/g)).toHaveLength(1);
        const main = markup.indexOf('data-column="main"');
        const side = markup.indexOf('data-column="side"');
        expect(main).toBeGreaterThan(-1);
        expect(markup.indexOf('data-slot="data-table"')).toBeGreaterThan(main);
        expect(markup.indexOf('data-slot="data-table"')).toBeLessThan(side);
    });

    // OSS-1710 — the Product and Product Variant pages show their assets in the main-form card
    it('draws the assets field after the rows of a form with media', () => {
        const layout = (media: boolean): DetailPageSkeletonLayout => ({
            pageId: 'skeleton-spec-media-page',
            blocks: [{ column: 'main', blockId: 'main-form', editor: true, media }],
        });
        const withMedia = render('/_authenticated/_products/products_/$id', {
            pendingSkeleton: layout(true),
        });
        const withoutMedia = render('/_authenticated/_products/products_/$id', {
            pendingSkeleton: layout(false),
        });

        expect(withMedia.match(/data-slot="field-set"/g)).toHaveLength(1);
        expect(withMedia).toContain('size-34');
        expect(withMedia.lastIndexOf('data-slot="field"')).toBeLessThan(
            withMedia.indexOf('data-slot="field-set"'),
        );
        expect(withoutMedia).not.toContain('data-slot="field-set"');
    });

    // OSS-1717 — the zone page skeleton drew a 10-row, 5-column table, then the zone's table
    it('draws a table block with the columns, selection column and row count key it declares', () => {
        const rowCountKey = vi.fn((params: Record<string, string>) => `zone-countries:${params.id}`);
        pendingMatch.params = { id: '7' };
        const table = (withTable: boolean): DetailPageSkeletonLayout => ({
            pageId: 'skeleton-spec-table-page',
            blocks: [
                {
                    column: 'main',
                    blockId: 'countries',
                    content: 'table',
                    table: withTable
                        ? {
                              columns: [{}, { width: '8rem' }, { width: '8rem' }],
                              selectable: true,
                              rowCountKey,
                          }
                        : undefined,
                },
            ],
        });
        const own = render('/_authenticated/_zones/zones_/$id', { pendingSkeleton: table(true) });
        const generic = render('/_authenticated/_zones/zones_/$id', { pendingSkeleton: table(false) });

        // The selection column and three columns, against five generic ones.
        expect(own.match(/<th[\s>]/g)).toHaveLength(4);
        expect(own).toContain('data-slot="checkbox"');
        expect(own).toContain('Rows per page');
        expect(rowCountKey).toHaveBeenCalledWith({ id: '7' });
        // Nothing is remembered in a server render: one page of rows, as the table draws.
        expect(own.match(/<tbody[\s\S]*<\/tbody>/)?.[0].match(/<tr/g)).toHaveLength(10);
        expect(generic.match(/<th[\s>]/g)).toHaveLength(5);
        expect(generic).not.toContain('data-slot="checkbox"');
    });

    // OSS-1716 — the collection page skeleton drew lists where the page has switch fields and filters
    it('draws the switch fields, saved operations and empty form a block declares', () => {
        const layout = (declared: boolean): DetailPageSkeletonLayout => ({
            pageId: 'skeleton-spec-fields-page',
            blocks: declared
                ? [
                      { column: 'main', blockId: 'main-form', editor: true, media: true, empty: true },
                      {
                          column: 'main',
                          blockId: 'filters',
                          content: 'fields',
                          fields: [
                              { control: 'switch', descriptionLines: 2 },
                              { control: 'operations', rows: 3 },
                          ],
                      },
                  ]
                : [
                      { column: 'main', blockId: 'main-form', editor: true, media: true },
                      { column: 'main', blockId: 'filters', content: 'list', rows: 3 },
                  ],
        });
        const declared = render('/_authenticated/_collections/collections_/$id', {
            pendingSkeleton: layout(true),
        });
        const generic = render('/_authenticated/_collections/collections_/$id', {
            pendingSkeleton: layout(false),
        });

        // The editor at its least height and the add-asset tile, against the default editor and featured asset.
        expect(declared).toContain('h-29.25');
        expect(declared).toContain('size-16');
        expect(declared).not.toContain('size-34');
        expect(generic).toContain('h-28');
        expect(generic).toContain('size-34');
        // A switch with two description lines, and three operation rows with two separators.
        expect(declared.match(/rounded-full/g)).toHaveLength(1);
        expect(declared.match(/data-slot="field-description"/g)).toHaveLength(1);
        expect(declared.match(/flex h-lh items-center/g)).toHaveLength(2);
        expect(declared.match(/flex h-8\.5 items-center justify-between/g)).toHaveLength(3);
        expect(declared.match(/my-1\.5 border-t/g)).toHaveLength(2);
        expect(generic).not.toContain('data-slot="field-description"');
    });

    it('draws the extension blocks registered for the page as skeleton cards', () => {
        registerDashboardPageBlock({
            id: 'skeleton-spec-extension',
            title: 'Extension title',
            location: {
                pageId: 'skeleton-spec-extension-page',
                column: 'main',
                position: { blockId: 'main-form', order: 'after' },
            },
            component: () => <div>extension content</div>,
        });
        registerDashboardPageBlock({
            id: 'skeleton-spec-conditional',
            location: {
                pageId: 'skeleton-spec-extension-page',
                column: 'main',
                position: { blockId: 'main-form', order: 'after' },
            },
            component: () => <div>conditional content</div>,
            shouldRender: () => true,
        });

        const markup = render('/_authenticated/_facets/facets_/$id', {
            pendingSkeleton: {
                pageId: 'skeleton-spec-extension-page',
                blocks: [{ column: 'main', blockId: 'main-form' }],
            },
        });

        expect(markup).not.toContain('extension content');
        expect(markup).not.toContain('Extension title');
        expect(markup).not.toContain('conditional content');
        expect(markup.match(/data-slot="card"/g)).toHaveLength(2);
    });

    it('draws a custom fields card with one field per custom field of the entity', () => {
        const layout: DetailPageSkeletonLayout = {
            pageId: 'skeleton-spec-custom-fields-page',
            blocks: [{ column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'X' }],
        };
        testState.customFields = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
        const withFields = render('/_authenticated/_facets/facets_/$id', { pendingSkeleton: layout });
        testState.customFields = [];
        const withoutFields = render('/_authenticated/_facets/facets_/$id', { pendingSkeleton: layout });

        expect(withFields.match(/data-slot="card"/g)).toHaveLength(1);
        expect(withFields.match(/data-slot="field"/g)).toHaveLength(3);
        expect(withoutFields).not.toContain('data-slot="card"');
    });

    it('leaves out the card of locked Platform blocks', () => {
        const pageId = platformPromotionFixture.pageBlocks[0]?.pageId;
        testState.hidePromotion = false;
        const markup = render('/_authenticated/_facets/facets_/$id', {
            pendingSkeleton: { pageId, blocks: [{ column: 'main', blockId: 'main-form' }] },
        });
        testState.hidePromotion = true;

        expect(pageId).toBeDefined();
        expect(markup.match(/data-slot="card"/g)).toHaveLength(1);
    });

    it('shows a spinner for the app shell, the sign-in pages and the home page', () => {
        for (const routeId of ['/_authenticated', '/login', '__root__', '/_authenticated/']) {
            const markup = render(routeId);
            expect(skeletonKind(markup), routeId).toBeUndefined();
            expect(markup, routeId).toContain('role="status"');
        }
    });
});

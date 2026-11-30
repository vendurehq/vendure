import { Card } from '@/vdb/components/ui/card.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { Spinner } from '@/vdb/components/ui/spinner.js';
import { AUTHENTICATED_ROUTE_PREFIX } from '@/vdb/constants.js';
import {
    DEFAULT_DETAIL_SKELETON,
    DetailPageSkeletonBlocks,
    DetailPageSkeletonLayout,
} from '@/vdb/framework/page/detail-page-skeleton.js';
import { usePageActionsSlot } from '@/vdb/hooks/use-page-actions-slot.js';
import { Trans } from '@lingui/react/macro';
import { useMatch } from '@tanstack/react-router';
import React from 'react';
import { createPortal } from 'react-dom';

declare module '@tanstack/react-router' {
    interface StaticDataRouteOption {
        /**
         * The skeleton that shows while the route loads: `'list'`, `'detail'`, or
         * the blocks of a detail page in its own layout. Without it, a route whose
         * path has a param gets the detail skeleton, any other the list skeleton.
         */
        pendingSkeleton?: 'list' | 'detail' | DetailPageSkeletonLayout;
    }
}

const LIST_ROWS = 10;

/**
 * The page frame of `Page`: the same gap, with a skeleton action in the header
 * bar where the page actions go. The page title is not shown, so it has no
 * skeleton.
 */
function PageSkeleton({
    kind,
    actionWidth,
    children,
}: Readonly<{ kind: 'list' | 'detail'; actionWidth: string; children: React.ReactNode }>) {
    const pageActionsSlot = usePageActionsSlot();
    return (
        <div className="space-y-4" data-skeleton={kind}>
            <span className="sr-only" role="status">
                <Trans>Loading…</Trans>
            </span>
            {pageActionsSlot &&
                createPortal(
                    // As high as a button: 34px. Spaced from the toolbar items like the page actions.
                    <div className="flex shrink-0 items-center ps-0.5" aria-hidden="true">
                        <Skeleton className={`h-8.5 ${actionWidth}`} />
                    </div>,
                    pageActionsSlot,
                )}
            <div aria-hidden="true">{children}</div>
        </div>
    );
}

/**
 * The shape of a list page while its route loads: the
 * table card with its toolbar and rows.
 */
export function ListPageSkeleton() {
    return (
        <PageSkeleton kind="list" actionWidth="w-32">
            <Card className="gap-0 py-0">
                <div className="flex items-center justify-between gap-2 px-4 py-4">
                    <Skeleton className="h-6 w-12" />
                    <div className="flex items-center gap-2">
                        <Skeleton className="h-8 w-64 max-sm:hidden" />
                        <Skeleton className="h-8 w-20" />
                    </div>
                </div>
                {Array.from({ length: LIST_ROWS }, (_, index) => (
                    <div key={index} className="flex items-center gap-4 border-t px-4 py-4">
                        <Skeleton className="h-4 flex-1" />
                        <Skeleton className="h-4 flex-1" />
                        <Skeleton className="h-4 flex-1 max-sm:hidden" />
                        <Skeleton className="h-4 w-20" />
                    </div>
                ))}
            </Card>
        </PageSkeleton>
    );
}

/**
 * The shape of a detail page while its route loads: the
 * page's blocks in its columns. Without a layout, one form card and two side cards.
 */
export function DetailPageSkeleton({
    layout = DEFAULT_DETAIL_SKELETON,
}: Readonly<{ layout?: DetailPageSkeletonLayout }>) {
    return (
        <PageSkeleton kind="detail" actionWidth="w-20">
            <DetailPageSkeletonBlocks layout={layout} />
        </PageSkeleton>
    );
}

/**
 * The spinner for a pending route that is not a page of the app shell: the
 * shell itself and the sign-in pages.
 */
function RouteSpinner() {
    return (
        <div
            className="flex items-center justify-center w-full text-muted-foreground"
            style={{ minHeight: '60vh' }}
            role="status"
        >
            <Spinner />
            <span className="sr-only">
                <Trans>Loading…</Trans>
            </span>
        </div>
    );
}

/**
 * The pending component of every route. A page of the app shell gets the
 * skeleton of its `pendingSkeleton` static data, else the shape of a detail page
 * when its path has a param, else of a list page. The home page and the routes
 * outside the shell get a spinner.
 */
export function RoutePending() {
    const { routeId, staticData } = useMatch({ strict: false });
    if (
        !routeId.startsWith(`${AUTHENTICATED_ROUTE_PREFIX}/`) ||
        routeId === `${AUTHENTICATED_ROUTE_PREFIX}/`
    ) {
        return <RouteSpinner />;
    }
    const skeleton = staticData?.pendingSkeleton ?? (routeId.includes('/$') ? 'detail' : 'list');
    if (skeleton === 'list') {
        return <ListPageSkeleton />;
    }
    return <DetailPageSkeleton layout={skeleton === 'detail' ? undefined : skeleton} />;
}

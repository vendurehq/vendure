import {
    Breadcrumb,
    BreadcrumbEllipsis,
    BreadcrumbItem,
    BreadcrumbLink,
    BreadcrumbList,
    BreadcrumbMenu,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from '@/vdb/components/ui/breadcrumb.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import type { NavMenuItem, NavMenuSection } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { getNavMenuConfig } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { cn } from '@/vdb/lib/utils.js';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { createLink, Link, useRouter, useRouterState } from '@tanstack/react-router';
import * as React from 'react';
import { Fragment } from 'react';

import { headerGrid } from './header-grid.js';
import { useResolvedNavMenu } from './use-resolved-nav-menu.js';
import { useShopNavMenu } from './use-shop-nav-menu.js';

export interface BreadcrumbPair {
    label: string | React.ReactElement;
    path: string;
    /** The search params of the link, such as the Store which the linked page works in. */
    search?: Record<string, string>;
}

export type BreadcrumbShorthand = string | React.ReactElement;

export type PageBreadcrumb = BreadcrumbPair | BreadcrumbShorthand;

/**
 * @description
 * The breadcrumb trail shown while a detail route loads.
 *
 * @docsCategory extensions-api
 * @docsPage Routes
 */
export interface PendingBreadcrumb {
    /**
     * @description
     * Links whose labels are known before the loader resolves, in display order.
     */
    leading: BreadcrumbPair[];
    /**
     * @description
     * Number of placeholders for the remaining labels supplied by the loader.
     */
    entityCrumbs: number;
}

declare module '@tanstack/react-router' {
    interface StaticDataRouteOption {
        /** Breadcrumb trail to display while the route loader is pending. */
        pendingBreadcrumb?: PendingBreadcrumb;
    }
}

// A section title that names no page of its own never becomes the menu crumb.
// A pending crumb names an entity that has not loaded yet.
type Crumb = BreadcrumbPair & { isSectionTitle?: boolean; pending?: boolean };

type SectionCrumb = Crumb & {
    sectionId?: string;
    repeatsItem?: boolean;
    item?: BreadcrumbPair;
    /** The page named like the section, e.g. "Products" in the Products section. */
    mainPagePath?: string;
};

const getSectionItems = (section: NavMenuSection | NavMenuItem | undefined) =>
    section && 'items' in section ? (section.items ?? []) : [];

const isBaseRoute = (p: string) => p === '' || p === `/`;

const stripTrailingSlash = (p: string) => (p !== '/' && p.endsWith('/') ? p.slice(0, -1) : p);

/**
 * The link of a crumb. A router `Link` marks itself as the current page on each page below its
 * path, but only the last crumb is the current page.
 */
const CrumbLink = createLink(({ 'aria-current': _ariaCurrent, ...props }: React.ComponentProps<'a'>) => (
    <a {...props} />
));

/**
 * The crumb of a page whose loader has not finished, e.g. the entity name of a
 * detail page.
 */
function LoadingCrumb() {
    return (
        <>
            <Skeleton className="inline-block h-[0.8lh] w-24 align-middle" aria-hidden="true" />
            <span className="sr-only">
                <Trans>Loading…</Trans>
            </span>
        </>
    );
}

export function GeneratedBreadcrumbs() {
    const matches = useRouterState({ select: s => s.matches });
    const currentPath = useRouterState({ select: s => s.location.pathname });
    // The crumbs come from the loader of the page. Until the page of the location
    // has loaded, the matches are those of the previous page or have no loader data.
    const pageLoaded = useRouterState({
        select: s => {
            const page = s.matches.at(-1);
            return (
                !!page &&
                stripTrailingSlash(page.pathname) === stripTrailingSlash(s.location.pathname) &&
                (page.status !== 'pending' || page.loaderData !== undefined)
            );
        },
    });
    // The trail the route of the location names for itself while it loads. On a
    // navigation, the matches are still those of the previous page until it loads.
    const router = useRouter();
    const pendingBreadcrumb = React.useMemo(() => {
        const page = router.matchRoutes(currentPath).at(-1);
        // A new entity has nothing to load: its trail comes from the loader at once.
        return (page?.params as { id?: string } | undefined)?.id === NEW_ENTITY_PATH
            ? undefined
            : page?.staticData?.pendingBreadcrumb;
    }, [router, currentPath]);
    const { i18n } = useLingui();
    const navMenuConfig = getNavMenuConfig();
    const resolvedMenu = useResolvedNavMenu(navMenuConfig.sections);
    const shownMenu = useShopNavMenu(resolvedMenu);
    // The menu is open for the page it was opened on, so a navigation closes it.
    const [menuOpenPath, setMenuOpenPath] = React.useState<string>();

    const normalizeBreadcrumb = (breadcrumb: any, pathname: string): BreadcrumbPair[] => {
        if (typeof breadcrumb === 'string') {
            return [{ label: breadcrumb, path: pathname }];
        }
        if (React.isValidElement(breadcrumb)) {
            return [{ label: breadcrumb, path: pathname }];
        }
        if (typeof breadcrumb === 'function') {
            return [{ label: breadcrumb(), path: pathname }];
        }
        if (Array.isArray(breadcrumb)) {
            return breadcrumb.map((crumb: PageBreadcrumb) => {
                if (typeof crumb === 'string' || React.isValidElement(crumb)) {
                    return { label: crumb, path: pathname };
                }
                return { label: crumb.label, path: crumb.path, search: crumb.search };
            });
        }
        return [];
    };

    const rawCrumbs: BreadcrumbPair[] = React.useMemo(() => {
        return matches
            .filter(match => match.loaderData?.breadcrumb)
            .flatMap(({ pathname, loaderData }) => normalizeBreadcrumb(loaderData.breadcrumb, pathname));
    }, [matches]);

    const pageCrumbs: BreadcrumbPair[] = React.useMemo(
        () => rawCrumbs.filter(c => !isBaseRoute(c.path)),
        [rawCrumbs],
    );

    const normalizePath = (path: string): string => {
        return path.startsWith('/') ? path : `/${path}`;
    };

    const pathMatches = (cleanPath: string, rawUrl?: string): boolean => {
        if (!rawUrl) return false;
        const p = stripTrailingSlash(cleanPath);
        const u = stripTrailingSlash(rawUrl);
        return p === u || p.startsWith(`${u}/`);
    };

    // Nav-menu section titles are static translation keys (same convention as
    // nav-main.tsx); page-level breadcrumbs from loaders may be dynamic entity
    // names (product/collection/facet names) and must NOT be passed through
    // i18n.t() — the BreadcrumbLink render below renders `label` as-is.
    const translateSectionTitle = (title: string) => (title in i18n.messages ? i18n.t(title) : title);

    const checkSectionItems = (
        section: NavMenuSection | NavMenuItem,
        cleanPath: string,
    ): SectionCrumb | undefined => {
        if (!('items' in section) || !Array.isArray(section.items)) {
            return undefined;
        }

        for (const item of section.items) {
            if (!item?.url) continue;
            if (pathMatches(cleanPath, item.url)) {
                return {
                    label: translateSectionTitle(section.title),
                    path: item.url,
                    sectionId: section.id,
                    // A section named like its matched item ("Customers" > "Customers")
                    // would repeat the page's own crumb for the same path.
                    repeatsItem: section.title === item.title,
                    isSectionTitle: section.title !== item.title,
                    item: { label: translateSectionTitle(item.title), path: item.url },
                    mainPagePath: section.items.find(i => i.title === section.title)?.url,
                };
            }
        }
        return undefined;
    };

    const checkDirectSection = (
        section: NavMenuSection | NavMenuItem,
        cleanPath: string,
    ): BreadcrumbPair | undefined => {
        if ('url' in section && section.url && pathMatches(cleanPath, section.url)) {
            return { label: translateSectionTitle(section.title), path: section.url };
        }
        return undefined;
    };

    const findSectionCrumb = (path: string): SectionCrumb | undefined => {
        const cleanPath = normalizePath(path);
        const sections: Array<NavMenuSection | NavMenuItem> = navMenuConfig?.sections ?? [];
        if (sections.length === 0) return undefined;

        for (const section of sections) {
            const result = checkSectionItems(section, cleanPath) || checkDirectSection(section, cleanPath);
            if (result) {
                return result;
            }
        }
        return undefined;
    };

    const sectionCrumb = React.useMemo(() => findSectionCrumb(currentPath), [currentPath, navMenuConfig]);
    // The page may sit below another page of its section: a variant's trail goes
    // through its product, so "Products" is already there.
    const withSectionCrumb = (crumbs: Crumb[]): Crumb[] => {
        const repeatsPageCrumb = crumbs.some(crumb => crumb.path === sectionCrumb?.mainPagePath);
        const arr = sectionCrumb && !repeatsPageCrumb ? [sectionCrumb, ...crumbs] : crumbs;
        return arr.filter(
            (c, i, self) => self.findIndex(x => x.path === c.path && x.label === c.label) === i,
        );
    };
    const breadcrumbs: Crumb[] = React.useMemo(() => {
        if (!pageLoaded && pendingBreadcrumb) {
            // OSS-1725: the route names its trail, so the row has its final shape
            // while the entity loads.
            return withSectionCrumb([
                ...pendingBreadcrumb.leading,
                ...Array.from({ length: pendingBreadcrumb.entityCrumbs }, (_, i) => ({
                    label: <LoadingCrumb />,
                    path: `${currentPath}#pending-${i}`,
                    pending: true,
                })),
            ]);
        }
        if (!pageLoaded) {
            // The crumbs of the nav menu item at once, and a placeholder for the
            // crumb that the loader of a page below that item adds.
            const crumbs: Crumb[] = [];
            if (sectionCrumb && !(sectionCrumb.repeatsItem && sectionCrumb.item)) {
                crumbs.push(sectionCrumb);
            }
            if (sectionCrumb?.item) {
                crumbs.push(sectionCrumb.item);
            }
            const menuPath = sectionCrumb?.item?.path ?? sectionCrumb?.path;
            if (
                !menuPath ||
                stripTrailingSlash(menuPath) !== stripTrailingSlash(normalizePath(currentPath))
            ) {
                crumbs.push({ label: <LoadingCrumb />, path: currentPath, pending: true });
            }
            return crumbs;
        }
        return withSectionCrumb(pageCrumbs);
    }, [pageLoaded, pendingBreadcrumb, sectionCrumb, pageCrumbs, currentPath]);
    // The first crumb that is a page of the section switches between its pages.
    const isMenuSection = (section: NavMenuSection | NavMenuItem) => section.id === sectionCrumb?.sectionId;
    const menuSection = resolvedMenu.find(isMenuSection);
    // The pages that the sidebar lists. The current page is one of them, also when the sidebar leaves
    // it out.
    const sidebarPages = getSectionItems(shownMenu.find(isMenuSection));
    const menuPages = getSectionItems(menuSection).flatMap(
        page =>
            sidebarPages.find(({ id }) => id === page.id) ?? (pathMatches(currentPath, page.url) ? page : []),
    );
    const pageOfCrumb = ({ path, isSectionTitle }: Crumb) =>
        isSectionTitle
            ? undefined
            : menuPages.find(page => stripTrailingSlash(page.url) === stripTrailingSlash(path));
    const menuIndex = menuPages.length > 1 ? breadcrumbs.findIndex(crumb => pageOfCrumb(crumb)) : -1;
    const menuPage = menuIndex === -1 ? undefined : pageOfCrumb(breadcrumbs[menuIndex]);
    const last = breadcrumbs.length - 1;
    // A wide header centers the page title, outside the trail. A menu and an only crumb stay in
    // the trail.
    const title = last > 0 && menuIndex !== last ? breadcrumbs[last] : undefined;
    const trail = title ? breadcrumbs.slice(0, last) : breadcrumbs;
    // Below 768px only the parent and the current page fit next to the sidebar
    // toggle. The crumbs before them collapse into the ellipsis.
    const collapsesBelowMd = (index: number) => index < last - 1;
    return (
        // The gap and the text size are those of `BreadcrumbList`: the title is outside the list,
        // and `BreadcrumbPage` sets neither.
        <Breadcrumb className={cn('flex min-w-0 items-center gap-1.5 text-sm sm:gap-2.5', headerGrid.group)}>
            <BreadcrumbList
                className={cn(
                    'min-w-0 flex-nowrap',
                    headerGrid.trail,
                    // Only nav menu crumbs, which keep their width
                    menuIndex !== -1 && menuIndex === last - 1 && 'md:shrink-0',
                )}
            >
                {last > 1 && (
                    <>
                        <BreadcrumbItem className="md:hidden">
                            <BreadcrumbEllipsis />
                        </BreadcrumbItem>
                        <BreadcrumbSeparator className="md:hidden rtl:[&>svg]:rotate-180" />
                    </>
                )}
                {trail.map(({ label, path, search, pending }, index) => {
                    const isMenu = index === menuIndex;
                    return (
                        // The menu stays mounted from page to page, so a pick swaps its label.
                        <Fragment key={isMenu ? 'menu' : `${path}-${index}`}>
                            <BreadcrumbItem
                                // OSS-1706: here because `BreadcrumbMenu` does not forward it.
                                aria-current={isMenu && index === last ? 'page' : undefined}
                                className={cn(
                                    // The nav menu crumbs are short and keep their width. The
                                    // entities after them and the parent shorten.
                                    index > menuIndex || index >= last - 1 ? 'min-w-0' : 'shrink-0',
                                    // The label of the menu does not count in the minimum width of the list.
                                    isMenu && 'md:min-w-max',
                                    collapsesBelowMd(index) && 'max-md:hidden',
                                )}
                            >
                                {isMenu && menuSection && menuPage ? (
                                    <BreadcrumbMenu
                                        label={translateSectionTitle(menuSection.title)}
                                        value={menuPage.id}
                                        options={menuPages.map(page => ({
                                            value: page.id,
                                            label: translateSectionTitle(page.title),
                                            render: <Link to={page.url} />,
                                        }))}
                                        open={menuOpenPath === currentPath}
                                        onOpenChange={open => setMenuOpenPath(open ? currentPath : undefined)}
                                    />
                                ) : index === last ? (
                                    <BreadcrumbPage className="truncate">{label}</BreadcrumbPage>
                                ) : pending ? (
                                    // Not a link until the entity, and so its path, is known.
                                    <BreadcrumbLink className="truncate" render={<span />}>
                                        {label}
                                    </BreadcrumbLink>
                                ) : (
                                    <BreadcrumbLink
                                        className="truncate"
                                        render={<CrumbLink to={path} search={search ?? {}} />}
                                    >
                                        {label}
                                    </BreadcrumbLink>
                                )}
                            </BreadcrumbItem>
                            {index < last && (
                                <BreadcrumbSeparator
                                    className={cn(
                                        'rtl:[&>svg]:rotate-180',
                                        collapsesBelowMd(index) && 'max-md:hidden',
                                        // It leads to the title, which is not in the trail.
                                        index === last - 1 && title && headerGrid.titleSeparator,
                                    )}
                                />
                            )}
                        </Fragment>
                    );
                })}
            </BreadcrumbList>
            {title && (
                <BreadcrumbPage
                    // The name replaces its placeholder. A centered element that changed its width
                    // would move instead.
                    key={title.pending ? 'pending' : 'loaded'}
                    className={cn('min-w-0 truncate', headerGrid.title)}
                >
                    {title.label}
                </BreadcrumbPage>
            )}
        </Breadcrumb>
    );
}

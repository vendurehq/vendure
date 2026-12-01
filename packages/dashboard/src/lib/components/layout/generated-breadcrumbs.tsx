import { LockedNavIcon } from '@/vdb/components/platform-promotion/platform-promo.js';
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
import { getLockedCapability } from '@/vdb/framework/platform-promotion/locked-capabilities.js';
import { getLockedNavItemCapability } from '@/vdb/framework/platform-promotion/register-locked-navigation.js';
import { usePlatformPromotion } from '@/vdb/hooks/use-platform-promotion.js';
import { cn } from '@/vdb/lib/utils.js';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import * as React from 'react';
import { Fragment } from 'react';
import { useResolvedNavMenu } from './use-resolved-nav-menu.js';

export interface BreadcrumbPair {
    label: string | React.ReactElement;
    path: string;
}

export type BreadcrumbShorthand = string | React.ReactElement;

export type PageBreadcrumb = BreadcrumbPair | BreadcrumbShorthand;

/**
 * @description
 * The trail of a detail page before its entity has loaded: the crumbs that do not
 * need the entity, and how many crumbs after them name the entity (drawn as
 * placeholders). With it, the trail has its final shape at once.
 *
 * @internal
 */
export interface PendingBreadcrumb {
    leading: BreadcrumbPair[];
    entityCrumbs: number;
}

declare module '@tanstack/react-router' {
    interface StaticDataRouteOption {
        /**
         * @internal
         * Only file routes can set it. It becomes public, and is passed through for
         * extension routes, with OSS-1733.
         */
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

const isBaseRoute = (p: string) => p === '' || p === `/`;

const stripTrailingSlash = (p: string) => (p !== '/' && p.endsWith('/') ? p.slice(0, -1) : p);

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

/** The lock of a locked Platform page, as in the sidebar. */
function LockedPageIcon({ item }: Readonly<{ item: NavMenuItem }>) {
    const state = usePlatformPromotion();
    const capability = getLockedNavItemCapability(item);
    const promotion = capability ? getLockedCapability(state, capability) : undefined;
    return promotion ? <LockedNavIcon promotion={promotion} /> : null;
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
        const { foundRoute, routeParams } = router.getMatchedRoutes(currentPath);
        // A new entity has nothing to load: its trail comes from the loader at once.
        return routeParams.id === NEW_ENTITY_PATH
            ? undefined
            : foundRoute?.options.staticData?.pendingBreadcrumb;
    }, [router, currentPath]);
    const { i18n } = useLingui();
    const navMenuConfig = getNavMenuConfig();
    const resolvedMenu = useResolvedNavMenu(navMenuConfig.sections);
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
                return { label: crumb.label, path: crumb.path };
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
                crumbs.push({ label: <LoadingCrumb />, path: currentPath });
            }
            return crumbs;
        }
        return withSectionCrumb(pageCrumbs);
    }, [pageLoaded, pendingBreadcrumb, sectionCrumb, pageCrumbs, currentPath]);
    // The first crumb that is a page of the section switches between its pages.
    const menuSection = resolvedMenu.find(section => section.id === sectionCrumb?.sectionId);
    const menuPages = menuSection && 'items' in menuSection ? (menuSection.items ?? []) : [];
    const pageOfCrumb = ({ path, isSectionTitle }: Crumb) =>
        isSectionTitle
            ? undefined
            : menuPages.find(page => stripTrailingSlash(page.url) === stripTrailingSlash(path));
    const menuIndex = menuPages.length > 1 ? breadcrumbs.findIndex(crumb => pageOfCrumb(crumb)) : -1;
    const menuPage = menuIndex === -1 ? undefined : pageOfCrumb(breadcrumbs[menuIndex]);
    const last = breadcrumbs.length - 1;
    // OSS-1730: the menu is set larger as the current page. Its label takes a new width one frame
    // late, or eases to it, so the crumbs after it would slide. A navigation that changes the size
    // mounts the menu again, so it measures before the first paint. A pick from the menu keeps
    // it: the menu closes and gives the focus back to its button. Remove this when OSS-1732 is
    // fixed in the design system.
    const menuIsLast = menuIndex !== -1 && menuIndex === last;
    const [menuMount, setMenuMount] = React.useState({ isLast: menuIsLast, count: 0 });
    if (menuMount.isLast !== menuIsLast) {
        setMenuMount({
            isLast: menuIsLast,
            count: menuOpenPath === undefined ? menuMount.count + 1 : menuMount.count,
        });
    }
    // Below 768px only the parent and the current page fit next to the sidebar
    // toggle. The crumbs before them collapse into the ellipsis.
    const collapsesBelowMd = (index: number) => index < last - 1;
    return (
        <Breadcrumb className="min-w-0">
            {/* The current page is set larger than the links, so the crumbs align on their
            text baseline rather than on their centers. */}
            <BreadcrumbList className="flex-nowrap items-baseline">
                {last > 1 && (
                    <>
                        {/* The ellipsis is an icon without a text baseline. */}
                        <BreadcrumbItem className="self-center md:hidden">
                            <BreadcrumbEllipsis />
                        </BreadcrumbItem>
                        <BreadcrumbSeparator className="md:hidden" />
                    </>
                )}
                {breadcrumbs.map(({ label, path, pending }, index) => {
                    const isMenu = index === menuIndex;
                    return (
                        // The menu stays mounted from page to page, so a pick swaps its label.
                        <Fragment key={isMenu ? `menu-${menuMount.count}` : `${path}-${index}`}>
                            <BreadcrumbItem
                                // OSS-1706: here because `BreadcrumbMenu` does not forward it.
                                aria-current={isMenu && index === last ? 'page' : undefined}
                                className={cn(
                                    index === last ? 'min-w-0' : 'shrink-0',
                                    // Below 768px the parent shortens too, so that it
                                    // does not push the current page out of the header.
                                    index === last - 1 && 'max-md:min-w-0 max-md:shrink',
                                    collapsesBelowMd(index) && 'max-md:hidden',
                                )}
                            >
                                {isMenu && menuSection && menuPage ? (
                                    <BreadcrumbMenu
                                        label={translateSectionTitle(menuSection.title)}
                                        value={menuPage.id}
                                        // OSS-1706: without it the first label slot of the menu is
                                        // empty, and the crumb loses its text baseline.
                                        placeholder={translateSectionTitle(menuPage.title)}
                                        options={menuPages.map(page => ({
                                            value: page.id,
                                            label: translateSectionTitle(page.title),
                                            render: <Link to={page.url} />,
                                            detail: getLockedNavItemCapability(page) ? (
                                                <LockedPageIcon item={page} />
                                            ) : undefined,
                                        }))}
                                        open={menuOpenPath === currentPath}
                                        onOpenChange={open => setMenuOpenPath(open ? currentPath : undefined)}
                                        // OSS-1706: one line height in both sizes. The design-system
                                        // label sets its own height and does not shrink it again.
                                        className={cn(index === last && 'text-base', 'leading-6')}
                                    />
                                ) : index === last ? (
                                    <BreadcrumbPage className="truncate text-base font-semibold">
                                        {label}
                                    </BreadcrumbPage>
                                ) : pending ? (
                                    // Not a link until the entity, and so its path, is known.
                                    <BreadcrumbLink className="max-md:truncate" render={<span />}>
                                        {label}
                                    </BreadcrumbLink>
                                ) : (
                                    <BreadcrumbLink className="max-md:truncate" render={<Link to={path} />}>
                                        {label}
                                    </BreadcrumbLink>
                                )}
                            </BreadcrumbItem>
                            {index < last && (
                                <BreadcrumbSeparator
                                    className={cn(collapsesBelowMd(index) && 'max-md:hidden')}
                                />
                            )}
                        </Fragment>
                    );
                })}
            </BreadcrumbList>
        </Breadcrumb>
    );
}

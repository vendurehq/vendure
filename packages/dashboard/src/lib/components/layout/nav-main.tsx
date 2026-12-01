import { LockedNavIcon } from '@/vdb/components/platform-promotion/platform-promo.js';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/vdb/components/ui/collapsible.js';
import { Kbd } from '@/vdb/components/ui/kbd.js';
import {
    SidebarGroup,
    SidebarGroupLabel,
    SidebarMenu,
    SidebarMenuAction,
    SidebarMenuButton,
    SidebarMenuFlyout,
    SidebarMenuFlyoutContent,
    SidebarMenuFlyoutItem,
    SidebarMenuFlyoutTrigger,
    SidebarMenuItem,
    SidebarMenuSub,
    SidebarMenuSubButton,
    SidebarMenuSubItem,
    useSidebar,
} from '@/vdb/components/ui/sidebar.js';
import { NavMenuItem, NavMenuSection } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { getLockedCapability } from '@/vdb/framework/platform-promotion/locked-capabilities.js';
import { getLockedNavItemCapability } from '@/vdb/framework/platform-promotion/register-locked-navigation.js';
import { useOpenCommandPalette } from '@/vdb/hooks/use-open-command-palette.js';
import { usePlatformPromotion } from '@/vdb/hooks/use-platform-promotion.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { ChevronRight, SearchIcon } from 'lucide-react';
import * as React from 'react';
import { CommandPaletteTrigger } from './command-palette.js';
import { NavItemWrapper } from './nav-item-wrapper.js';
import { getNavSectionLink } from './nav-section-link.js';
import { buildShortcutMap, isEditableTarget } from './navigation-shortcuts.js';
import { useResolvedNavMenu } from './use-resolved-nav-menu.js';

/**
 * Escapes special regex characters in a string to be used as a literal pattern
 */
function escapeRegexChars(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The lock icon of a locked Platform nav item, or nothing for other items. */
function LockedNavLabel({ item }: Readonly<{ item: NavMenuItem }>) {
    const state = usePlatformPromotion();
    const capability = getLockedNavItemCapability(item);
    const promotion = capability ? getLockedCapability(state, capability) : undefined;
    return promotion ? <LockedNavIcon promotion={promotion} /> : null;
}

const HOVER_OPEN_DELAY = 150;

function ShortcutBadge({ shortcut }: { shortcut?: string }) {
    return shortcut ? <Kbd className="ms-auto">{shortcut.toUpperCase()}</Kbd> : null;
}

// The palette opens with either key, whatever the platform.
const SEARCH_KEY_SHORTCUTS = 'Meta+K Control+K';

/**
 * The entry above the nav items which opens the command palette: a search field, or an
 * icon button in the collapsed sidebar. It renders nothing outside a
 * `CommandPaletteProvider`.
 */
function NavSearch({ collapsed }: Readonly<{ collapsed: boolean }>) {
    const openPalette = useOpenCommandPalette();
    const { t } = useLingui();
    if (!openPalette) {
        return null;
    }
    const label = t`Search`;
    return (
        <SidebarGroup>
            {collapsed ? (
                <SidebarMenu>
                    <SidebarMenuItem>
                        <SidebarMenuButton
                            tooltip={label}
                            onClick={openPalette}
                            aria-keyshortcuts={SEARCH_KEY_SHORTCUTS}
                        >
                            <SearchIcon />
                            <span>{label}</span>
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                </SidebarMenu>
            ) : (
                // As high as the icon button, so the items below stay in place when the
                // sidebar collapses.
                <div className="flex h-8 items-center">
                    <CommandPaletteTrigger
                        className="w-full"
                        collapse="never"
                        aria-keyshortcuts={SEARCH_KEY_SHORTCUTS}
                    />
                </div>
            )}
        </SidebarGroup>
    );
}

function CollapsedSectionMenu({
    item,
    link,
    items,
    active,
    hasActiveChild,
    onNavigate,
    isPathActive,
}: Readonly<{
    item: NavMenuSection;
    link: NavMenuItem | undefined;
    items: NavMenuItem[];
    active: boolean;
    hasActiveChild: boolean;
    onNavigate: () => void;
    isPathActive: (url: string) => boolean;
}>) {
    const { i18n } = useLingui();
    return (
        <SidebarMenuFlyout>
            <SidebarMenuFlyoutTrigger
                delay={HOVER_OPEN_DELAY}
                render={link ? <Link to={link.url} onClick={onNavigate} /> : undefined}
                active={active}
                hasActiveChild={hasActiveChild}
            >
                {item.icon && <item.icon />}
                <span>{i18n.t(item.title)}</span>
            </SidebarMenuFlyoutTrigger>
            <SidebarMenuFlyoutContent
                label={<span data-testid="sidebar-hover-title">{i18n.t(item.title)}</span>}
            >
                {items.map(subItem => (
                    <NavItemWrapper
                        key={subItem.id}
                        locationId={subItem.id}
                        order={subItem.order}
                        parentLocationId={item.id}
                    >
                        <SidebarMenuFlyoutItem
                            render={<Link to={subItem.url} />}
                            active={isPathActive(subItem.url)}
                        >
                            <span className="min-w-0 flex-1 truncate">{i18n.t(subItem.title)}</span>
                            <LockedNavLabel item={subItem} />
                        </SidebarMenuFlyoutItem>
                    </NavItemWrapper>
                ))}
            </SidebarMenuFlyoutContent>
        </SidebarMenuFlyout>
    );
}

export function NavMain({ items: allItems }: Readonly<{ items: Array<NavMenuSection | NavMenuItem> }>) {
    const router = useRouter();
    const resolved = useResolvedNavMenu(allItems);
    const routerState = useRouterState();
    const { t, i18n } = useLingui();
    const { state: sidebarState, isMobile, setOpenMobile, open, setOpen } = useSidebar();
    const isCollapsed = sidebarState === 'collapsed' && !isMobile;
    const currentPath = routerState.location.pathname;
    const basePath = router.basepath || '';

    // Helper to check if a path is active
    const isPathActive = React.useCallback(
        (itemUrl: string) => {
            // Remove basepath prefix from current path for comparison
            const normalizedCurrentPath = basePath
                ? currentPath.replace(new RegExp(`^${escapeRegexChars(basePath)}`), '')
                : currentPath;

            // Ensure normalized path starts with /
            const cleanPath = normalizedCurrentPath.startsWith('/')
                ? normalizedCurrentPath
                : `/${normalizedCurrentPath}`;

            // Special handling for root path
            if (itemUrl === '/') {
                return cleanPath === '/' || cleanPath === '';
            }

            // For other paths, check exact match or prefix match
            return cleanPath === itemUrl || cleanPath.startsWith(`${itemUrl}/`);
        },
        [currentPath, basePath],
    );

    // Helper to find sections containing active routes
    const findActiveSections = React.useCallback(
        (sections: Array<NavMenuSection | NavMenuItem>) => {
            const activeTopSections = new Set<string>();
            let activeBottomSection: string | null = null;

            for (const section of sections) {
                if ('items' in section && section.items) {
                    const hasActiveItem = section.items.some(item => isPathActive(item.url));
                    if (hasActiveItem) {
                        if (section.placement === 'top') {
                            activeTopSections.add(section.id);
                        } else if (section.placement === 'bottom' && !activeBottomSection) {
                            activeBottomSection = section.id;
                        }
                    }
                }
            }

            return { activeTopSections, activeBottomSection };
        },
        [isPathActive],
    );

    // Initialize state with active sections on mount
    const [openBottomSectionId, setOpenBottomSectionId] = React.useState<string | null>(() => {
        const { activeBottomSection } = findActiveSections(resolved);
        return activeBottomSection;
    });

    const [openTopSectionIds, setOpenTopSectionIds] = React.useState<Set<string>>(() => {
        const { activeTopSections } = findActiveSections(resolved);
        return activeTopSections;
    });

    const topSections = React.useMemo(() => resolved.filter(s => s.placement === 'top'), [resolved]);
    const bottomSections = React.useMemo(() => resolved.filter(s => s.placement === 'bottom'), [resolved]);

    const shortcutMap = React.useMemo(
        () => buildShortcutMap([...topSections, ...bottomSections]),
        [topSections, bottomSections],
    );
    const [navigationChordActive, setNavigationChordActive] = React.useState(false);
    const navigationChordActiveRef = React.useRef(false);
    const previousSidebarOpenRef = React.useRef(open);
    const previousTopSectionsRef = React.useRef<Set<string>>(new Set());
    const previousBottomSectionRef = React.useRef<string | null>(null);

    const cancelNavigationChord = React.useCallback(() => {
        navigationChordActiveRef.current = false;
        setNavigationChordActive(false);
        setOpen(previousSidebarOpenRef.current);
        setOpenTopSectionIds(previousTopSectionsRef.current);
        setOpenBottomSectionId(previousBottomSectionRef.current);
    }, [setOpen]);

    const startNavigationChord = React.useCallback(() => {
        previousSidebarOpenRef.current = open;
        previousTopSectionsRef.current = new Set(openTopSectionIds);
        previousBottomSectionRef.current = openBottomSectionId;
        navigationChordActiveRef.current = true;
        setNavigationChordActive(true);
        setOpen(true);

        const shortcutSections = [...topSections, ...bottomSections].filter(
            (item): item is NavMenuSection =>
                'items' in item &&
                item.items?.some(child => shortcutMap.get(child.shortcut ?? '') === child) === true,
        );
        setOpenTopSectionIds(
            new Set(shortcutSections.filter(item => item.placement === 'top').map(item => item.id)),
        );
        // Keep the less frequently used administration navigation out of the way while
        // showing keytips. Its previous state is restored when the chord is cancelled.
        setOpenBottomSectionId(null);
    }, [bottomSections, open, openBottomSectionId, openTopSectionIds, setOpen, shortcutMap, topSections]);

    React.useEffect(() => {
        if (isMobile) {
            return;
        }
        const onKeyDown = (event: KeyboardEvent) => {
            if (
                event.defaultPrevented ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                isEditableTarget(event.target) ||
                // The command palette has its own keys; a G pressed in it starts no chord.
                (event.target instanceof Element && event.target.closest('[data-command-palette]'))
            ) {
                return;
            }
            const key = event.key.toLowerCase();
            if (key === 'g') {
                event.preventDefault();
                if (!navigationChordActiveRef.current && !event.repeat) {
                    startNavigationChord();
                }
                return;
            }
            if (!navigationChordActiveRef.current) {
                return;
            }
            if (key === 'escape') {
                event.preventDefault();
                cancelNavigationChord();
                return;
            }
            const destination = shortcutMap.get(key);
            if (destination) {
                event.preventDefault();
                cancelNavigationChord();
                router.navigate({ to: destination.url });
            }
        };
        const onKeyUp = (event: KeyboardEvent) => {
            if (event.key.toLowerCase() === 'g' && navigationChordActiveRef.current) {
                event.preventDefault();
                cancelNavigationChord();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('keyup', onKeyUp);
        const onBlur = () => navigationChordActiveRef.current && cancelNavigationChord();
        window.addEventListener('blur', onBlur);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('keyup', onKeyUp);
            window.removeEventListener('blur', onBlur);
        };
    }, [cancelNavigationChord, isMobile, router, shortcutMap, startNavigationChord]);

    // Handle top section open/close (only one section open at a time)
    const handleTopSectionToggle = (sectionId: string, isOpen: boolean) => {
        if (isOpen) {
            // When opening a section, close all others
            setOpenTopSectionIds(new Set([sectionId]));
        } else {
            // When closing a section, remove it from the set
            setOpenTopSectionIds(new Set());
        }
    };

    // Handle bottom section open/close
    const handleBottomSectionToggle = (sectionId: string, isOpen: boolean) => {
        if (isOpen) {
            setOpenBottomSectionId(sectionId);
        } else if (openBottomSectionId === sectionId) {
            setOpenBottomSectionId(null);
        }
    };

    // Update open sections when the route changes, and when `resolved` gains the entries
    // withheld while the user context loaded. useLayoutEffect, not useEffect: the entry
    // holding the active route can arrive after mount, so the state initializers above
    // cannot know the active section, and correcting it after paint would flash every
    // section collapsed for one frame.
    React.useLayoutEffect(() => {
        const { activeTopSections, activeBottomSection } = findActiveSections(resolved);

        // Replace open sections with only the active one. Return the previous Set when
        // the contents match so React bails out of the re-render: this effect is keyed
        // on `resolved`, and an unconditional fresh Set would turn any future
        // destabilisation of `ctx` from wasted work into an infinite render loop.
        setOpenTopSectionIds(prev => {
            if (prev.size === activeTopSections.size && [...activeTopSections].every(id => prev.has(id))) {
                return prev;
            }
            return activeTopSections;
        });

        if (activeBottomSection) {
            setOpenBottomSectionId(activeBottomSection);
        }
    }, [currentPath, resolved, findActiveSections]);

    // Close mobile sidebar on route change
    const prevPathRef = React.useRef(currentPath);
    React.useEffect(() => {
        if (prevPathRef.current !== currentPath && isMobile) {
            setOpenMobile(false);
        }
        prevPathRef.current = currentPath;
    }, [currentPath, isMobile, setOpenMobile]);

    const renderSection = (
        item: NavMenuSection | NavMenuItem,
        isOpen: boolean,
        onToggle: (id: string, isOpen: boolean) => void,
    ) => {
        if ('url' in item) {
            return (
                <NavItemWrapper key={item.id} locationId={item.id} order={item.order} offset={true}>
                    <SidebarMenuItem>
                        <SidebarMenuButton
                            tooltip={i18n.t(item.title)}
                            render={<Link to={item.url} />}
                            active={isPathActive(item.url)}
                        >
                            {item.icon && <item.icon />}
                            <span>{i18n.t(item.title)}</span>
                            {navigationChordActive ? <ShortcutBadge shortcut={item.shortcut} /> : null}
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                </NavItemWrapper>
            );
        }

        const shape = getNavSectionLink(item);

        // A section with one item is drawn as that item: a plain link, no chevron.
        if (shape.kind === 'link') {
            const link = shape.item;
            const Icon = item.icon ?? link.icon;
            return (
                <NavItemWrapper key={item.id} locationId={item.id} order={item.order} offset={true}>
                    <NavItemWrapper locationId={link.id} order={link.order} parentLocationId={item.id}>
                        <SidebarMenuItem>
                            <SidebarMenuButton
                                tooltip={i18n.t(shape.title)}
                                render={<Link to={link.url} />}
                                active={isPathActive(link.url)}
                            >
                                {Icon && <Icon />}
                                <span>{i18n.t(shape.title)}</span>
                                <LockedNavLabel item={link} />
                                {navigationChordActive ? <ShortcutBadge shortcut={link.shortcut} /> : null}
                            </SidebarMenuButton>
                        </SidebarMenuItem>
                    </NavItemWrapper>
                </NavItemWrapper>
            );
        }

        const { link, children } = shape;
        // The link is the section's own page when it is not also listed as a child.
        const linkIsSectionPage = !!link && !children.includes(link);
        const active = linkIsSectionPage && isPathActive(link.url);
        const hasActiveChild = children.some(subItem => isPathActive(subItem.url));
        // Following the title link opens the group, also when the chevron closed it on
        // the current page (no route change to open it then).
        const openSection = () => onToggle(item.id, true);

        if (isCollapsed) {
            return (
                <NavItemWrapper key={item.id} locationId={item.id} order={item.order} offset={true}>
                    <SidebarMenuItem>
                        <CollapsedSectionMenu
                            item={item}
                            link={link}
                            items={children}
                            active={active}
                            hasActiveChild={hasActiveChild}
                            onNavigate={openSection}
                            isPathActive={isPathActive}
                        />
                    </SidebarMenuItem>
                </NavItemWrapper>
            );
        }

        const title = i18n.t(item.title);
        const chevronClassName =
            'transition-[rotate] duration-slow ease-height motion-reduce:transition-none rtl:rotate-180 group-data-open/collapsible:rotate-90';

        return (
            <NavItemWrapper key={item.id} locationId={item.id} order={item.order} offset={true}>
                {/* The Collapsible renders as the menu item, so the `li` stays a direct child of the `ul`. */}
                <Collapsible
                    open={isOpen}
                    onOpenChange={open => onToggle(item.id, open)}
                    className="group/collapsible"
                    render={<SidebarMenuItem />}
                >
                    {link ? (
                        <>
                            <SidebarMenuButton
                                tooltip={title}
                                render={<Link to={link.url} onClick={openSection} />}
                                active={active}
                                hasActiveChild={hasActiveChild}
                            >
                                {item.icon && <item.icon />}
                                <span>{title}</span>
                                {navigationChordActive && linkIsSectionPage ? (
                                    <ShortcutBadge shortcut={link.shortcut} />
                                ) : null}
                            </SidebarMenuButton>
                            <CollapsibleTrigger
                                render={<SidebarMenuAction aria-label={t`Show ${title} pages`} />}
                            >
                                <ChevronRight className={chevronClassName} />
                            </CollapsibleTrigger>
                        </>
                    ) : (
                        <CollapsibleTrigger
                            render={<SidebarMenuButton tooltip={title} hasActiveChild={hasActiveChild} />}
                        >
                            {item.icon && <item.icon />}
                            <span>{title}</span>
                            <ChevronRight className={`ms-auto ${chevronClassName}`} />
                        </CollapsibleTrigger>
                    )}
                    <CollapsibleContent>
                        <SidebarMenuSub>
                            {children.map(subItem => (
                                <NavItemWrapper
                                    key={subItem.id}
                                    locationId={subItem.id}
                                    order={subItem.order}
                                    parentLocationId={item.id}
                                >
                                    <SidebarMenuSubItem>
                                        <SidebarMenuSubButton
                                            render={<Link to={subItem.url} />}
                                            active={isPathActive(subItem.url)}
                                        >
                                            <span className="min-w-0 flex-1 truncate">
                                                {i18n.t(subItem.title)}
                                            </span>
                                            <LockedNavLabel item={subItem} />
                                            {navigationChordActive ? (
                                                <ShortcutBadge shortcut={subItem.shortcut} />
                                            ) : null}
                                        </SidebarMenuSubButton>
                                    </SidebarMenuSubItem>
                                </NavItemWrapper>
                            ))}
                        </SidebarMenuSub>
                    </CollapsibleContent>
                </Collapsible>
            </NavItemWrapper>
        );
    };

    return (
        <>
            <span className="sr-only" aria-live="polite">
                {navigationChordActive ? 'Navigation shortcuts available. Press a highlighted key.' : ''}
            </span>
            <NavSearch collapsed={isCollapsed} />

            {/* Top sections */}
            <SidebarGroup>
                <SidebarMenu>
                    {topSections.map(item =>
                        renderSection(item, openTopSectionIds.has(item.id), handleTopSectionToggle),
                    )}
                </SidebarMenu>
            </SidebarGroup>

            {/* Bottom sections - will be pushed to the bottom by CSS */}
            {bottomSections.length ? (
                <SidebarGroup className="mt-auto">
                    <SidebarGroupLabel>
                        <Trans>Administration</Trans>
                    </SidebarGroupLabel>
                    <SidebarMenu>
                        {bottomSections.map(item =>
                            renderSection(item, openBottomSectionId === item.id, handleBottomSectionToggle),
                        )}
                    </SidebarMenu>
                </SidebarGroup>
            ) : null}
        </>
    );
}

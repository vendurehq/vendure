import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/vdb/components/ui/collapsible.js';
import { Kbd } from '@/vdb/components/ui/kbd.js';
import {
    SidebarGroup,
    SidebarGroupLabel,
    SidebarLevel,
    SidebarLevelBack,
    SidebarLevels,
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
import { BUILT_IN_NAV_SECTION_IDS } from '@/vdb/framework/nav-menu/nav-menu-ids.js';
import { useOpenCommandPalette } from '@/vdb/hooks/use-open-command-palette.js';
import { useLingui } from '@lingui/react/macro';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { ChevronRight, SearchIcon, Settings2 } from 'lucide-react';
import * as React from 'react';

import { CommandPaletteTrigger } from './command-palette.js';
import { NavItemWrapper } from './nav-item-wrapper.js';
import { getNavSectionLink } from './nav-section-link.js';
import { buildShortcutMap, isEditableTarget } from './navigation-shortcuts.js';
import { getSettingsLandingItem, getSettingsLevelGroups, SettingsLevelGroup } from './settings-level.js';
import { useResolvedNavMenu } from './use-resolved-nav-menu.js';

/**
 * Escapes special regex characters in a string to be used as a literal pattern
 */
function escapeRegexChars(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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
                        </SidebarMenuFlyoutItem>
                    </NavItemWrapper>
                ))}
            </SidebarMenuFlyoutContent>
        </SidebarMenuFlyout>
    );
}

// G S opens Settings. The Settings entry is drawn by the sidebar, not registered in the nav config.
const SETTINGS_SHORTCUT = 's';

// Switches between the sidebar levels without the slide, for the keytips of a G chord and for
// collapsing or expanding the sidebar: the slide is for going into Settings and back.
const INSTANT_LEVELS_CLASS_NAME = '[&>[data-slot=sidebar-level]]:transition-none!';

/** The page the Back row of the Settings level returns to. */
interface BackTarget {
    pathname: string;
    search: Record<string, unknown>;
}

/**
 * The Settings entry at the foot of the main level. It opens the first Settings page and slides
 * the Settings level in; the chevron says that it opens another level, as the Cloud entry of the
 * Console does. In the icon rail it is a flyout that lists every Settings page by group.
 */
function SettingsEntry({
    title,
    icon: Icon,
    landing,
    groups,
    active,
    collapsed,
    shortcut,
    onNavigate,
    isPathActive,
}: Readonly<{
    title: string;
    icon: NonNullable<NavMenuSection['icon']>;
    landing: NavMenuItem;
    groups: SettingsLevelGroup[];
    active: boolean;
    collapsed: boolean;
    shortcut?: string;
    onNavigate: () => void;
    isPathActive: (url: string) => boolean;
}>) {
    const { i18n } = useLingui();
    if (collapsed) {
        return (
            <SidebarMenuFlyout>
                <SidebarMenuFlyoutTrigger
                    delay={HOVER_OPEN_DELAY}
                    render={<Link to={landing.url} />}
                    hasActiveChild={active}
                >
                    <Icon />
                    <span>{title}</span>
                </SidebarMenuFlyoutTrigger>
                <SidebarMenuFlyoutContent
                    label={<span data-testid="sidebar-hover-title">{title}</span>}
                    // About twenty pages: the card scrolls on a short screen.
                    className="max-h-(--available-height) overflow-y-auto"
                >
                    {groups.map((group, index) => (
                        <div
                            key={group.id}
                            role="group"
                            aria-label={i18n.t(group.title)}
                            className={index > 0 ? 'mt-2 flex flex-col' : 'flex flex-col'}
                        >
                            <SidebarGroupLabel aria-hidden="true" className="px-2">
                                {i18n.t(group.title)}
                            </SidebarGroupLabel>
                            {group.entries.map(({ item, parentId }) => (
                                <NavItemWrapper
                                    key={item.id}
                                    locationId={item.id}
                                    order={item.order}
                                    parentLocationId={parentId}
                                >
                                    <SidebarMenuFlyoutItem
                                        render={<Link to={item.url} />}
                                        active={isPathActive(item.url)}
                                    >
                                        <span className="min-w-0 flex-1 truncate">{i18n.t(item.title)}</span>
                                    </SidebarMenuFlyoutItem>
                                </NavItemWrapper>
                            ))}
                        </div>
                    ))}
                </SidebarMenuFlyoutContent>
            </SidebarMenuFlyout>
        );
    }
    return (
        <SidebarMenuButton
            tooltip={title}
            render={<Link to={landing.url} onClick={onNavigate} />}
            hasActiveChild={active}
        >
            <Icon />
            <span>{title}</span>
            <ShortcutBadge shortcut={shortcut} />
            <ChevronRight
                aria-hidden="true"
                className={`${shortcut ? '' : 'ms-auto '}text-muted-foreground transition-[translate,color] duration-normal ease-out group-hover/menu-button:text-sidebar-accent-foreground motion-safe:pointer-fine:group-hover/menu-button:translate-x-0.5 rtl:rotate-180 motion-safe:pointer-fine:rtl:group-hover/menu-button:-translate-x-0.5`}
            />
        </SidebarMenuButton>
    );
}

/** The Settings level: the Back row, then the Settings pages by group. */
function SettingsLevelContent({
    title,
    groups,
    backTo,
    onBack,
    isPathActive,
}: Readonly<{
    title: string;
    groups: SettingsLevelGroup[];
    backTo: BackTarget;
    onBack: () => void;
    isPathActive: (url: string) => boolean;
}>) {
    const { t, i18n } = useLingui();
    return (
        <>
            <SidebarGroup>
                <SidebarMenu>
                    <SidebarMenuItem>
                        <SidebarLevelBack
                            tooltip={t`Back`}
                            aria-label={t`${title}, back`}
                            render={<Link to={backTo.pathname} search={backTo.search} onClick={onBack} />}
                        >
                            {title}
                        </SidebarLevelBack>
                    </SidebarMenuItem>
                </SidebarMenu>
            </SidebarGroup>
            {groups.map(group => (
                <SidebarGroup key={group.id} data-testid={`settings-group-${group.id}`}>
                    <SidebarGroupLabel>{i18n.t(group.title)}</SidebarGroupLabel>
                    <SidebarMenu>
                        {group.entries.map(({ item, parentId }) => (
                            <NavItemWrapper
                                key={item.id}
                                locationId={item.id}
                                order={item.order}
                                parentLocationId={parentId}
                            >
                                <SidebarMenuItem>
                                    <SidebarMenuButton
                                        render={<Link to={item.url} />}
                                        active={isPathActive(item.url)}
                                    >
                                        {item.icon && <item.icon />}
                                        <span>{i18n.t(item.title)}</span>
                                    </SidebarMenuButton>
                                </SidebarMenuItem>
                            </NavItemWrapper>
                        ))}
                    </SidebarMenu>
                </SidebarGroup>
            ))}
        </>
    );
}

export function NavMain({ items }: Readonly<{ items: Array<NavMenuSection | NavMenuItem> }>) {
    const router = useRouter();
    const resolved = useResolvedNavMenu(items);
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

    // Helper to find the top sections containing the active route
    const findActiveSections = React.useCallback(
        (sections: Array<NavMenuSection | NavMenuItem>) => {
            const activeTopSections = new Set<string>();
            for (const section of sections) {
                if (
                    section.placement === 'top' &&
                    'items' in section &&
                    section.items?.some(item => isPathActive(item.url))
                ) {
                    activeTopSections.add(section.id);
                }
            }
            return { activeTopSections };
        },
        [isPathActive],
    );

    const [openTopSectionIds, setOpenTopSectionIds] = React.useState<Set<string>>(() => {
        const { activeTopSections } = findActiveSections(resolved);
        return activeTopSections;
    });

    const topSections = React.useMemo(() => resolved.filter(s => s.placement === 'top'), [resolved]);

    // Every `bottom` entry, built-in or from a plugin, is a page of the Settings level. The main
    // level shows one Settings entry for them.
    const settingsGroups = React.useMemo(
        () => getSettingsLevelGroups(resolved.filter(s => s.placement === 'bottom')),
        [resolved],
    );
    const settingsLanding = getSettingsLandingItem(settingsGroups);
    const settingsSection = resolved.find(s => s.id === BUILT_IN_NAV_SECTION_IDS.Settings);
    const settingsTitle = i18n.t(settingsSection?.title ?? 'Settings');
    const SettingsIcon = settingsSection?.icon ?? Settings2;
    // The Settings level shows on every page it lists, detail pages included. It matches on the
    // resolved entries, so a page the admin may not see in the sidebar does not open it.
    const inSettings = settingsGroups.some(group => group.entries.some(({ item }) => isPathActive(item.url)));
    const settingsEntryItem = React.useMemo(
        (): NavMenuItem | undefined =>
            settingsLanding && {
                id: BUILT_IN_NAV_SECTION_IDS.Settings,
                title: settingsSection?.title ?? 'Settings',
                url: settingsLanding.url,
                shortcut: SETTINGS_SHORTCUT,
            },
        [settingsLanding, settingsSection],
    );

    // The pages of the Settings level keep their shortcuts, and G S opens Settings.
    const shortcutMap = React.useMemo(
        () =>
            buildShortcutMap([
                ...topSections,
                ...(settingsEntryItem ? [settingsEntryItem] : []),
                ...settingsGroups.flatMap(group => group.entries.map(({ item }) => item)),
            ]),
        [topSections, settingsEntryItem, settingsGroups],
    );
    const [navigationChordActive, setNavigationChordActive] = React.useState(false);
    const navigationChordActiveRef = React.useRef(false);
    const previousSidebarOpenRef = React.useRef(open);
    const previousTopSectionsRef = React.useRef<Set<string>>(new Set());
    // The keytips are on the main level, so a G chord on a Settings page shows it without the
    // slide, and lets go of it the same way.
    const [instantLevels, setInstantLevels] = React.useState(false);
    const [wasCollapsed, setWasCollapsed] = React.useState(isCollapsed);
    if (wasCollapsed !== isCollapsed) {
        // The icon rail has no Settings level, so collapsing or expanding switches without the slide too.
        setWasCollapsed(isCollapsed);
        setInstantLevels(true);
    }
    React.useEffect(() => {
        if (!instantLevels || navigationChordActive) {
            return;
        }
        // Two frames: the level has switched and painted before the slide is back.
        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => setInstantLevels(false));
        });
        return () => cancelAnimationFrame(frame);
    }, [instantLevels, navigationChordActive]);

    const cancelNavigationChord = React.useCallback(() => {
        navigationChordActiveRef.current = false;
        setNavigationChordActive(false);
        setInstantLevels(true);
        setOpen(previousSidebarOpenRef.current);
        setOpenTopSectionIds(previousTopSectionsRef.current);
    }, [setOpen]);

    const startNavigationChord = React.useCallback(() => {
        previousSidebarOpenRef.current = open;
        previousTopSectionsRef.current = new Set(openTopSectionIds);
        navigationChordActiveRef.current = true;
        setNavigationChordActive(true);
        setInstantLevels(true);
        setOpen(true);

        const shortcutSections = topSections.filter(
            (item): item is NavMenuSection =>
                'items' in item &&
                item.items?.some(child => shortcutMap.get(child.shortcut ?? '') === child) === true,
        );
        setOpenTopSectionIds(new Set(shortcutSections.map(item => item.id)));
    }, [open, openTopSectionIds, setOpen, shortcutMap, topSections]);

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

    // Update open sections when the route changes, and when `resolved` gains the entries
    // withheld while the user context loaded. useLayoutEffect, not useEffect: the entry
    // holding the active route can arrive after mount, so the state initializers above
    // cannot know the active section, and correcting it after paint would flash every
    // section collapsed for one frame.
    React.useLayoutEffect(() => {
        const { activeTopSections } = findActiveSections(resolved);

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
    }, [currentPath, resolved, findActiveSections]);

    // The page the Back row of the Settings level returns to: the last page outside Settings,
    // with its search params, so a filtered list comes back filtered. Home after a reload.
    const [backTo, setBackTo] = React.useState<BackTarget>({ pathname: '/', search: {} });
    const normalizedPath = basePath
        ? currentPath.replace(new RegExp(`^${escapeRegexChars(basePath)}`), '') || '/'
        : currentPath;
    const currentSearch = routerState.location.search as Record<string, unknown>;
    React.useEffect(() => {
        if (!inSettings) {
            setBackTo({ pathname: normalizedPath, search: currentSearch });
        }
    }, [inSettings, normalizedPath, currentSearch]);

    // Close the mobile sidebar on route change, except when the route changes because the
    // admin goes into Settings or back: the sidebar stays open to show the other level.
    const keepMobileOpenRef = React.useRef(false);
    const keepMobileOpen = React.useCallback(() => {
        keepMobileOpenRef.current = isMobile;
    }, [isMobile]);
    const prevPathRef = React.useRef(currentPath);
    React.useEffect(() => {
        if (prevPathRef.current !== currentPath && isMobile) {
            if (keepMobileOpenRef.current) {
                keepMobileOpenRef.current = false;
            } else {
                setOpenMobile(false);
            }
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
                {navigationChordActive ? t`Navigation shortcuts available. Press a highlighted key.` : ''}
            </span>
            <NavSearch collapsed={isCollapsed} />

            {/* The main level, and the Settings level that slides in over it on a Settings page */}
            <SidebarLevels
                level={inSettings && !isCollapsed && !navigationChordActive ? 'settings' : 'main'}
                className={instantLevels ? INSTANT_LEVELS_CLASS_NAME : undefined}
            >
                <SidebarLevel value="main">
                    <SidebarGroup>
                        <SidebarMenu>
                            {topSections.map(item =>
                                renderSection(item, openTopSectionIds.has(item.id), handleTopSectionToggle),
                            )}
                        </SidebarMenu>
                    </SidebarGroup>
                    {settingsLanding ? (
                        <SidebarGroup className="mt-auto">
                            <SidebarMenu>
                                <NavItemWrapper
                                    locationId={BUILT_IN_NAV_SECTION_IDS.Settings}
                                    order={settingsSection?.order}
                                >
                                    <SidebarMenuItem>
                                        <SettingsEntry
                                            title={settingsTitle}
                                            icon={SettingsIcon}
                                            landing={settingsLanding}
                                            groups={settingsGroups}
                                            active={inSettings}
                                            collapsed={isCollapsed}
                                            shortcut={
                                                navigationChordActive &&
                                                shortcutMap.get(SETTINGS_SHORTCUT) === settingsEntryItem
                                                    ? SETTINGS_SHORTCUT
                                                    : undefined
                                            }
                                            onNavigate={keepMobileOpen}
                                            isPathActive={isPathActive}
                                        />
                                    </SidebarMenuItem>
                                </NavItemWrapper>
                            </SidebarMenu>
                        </SidebarGroup>
                    ) : null}
                </SidebarLevel>
                <SidebarLevel value="settings">
                    {settingsLanding ? (
                        <SettingsLevelContent
                            title={settingsTitle}
                            groups={settingsGroups}
                            backTo={backTo}
                            onBack={keepMobileOpen}
                            isPathActive={isPathActive}
                        />
                    ) : null}
                </SidebarLevel>
            </SidebarLevels>
        </>
    );
}

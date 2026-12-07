import { ChevronsUpDown, Palette, Plus } from 'lucide-react';

import { ChannelColorsDialog } from '@/vdb/components/shared/channel-colors-dialog.js';
import { ChannelIdentity } from '@/vdb/components/shared/channel-identity.js';
import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { Input } from '@/vdb/components/ui/input.js';
import { ScrollArea } from '@/vdb/components/ui/scroll-area.js';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/vdb/components/ui/sidebar.js';
import { useChannelColors } from '@/vdb/hooks/use-channel-colors.js';
import { useChannel } from '@/vdb/hooks/use-channel.js';
import { ScopeSwitcherGroup, ScopeSwitcherOption, useScopeSwitcher } from '@/vdb/hooks/use-scope-switcher.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';

/**
 * @description
 * Switches the scope of the Dashboard: "All Stores", a Store or a Seller. Renders nothing when
 * the administrator reaches one scope only. The data and actions come from
 * {@link useScopeSwitcher}, so a redesign replaces this component only.
 *
 * @docsCategory components
 * @docsPage ScopeSwitcher
 * @since 4.0.0
 */
export function ScopeSwitcher() {
    const { t } = useLingui();
    const { isMobile } = useSidebar();
    const switcher = useScopeSwitcher();
    const { getColor, canEdit, isAvailable } = useChannelColors();
    const [showColorsDialog, setShowColorsDialog] = useState(false);
    // Every Store with its code, not only the switcher's loaded page
    const { channels } = useChannel();

    if (switcher.isHidden) {
        return null;
    }

    const renderOption = (option: ScopeSwitcherOption) => (
        <DropdownMenuItem key={option.key} onClick={() => switcher.select(option)} className="gap-2 p-2">
            <ChannelIdentity color={getColor(option.storeId ?? '')} />
            <span className="truncate">{option.label}</span>
            {option.isActive && (
                <span className="ms-auto text-xs text-muted-foreground">
                    <Trans context="current channel">Current</Trans>
                </span>
            )}
        </DropdownMenuItem>
    );

    const renderGroup = (label: React.ReactNode, group: ScopeSwitcherGroup) =>
        group.options.length > 0 && (
            <DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-muted-foreground text-xs">{label}</DropdownMenuLabel>
                {group.options.map(renderOption)}
                {group.hasNextPage && (
                    <DropdownMenuItem
                        closeOnClick={false}
                        onClick={group.loadMore}
                        className="p-2 text-muted-foreground"
                    >
                        <Trans>Load more</Trans>
                    </DropdownMenuItem>
                )}
            </DropdownMenuGroup>
        );

    const noMatches =
        !!switcher.searchTerm &&
        switcher.stores.options.length === 0 &&
        switcher.sellers.options.length === 0;

    return (
        <>
            <SidebarMenu data-testid="scope-switcher">
                <SidebarMenuItem>
                    <DropdownMenu onOpenChange={open => !open && switcher.setSearchTerm('')}>
                        <DropdownMenuTrigger
                            render={
                                <SidebarMenuButton
                                    size="lg"
                                    className="bg-background border border-border/60 data-open:bg-sidebar-accent data-open:text-sidebar-accent-foreground"
                                />
                            }
                        >
                            <ChannelIdentity color={getColor(switcher.activeStoreId ?? '')} />
                            <span className="truncate flex-1 text-left text-sm font-semibold">
                                {switcher.activeLabel}
                            </span>
                            <ChevronsUpDown className="ml-auto" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            className="w-(--anchor-width) min-w-72 rounded-lg pt-0 pr-0"
                            align="start"
                            side={isMobile ? 'bottom' : 'right'}
                            sideOffset={4}
                        >
                            <ScrollArea className="max-h-[calc(100vh_-_24px)] overflow-y-auto pr-1">
                                <div className="sticky top-0 pt-1 pb-1 px-1 bg-popover z-10">
                                    <Input
                                        value={switcher.searchTerm}
                                        onChange={event => switcher.setSearchTerm(event.target.value)}
                                        // The menu's typeahead and arrow keys would take the keystrokes
                                        onKeyDown={event => {
                                            if (event.key !== 'Escape') {
                                                event.stopPropagation();
                                            }
                                        }}
                                        placeholder={t`Search Stores and Sellers...`}
                                        aria-label={t`Search Stores and Sellers`}
                                        className="h-8"
                                    />
                                </div>
                                {switcher.allStores &&
                                    !switcher.searchTerm &&
                                    renderOption(switcher.allStores)}
                                {renderGroup(<Trans>Stores</Trans>, switcher.stores)}
                                {renderGroup(<Trans>Sellers</Trans>, switcher.sellers)}
                                {noMatches && (
                                    <div className="p-2 text-sm text-muted-foreground">
                                        <Trans>No matches</Trans>
                                    </div>
                                )}
                                {isAvailable && canEdit ? (
                                    <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                            className="gap-2 p-2"
                                            onClick={() => setShowColorsDialog(true)}
                                        >
                                            <Palette className="size-4" />
                                            <Trans>Customize channel colors</Trans>
                                        </DropdownMenuItem>
                                    </>
                                ) : null}
                                <PermissionGuard requires={['CreateChannel']}>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        className="gap-2 p-2 cursor-pointer"
                                        render={<Link to={'/channels/new'} />}
                                    >
                                        <div className="bg-background flex size-6 items-center justify-center rounded-md border">
                                            <Plus className="size-4" />
                                        </div>
                                        <div className="text-muted-foreground font-medium">
                                            <Trans>Add channel</Trans>
                                        </div>
                                    </DropdownMenuItem>
                                </PermissionGuard>
                            </ScrollArea>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </SidebarMenuItem>
            </SidebarMenu>
            <ChannelColorsDialog
                channels={channels}
                open={showColorsDialog}
                onOpenChange={setShowColorsDialog}
            />
        </>
    );
}

import { StoreIdentity } from '@/vdb/components/shared/store-identity.js';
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
import { SidebarGroupLabel, SidebarMenu, SidebarMenuItem, useSidebar } from '@/vdb/components/ui/sidebar.js';
import { ScopeSwitcherGroup, ScopeSwitcherOption, useScopeSwitcher } from '@/vdb/hooks/use-scope-switcher.js';
import { useStoreColors } from '@/vdb/hooks/use-store-colors.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { SidebarIdentityButton, SidebarIdentityText } from '@vendure-io/ui/components/atoms/sidebar';
import { useId } from 'react';

/**
 * @description
 * "Working as": picks the Store or Seller an administrator with several of them works in, or all
 * Stores for one with a global role who may do more in a Store. Renders nothing for an administrator
 * whose global role grants everything they may do, who always works in all Stores, and for one who
 * reaches a single Store or Seller. The data and actions come from {@link useScopeSwitcher}, so a
 * redesign replaces this component only.
 *
 * @docsCategory components
 * @docsPage ScopeSwitcher
 * @since 4.0.0
 */
export function ScopeSwitcher() {
    const { t } = useLingui();
    const { isMobile } = useSidebar();
    const switcher = useScopeSwitcher();
    const { getColor } = useStoreColors();
    const labelId = useId();
    const activeId = useId();

    if (switcher.isHidden) {
        return null;
    }

    const renderOption = (option: ScopeSwitcherOption) => (
        <DropdownMenuItem key={option.key} onClick={() => switcher.select(option)} className="gap-2 p-2">
            <StoreIdentity color={getColor(option.storeId ?? '')} />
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
        <div data-testid="scope-switcher">
            {/* The header has 2px less padding than the menu groups: start at their labels and icons */}
            <SidebarGroupLabel id={labelId} className="px-3">
                <Trans>Working as</Trans>
            </SidebarGroupLabel>
            <SidebarMenu>
                <SidebarMenuItem>
                    <DropdownMenu onOpenChange={open => !open && switcher.setSearchTerm('')}>
                        <DropdownMenuTrigger
                            render={<SidebarIdentityButton aria-labelledby={`${labelId} ${activeId}`} />}
                        >
                            <StoreIdentity color={getColor(switcher.activeStoreId ?? '')} />
                            <SidebarIdentityText id={activeId} title={switcher.activeLabel} />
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
                                {switcher.stores.options.length > 0 &&
                                    switcher.sellers.options.length > 0 && <DropdownMenuSeparator />}
                                {renderGroup(<Trans>Sellers</Trans>, switcher.sellers)}
                                {noMatches && (
                                    <div className="p-2 text-sm text-muted-foreground">
                                        <Trans>No matches</Trans>
                                    </div>
                                )}
                            </ScrollArea>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </SidebarMenuItem>
            </SidebarMenu>
        </div>
    );
}

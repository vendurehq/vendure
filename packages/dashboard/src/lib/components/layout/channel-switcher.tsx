import { Languages, Palette, Plus } from 'lucide-react';

import { ChannelCodeLabel, useChannelCodeLabel } from '@/vdb/components/shared/channel-code-label.js';
import { ChannelColorsDialog } from '@/vdb/components/shared/channel-colors-dialog.js';
import { ChannelIdentity } from '@/vdb/components/shared/channel-identity.js';
import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuShortcut,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { Input } from '@/vdb/components/ui/input.js';
import { ScrollArea } from '@/vdb/components/ui/scroll-area.js';
import { SidebarMenu, SidebarMenuItem, useSidebar } from '@/vdb/components/ui/sidebar.js';
import { useChannelColors } from '@/vdb/hooks/use-channel-colors.js';
import { useChannel } from '@/vdb/hooks/use-channel.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { useSortedLanguages } from '@/vdb/hooks/use-sorted-languages.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { cn } from '@/vdb/lib/utils.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { SidebarIdentityButton, SidebarIdentityText } from '@vendure-io/ui/components/atoms/sidebar';
import { useEffect, useState } from 'react';
import { ManageLanguagesDialog } from './manage-languages-dialog.js';

/**
 * From this many Channels on, the switcher gets a filter input.
 */
const CHANNEL_FILTER_THRESHOLD = 10;

export function ChannelSwitcher() {
    const { t } = useLingui();
    const channelCodeLabel = useChannelCodeLabel();
    const { isMobile } = useSidebar();
    const [channelFilter, setChannelFilter] = useState('');
    const { channels, activeChannel, setActiveChannel } = useChannel();
    const serverConfig = useServerConfig();
    const { formatLanguageName } = useLocalFormat();
    const {
        settings: { contentLanguage },
        setContentLanguage,
    } = useUserSettings();
    const [showManageLanguagesDialog, setShowManageLanguagesDialog] = useState(false);
    const [showChannelColorsDialog, setShowChannelColorsDialog] = useState(false);
    const { getColor, canEdit, isAvailable } = useChannelColors();
    const displayChannel = activeChannel;

    // Get available languages from server config
    const availableLanguages = serverConfig?.availableLanguages || [];
    const hasMultipleLanguages = availableLanguages.length > 1;

    // Currently selected channel is displayed separately so filter it out of the list
    const otherChannels = displayChannel ? channels.filter(ch => ch.id !== displayChannel.id) : channels;
    const showChannelFilter = channels.length > CHANNEL_FILTER_THRESHOLD;
    const filterTerm = channelFilter.trim().toLowerCase();
    const orderedChannels = filterTerm
        ? otherChannels.filter(ch => channelCodeLabel(ch.code).toLowerCase().includes(filterTerm))
        : otherChannels;

    // Sort language codes by their formatted names and map to code and label
    const sortedLanguages = useSortedLanguages(displayChannel?.availableLanguageCodes);

    useEffect(() => {
        if (activeChannel?.availableLanguageCodes) {
            // Ensure the current content language is a valid one for the active
            // channel
            if (!activeChannel.availableLanguageCodes.includes(contentLanguage as any)) {
                setContentLanguage(activeChannel.defaultLanguageCode);
            }
        }
    }, [activeChannel, contentLanguage]);

    const renderChannel = (channel: (typeof channels)[number]) => (
        <div key={channel.code}>
            <DropdownMenuItem onClick={() => setActiveChannel(channel.id)} className="gap-2 p-2">
                <ChannelIdentity color={getColor(channel.id)} />
                <ChannelCodeLabel code={channel.code} />
                {channel.id === displayChannel?.id && (
                    <DropdownMenuShortcut>
                        <Trans context="current channel">Current</Trans>
                    </DropdownMenuShortcut>
                )}
            </DropdownMenuItem>
        </div>
    );

    return (
        <>
            <SidebarMenu>
                <SidebarMenuItem>
                    <DropdownMenu onOpenChange={open => !open && setChannelFilter('')}>
                        <DropdownMenuTrigger render={<SidebarIdentityButton />}>
                            <ChannelIdentity color={getColor(displayChannel?.id ?? '')} />
                            <SidebarIdentityText
                                // Until the channel loads, an empty line holds the title's
                                // place, so the caption does not move down when it arrives.
                                title={
                                    displayChannel ? (
                                        <ChannelCodeLabel code={displayChannel.code} />
                                    ) : (
                                        '\u00a0'
                                    )
                                }
                                caption={<Trans>Language: {formatLanguageName(contentLanguage)}</Trans>}
                            />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            className="flex w-(--anchor-width) min-w-72 flex-col"
                            // Set by hand: the trigger sits at the top of the sidebar, so the
                            // menu starts at the trigger and grows downward.
                            align="start"
                            side={isMobile ? 'bottom' : 'right'}
                            sideOffset={4}
                        >
                            <div className="flex max-h-[calc(100vh_-_24px)] min-h-0 flex-col">
                                {/* Outside the scroll area, so only the list below it scrolls.
                                    overflow-hidden keeps the separators inside the popup padding. */}
                                <div className="shrink-0 overflow-hidden">
                                    <DropdownMenuGroup>
                                        <DropdownMenuLabel className="text-muted-foreground text-xs">
                                            <Trans>Channels</Trans>
                                        </DropdownMenuLabel>
                                    </DropdownMenuGroup>
                                    {!!displayChannel && (
                                        <>
                                            {renderChannel(displayChannel)}
                                            {/* Show language sub-menu for the current channel */}
                                            <DropdownMenuSub>
                                                <DropdownMenuSubTrigger className="gap-2 p-2 ps-4">
                                                    <Languages className="w-4 h-4 shrink-0" />
                                                    <div className="flex gap-1 ms-2">
                                                        <span className="text-muted-foreground shrink-0">
                                                            <Trans>Content:</Trans>
                                                        </span>
                                                        <span className="truncate">
                                                            {formatLanguageName(contentLanguage)}
                                                        </span>
                                                    </div>
                                                </DropdownMenuSubTrigger>
                                                <DropdownMenuSubContent>
                                                    <DropdownMenuRadioGroup value={contentLanguage}>
                                                        {sortedLanguages?.map(
                                                            ({ code: languageCode, label }) => (
                                                                <DropdownMenuRadioItem
                                                                    key={`${displayChannel.code}-${languageCode}`}
                                                                    value={languageCode}
                                                                    // A radio item keeps the menu open by default; this menu closes on select.
                                                                    closeOnClick
                                                                    onClick={() =>
                                                                        setContentLanguage(languageCode)
                                                                    }
                                                                    // py-2, not p-2: p-2 would drop the end padding the check sits in.
                                                                    className="gap-2 py-2"
                                                                >
                                                                    <div className="flex w-fit min-w-9 px-1.5 h-5 items-center justify-center rounded border shrink-0">
                                                                        <span className="font-medium text-xs">
                                                                            {languageCode.toUpperCase()}
                                                                        </span>
                                                                    </div>
                                                                    <span className="truncate flex-1">
                                                                        {label}
                                                                    </span>
                                                                    {contentLanguage === languageCode && (
                                                                        <DropdownMenuShortcut className="shrink-0">
                                                                            <Trans context="active language">
                                                                                Active
                                                                            </Trans>
                                                                        </DropdownMenuShortcut>
                                                                    )}
                                                                </DropdownMenuRadioItem>
                                                            ),
                                                        )}
                                                    </DropdownMenuRadioGroup>
                                                    <DropdownMenuSeparator />
                                                    <DropdownMenuItem
                                                        onClick={() => setShowManageLanguagesDialog(true)}
                                                        className="gap-2 p-2"
                                                    >
                                                        <Languages className="w-4 h-4" />
                                                        <span>
                                                            <Trans>Manage Languages</Trans>
                                                        </span>
                                                    </DropdownMenuItem>
                                                </DropdownMenuSubContent>
                                            </DropdownMenuSub>
                                            {/* Add separator after the current channel group */}
                                            {otherChannels.length > 0 && <DropdownMenuSeparator />}
                                        </>
                                    )}
                                    {showChannelFilter && (
                                        <div className="px-1 pb-1">
                                            <Input
                                                value={channelFilter}
                                                onChange={event => setChannelFilter(event.target.value)}
                                                // The menu's typeahead and arrow-key handling would
                                                // otherwise take the keystrokes meant for the input.
                                                onKeyDown={event => {
                                                    if (event.key !== 'Escape') {
                                                        event.stopPropagation();
                                                    }
                                                }}
                                                placeholder={t`Filter channels...`}
                                                aria-label={t`Filter channels`}
                                                className="h-8"
                                            />
                                        </div>
                                    )}
                                </div>
                                <ScrollArea
                                    // The viewport is as tall as the root, which a flex column
                                    // limits and a max height alone does not.
                                    className={cn(
                                        'flex min-h-0 flex-col',
                                        // A 4px gap under the filter, only once the list is scrolled,
                                        // so that a cut row does not touch it. The scroll padding keeps
                                        // a focused row out from under the gap.
                                        'before:absolute before:inset-x-0 before:top-0 before:z-10 before:h-1 before:bg-popover',
                                        'before:hidden data-overflow-y-start:before:block',
                                        '*:data-[slot=scroll-area-viewport]:scroll-pt-1',
                                        // In a very short window the popup scrolls instead of
                                        // shrinking the list away.
                                        orderedChannels.length > 1 && 'min-h-24',
                                    )}
                                >
                                    {orderedChannels.map(renderChannel)}
                                    {filterTerm && orderedChannels.length === 0 && (
                                        <div className="p-2 text-sm text-muted-foreground">
                                            <Trans>No matches</Trans>
                                        </div>
                                    )}
                                    {/* mx-0: the default negative margin lets the list scroll sideways. */}
                                    {isAvailable && canEdit ? (
                                        <>
                                            <DropdownMenuSeparator className="mx-0" />
                                            <DropdownMenuItem
                                                className="gap-2 p-2"
                                                onClick={() => setShowChannelColorsDialog(true)}
                                            >
                                                <Palette className="size-4" />
                                                <Trans>Customize channel colors</Trans>
                                            </DropdownMenuItem>
                                        </>
                                    ) : null}
                                    <PermissionGuard requires={['CreateChannel']}>
                                        <DropdownMenuSeparator className="mx-0" />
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
                            </div>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </SidebarMenuItem>
            </SidebarMenu>
            <ManageLanguagesDialog
                open={showManageLanguagesDialog}
                onClose={() => setShowManageLanguagesDialog(false)}
            />
            <ChannelColorsDialog
                channels={channels}
                open={showChannelColorsDialog}
                onOpenChange={setShowChannelColorsDialog}
            />
        </>
    );
}

import { CopyableText } from '@/vdb/components/shared/copyable-text.js';
import { Popover, PopoverContent, PopoverTrigger } from '@/vdb/components/ui/popover.js';
import { useIsPageSkeleton } from '@/vdb/hooks/use-is-page-skeleton.js';
import { usePageBlock } from '@/vdb/hooks/use-page-block.js';
import { usePage } from '@/vdb/hooks/use-page.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { cn } from '@/vdb/lib/utils.js';
import React, { useEffect, useState } from 'react';
import { DevModeButton } from './dev-mode-button.js';

// Singleton state for hover tracking
let globalHoveredId: string | null = null;
const hoverListeners: Set<(id: string | null) => void> = new Set();

const setGlobalHoveredId = (id: string | null) => {
    globalHoveredId = id;
    hoverListeners.forEach(listener => listener(id));
};

const devModeOutlineOffsets = {
    item: 'outline-offset-2',
    block: 'outline-offset-4',
    page: 'outline-offset-8',
} as const;

/**
 * @description
 * The classes for the outline that dev mode draws around a hovered element. An outline
 * follows the element's own `border-radius` and widens it by its offset, so the caller
 * adds the radius of the element it wraps and the outline keeps that shape.
 *
 * @internal
 */
export function devModeOutlineClassName(active: boolean, offset: keyof typeof devModeOutlineOffsets) {
    return cn(
        'relative outline-2 transition-[outline-color] duration-fast ease-default',
        devModeOutlineOffsets[offset],
        active ? 'outline-dev-mode' : 'outline-transparent',
    );
}

export interface LocationWrapperProps {
    children: React.ReactNode;
    identifier?: string;
}

export function LocationWrapper({ children, identifier }: Readonly<LocationWrapperProps>) {
    const page = usePage();
    const pageBlock = usePageBlock({ optional: true });
    const { settings } = useUserSettings();
    const isSkeleton = useIsPageSkeleton();
    const [isPopoverOpen, setIsPopoverOpen] = useState(false);
    const blockId = pageBlock?.blockId ?? null;
    const isPageWrapper = !blockId;

    const [hoveredId, setHoveredId] = useState<string | null>(globalHoveredId);
    const id = `${page.pageId}-${blockId ?? 'page'}-${identifier ?? ''}`;
    const isHovered = hoveredId === id;

    // Subscribe to global hover changes
    useEffect(() => {
        const listener = (newHoveredId: string | null) => {
            setHoveredId(newHoveredId);
        };
        hoverListeners.add(listener);
        return () => {
            hoverListeners.delete(listener);
        };
    }, []);

    const setHoverId = (id: string | null) => {
        setGlobalHoveredId(id);
    };

    const handleMouseEnter = () => {
        // Set this element as hovered
        setHoverId(id);
    };

    const handleMouseLeave = () => {
        // If we're at the top level (page wrapper), go to null
        // If we're at block level, go to page level
        // If we're at identifier level, go to block level
        if (isPageWrapper) {
            setHoverId(null);
        } else if (blockId && !identifier) {
            // Block level - go to page level
            setHoverId(`${page.pageId}-page-`);
        } else if (identifier) {
            // Identifier level - go to block level
            setHoverId(`${page.pageId}-${blockId}-`);
        }
    };

    // A page skeleton is aria-hidden, so it gets no dev-mode buttons.
    if (settings.devMode && !isSkeleton) {
        const pageId = page.pageId;
        return (
            <div
                className={cn(
                    // A form field matches its input (`rounded-xl`). Page blocks are cards
                    // (`rounded-2xl`), and the page wrapper uses the same radius.
                    identifier ? 'rounded-xl' : 'rounded-2xl',
                    devModeOutlineClassName(
                        isHovered || isPopoverOpen,
                        identifier ? 'item' : isPageWrapper ? 'page' : 'block',
                    ),
                )}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
            >
                <div
                    className={cn(
                        'absolute transition-[visibility] duration-fast ease-default z-10',
                        // The page's button sits above the outline at the page's start, in the top
                        // padding, 1px clear of the outline and of the header bar. The buttons of the
                        // page actions sit in the same padding, under the header bar's end. This box
                        // spans the gap down to the page, so the pointer stays inside the wrapper on
                        // its way to the button.
                        isPageWrapper && !identifier ? '-top-7.75 -start-2.5 h-7.75 w-5' : 'top-0 end-0',
                        isHovered || isPopoverOpen ? 'visible' : 'invisible',
                    )}
                >
                    <Popover open={isPopoverOpen} onOpenChange={setIsPopoverOpen}>
                        <PopoverTrigger
                            render={
                                <DevModeButton
                                    // A block's or a field's button is centred on its top-end corner, so it
                                    // stays clear of the controls in that corner, such as a table's menu.
                                    className={
                                        isPageWrapper && !identifier
                                            ? 'h-5 w-5 top-0 start-0'
                                            : '-top-3 -end-3'
                                    }
                                />
                            }
                        />
                        <PopoverContent className="w-48 p-3">
                            <div className="space-y-2">
                                <div className="space-y-1">
                                    {pageId && (
                                        <div className="text-xs">
                                            <div className="text-muted-foreground mb-0.5">pageId</div>
                                            <CopyableText value={pageId} />
                                        </div>
                                    )}
                                    {blockId && (
                                        <div className="text-xs">
                                            <div className="text-muted-foreground mb-0.5">blockId</div>
                                            <CopyableText value={blockId} />
                                        </div>
                                    )}
                                    {identifier && (
                                        <div className="text-xs">
                                            <div className="text-muted-foreground mb-0.5">identifier</div>
                                            <CopyableText value={identifier} />
                                        </div>
                                    )}
                                </div>
                            </div>
                        </PopoverContent>
                    </Popover>
                </div>
                {children}
            </div>
        );
    }
    return children;
}

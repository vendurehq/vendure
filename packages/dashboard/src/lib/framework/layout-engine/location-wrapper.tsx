import { CopyableText } from '@/vdb/components/shared/copyable-text.js';
import { Popover, PopoverContent, PopoverTrigger } from '@/vdb/components/ui/popover.js';
import { useIsPageSkeleton } from '@/vdb/hooks/use-is-page-skeleton.js';
import { usePageBlock } from '@/vdb/hooks/use-page-block.js';
import { usePage } from '@/vdb/hooks/use-page.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { cn } from '@/vdb/lib/utils.js';
import React, { useEffect, useId, useState } from 'react';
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
export function devModeOutlineClassName(active: boolean, offset: DevModeOutlineOffset) {
    return cn(
        'relative outline-2 transition-[outline-color] duration-fast ease-default',
        devModeOutlineOffsets[offset],
        active ? 'outline-dev-mode' : 'outline-transparent',
    );
}

type DevModeOutlineOffset = keyof typeof devModeOutlineOffsets;

/**
 * Distance from the wrapper's top-end corner to the centre of the dev-mode button, in
 * `--spacing` units: the outline offset, plus half the 2px outline, plus half the button.
 */
const devModeButtonPlacements = {
    'item-sm': { size: 5, inset: 3.25, fallbackClassName: 'h-5 w-5 -top-3.25 -end-3.25' },
    'item-md': { size: 6, inset: 3.75, fallbackClassName: '-top-3.75 -end-3.75' },
    'block-md': { size: 6, inset: 4.25, fallbackClassName: '-top-4.25 -end-4.25' },
    'page-md': { size: 6, inset: 5.25, fallbackClassName: '-top-5.25 -end-5.25' },
} as const;

const supportsAnchorPositioning =
    typeof CSS !== 'undefined' &&
    CSS.supports('anchor-name', '--a') &&
    typeof HTMLElement !== 'undefined' &&
    'showPopover' in HTMLElement.prototype;

/**
 * Keeps a dev-mode button that is a manual popover open, so it sits in the top layer.
 */
function showInTopLayer(button: HTMLElement | null) {
    if (button?.isConnected && !button.matches(':popover-open')) {
        button.showPopover();
    }
}

/**
 * @description
 * Places the dev-mode button so that its centre sits on the top-end corner of the outline
 * from {@link devModeOutlineClassName}. Put `anchorStyle` on the outlined wrapper and spread
 * `buttonProps` on the `DevModeButton`.
 *
 * The button is a manual popover in the top layer, anchored to the wrapper. No scroll
 * container, `overflow-hidden` panel, mask or transform around the wrapper can cut it off or
 * cover it, and it stays next to the wrapper in the DOM, so hover and the tab order still
 * belong to the wrapper. At the top of the window, and for the page at the end of the window,
 * it moves inward just enough to stay whole. Only the page gets the inline limit: the browser
 * works it out before it applies the scroll of a table that scrolls sideways, so it would
 * misplace the buttons of the columns.
 *
 * Browsers without CSS anchor positioning get the same position with `position: absolute`,
 * which a clipping parent can cut.
 *
 * @internal
 */
export function useDevModeButtonPlacement(offset: DevModeOutlineOffset, size: 'sm' | 'md' = 'md') {
    const anchorName = `--dev-mode-${useId().replace(/[^\w-]/g, '')}`;
    const placement = devModeButtonPlacements[`${offset}-${size}` as keyof typeof devModeButtonPlacements];
    const sizeClassName = size === 'sm' ? 'h-5 w-5' : undefined;
    if (!supportsAnchorPositioning) {
        return {
            anchorStyle: undefined,
            buttonProps: { className: cn(sizeClassName, placement.fallbackClassName) },
        };
    }
    const insetInlineStart = `calc(anchor(end) + var(--spacing) * ${placement.inset - placement.size})`;
    return {
        anchorStyle: { anchorName } as React.CSSProperties,
        buttonProps: {
            // Undo the browser's popover styles, which centre the popover in the window.
            className: cn(sizeClassName, 'fixed inset-auto m-0 overflow-visible'),
            style: {
                positionAnchor: anchorName,
                top: `max(0px, calc(anchor(top) - var(--spacing) * ${placement.inset}))`,
                insetInlineStart:
                    offset === 'page'
                        ? `min(${insetInlineStart}, calc(100% - var(--spacing) * ${placement.size}))`
                        : insetInlineStart,
            } as React.CSSProperties,
            popover: 'manual' as const,
            ref: showInTopLayer,
        },
    };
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
    const outlineOffset = identifier ? 'item' : isPageWrapper ? 'page' : 'block';
    const { anchorStyle, buttonProps } = useDevModeButtonPlacement(outlineOffset);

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
                    devModeOutlineClassName(isHovered || isPopoverOpen, outlineOffset),
                )}
                style={anchorStyle}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
            >
                {isPageWrapper && !identifier && (
                    // Blocks fill the top of a page, so the page has no free area next to its
                    // button. This box spans the gutter above the page, so the pointer can reach
                    // the button from a gap between blocks without leaving the wrapper. It stays
                    // under the header bar, so the page actions keep working.
                    <div
                        className={cn(
                            'absolute bottom-full inset-x-0 h-4',
                            isHovered || isPopoverOpen ? 'visible' : 'invisible',
                        )}
                    />
                )}
                <div
                    className={cn(
                        'absolute top-0 end-0 z-10 transition-[visibility] duration-fast ease-default',
                        isHovered || isPopoverOpen ? 'visible' : 'invisible',
                    )}
                >
                    <Popover open={isPopoverOpen} onOpenChange={setIsPopoverOpen}>
                        <PopoverTrigger render={<DevModeButton {...buttonProps} />} />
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

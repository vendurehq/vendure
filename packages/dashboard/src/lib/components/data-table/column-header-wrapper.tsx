import { Popover, PopoverContent, PopoverTrigger } from '@/vdb/components/ui/popover.js';
import { usePageBlock } from '@/vdb/hooks/use-page-block.js';
import { usePage } from '@/vdb/hooks/use-page.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { cn } from '@/vdb/lib/utils.js';
import React, { useEffect, useState } from 'react';

import { DevModeButton } from '../../framework/layout-engine/dev-mode-button.js';
import {
    DevModeDetail,
    devModeOutlineClassName,
    useDevModeButtonPlacement,
} from '../../framework/layout-engine/location-wrapper.js';

// Singleton state for hover tracking
let globalHoveredColumnId: string | null = null;
const columnHoverListeners: Set<(id: string | null) => void> = new Set();

const setGlobalHoveredColumnId = (id: string | null) => {
    globalHoveredColumnId = id;
    columnHoverListeners.forEach(listener => listener(id));
};

export interface ColumnHeaderWrapperProps {
    children: React.ReactNode;
    columnId: string;
}

export function ColumnHeaderWrapper({ children, columnId }: Readonly<ColumnHeaderWrapperProps>) {
    const { settings } = useUserSettings();
    const page = usePage();
    const pageBlock = usePageBlock({ optional: true });
    const [isPopoverOpen, setIsPopoverOpen] = useState(false);
    const { anchorStyle, buttonProps } = useDevModeButtonPlacement('item', 'sm');
    const [hoveredId, setHoveredId] = useState<string | null>(globalHoveredColumnId);
    const blockId = pageBlock?.blockId ?? null;
    const pageId = page.pageId;
    const isHovered = hoveredId === columnId;

    // Subscribe to global hover changes
    useEffect(() => {
        const listener = (newHoveredId: string | null) => {
            setHoveredId(newHoveredId);
        };
        columnHoverListeners.add(listener);
        return () => {
            columnHoverListeners.delete(listener);
        };
    }, []);

    const setHoverId = (id: string | null) => {
        setGlobalHoveredColumnId(id);
    };

    const handleMouseEnter = () => {
        setHoverId(columnId);
    };

    const handleMouseLeave = () => {
        setHoverId(null);
    };

    if (settings.devMode) {
        return (
            <div
                // A block, not a flex box, so the header's `text-align` still places the label
                // and the sort button keeps its own width: the label sits where it does with
                // dev mode off. The height of a sort button gives a plain-text header the same
                // outline, with its line centred as the table cell centres it.
                className={cn(
                    'min-h-8 content-center rounded-lg',
                    devModeOutlineClassName(isHovered || isPopoverOpen, 'item'),
                )}
                style={anchorStyle}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
            >
                <div
                    className={cn(
                        'absolute end-0 top-0 transition-[visibility] duration-fast ease-default z-10',
                        isHovered || isPopoverOpen ? 'visible' : 'invisible',
                    )}
                >
                    <Popover open={isPopoverOpen} onOpenChange={setIsPopoverOpen}>
                        <PopoverTrigger render={<DevModeButton {...buttonProps} />} />
                        <PopoverContent className="w-48 p-3">
                            <div className="space-y-2">
                                <div className="space-y-1">
                                    {pageId && <DevModeDetail label="pageId" value={pageId} />}
                                    {blockId && <DevModeDetail label="blockId" value={blockId} />}
                                    <DevModeDetail label="column" value={columnId} />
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

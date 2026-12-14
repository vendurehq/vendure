import { Button } from '@/vdb/components/ui/button.js';
import { cn } from '@/vdb/lib/utils.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Trash2 } from 'lucide-react';
import { useId } from 'react';

import { HotspotCanvas, HotspotEditorItem, HotspotPosition } from './hotspot-canvas.js';

/**
 * @description
 * The drawing to show. Any object with a URL fits, including a Vendure `Asset`.
 *
 * @docsCategory components
 * @docsPage HotspotEditor
 * @since 4.0.0
 */
export interface HotspotEditorAsset {
    /**
     * @description
     * The URL of the original file. Used when set.
     */
    source?: string | null;
    /**
     * @description
     * The URL used when `source` is not set.
     */
    preview: string;
    name?: string | null;
}

/**
 * @description
 * The props for the {@link HotspotEditor} component.
 *
 * @docsCategory components
 * @docsPage HotspotEditor
 * @docsWeight 1
 * @since 4.0.0
 */
export interface HotspotEditorProps {
    /**
     * @description
     * The drawing to show, a raster image or an SVG.
     */
    asset: HotspotEditorAsset;
    /**
     * @description
     * The items that get a hotspot each.
     */
    items: HotspotEditorItem[];
    /**
     * @description
     * The hotspot position of each item, keyed by item ID. An item without an entry has no hotspot.
     */
    positions: Record<string, HotspotPosition | undefined>;
    /**
     * @description
     * The ID of the selected item, or `null` for none.
     */
    selectedId: string | null;
    /**
     * @description
     * Called when the user selects an item, in the list or by pressing its hotspot.
     */
    onSelectedIdChange: (id: string) => void;
    /**
     * @description
     * Called when the user places or moves a hotspot (with the new position) or removes it
     * (with `null`).
     */
    onPositionChange: (id: string, position: HotspotPosition | null) => void;
    className?: string;
}

/**
 * @description
 * Shows a drawing and lets the user place, move and remove one hotspot for each item of a list,
 * for example the parts shown on a product image or a technical drawing. The component is
 * controlled: it keeps no state, and the parent applies the changes it reports.
 *
 * To place a hotspot, select an item in the list and click the drawing. Drag a hotspot to move it.
 * The arrow keys move a focused hotspot by 1%, or by 10% with Shift. The list supports the
 * arrow keys, Home and End to select an item, and Delete to remove its hotspot. To place a hotspot
 * with the keyboard, select an item, tab to the drawing and press Enter. This places it in the
 * centre, where the arrow keys can move it.
 *
 * The drawing is shown in an `<img>` element, so scripts inside an SVG file never run.
 *
 * @example
 * ```tsx
 * import { HotspotEditor, HotspotPosition } from '@vendure/dashboard';
 * import { useState } from 'react';
 *
 * export function PartPositions({ asset, parts }) {
 *     const [positions, setPositions] = useState<Record<string, HotspotPosition | undefined>>({});
 *     const [selectedId, setSelectedId] = useState<string | null>(null);
 *
 *     return (
 *         <HotspotEditor
 *             asset={asset}
 *             items={parts.map(part => ({ id: part.id, label: part.name }))}
 *             positions={positions}
 *             selectedId={selectedId}
 *             onSelectedIdChange={setSelectedId}
 *             onPositionChange={(id, position) =>
 *                 setPositions(current => ({ ...current, [id]: position ?? undefined }))
 *             }
 *         />
 *     );
 * }
 * ```
 *
 * @docsCategory components
 * @docsPage HotspotEditor
 * @since 4.0.0
 */
export function HotspotEditor({
    asset,
    items,
    positions,
    selectedId,
    onSelectedIdChange,
    onPositionChange,
    className,
}: Readonly<HotspotEditorProps>) {
    const { t } = useLingui();
    const baseId = useId();
    const optionId = (id: string) => `${baseId}-${id}`;
    const selectedPosition = selectedId ? positions[selectedId] : undefined;

    const handleOptionKeyDown = (event: React.KeyboardEvent, id: string) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelectedIdChange(id);
            return;
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
            if (positions[id]) {
                event.preventDefault();
                onPositionChange(id, null);
            }
            return;
        }
        const currentIndex = items.findIndex(item => item.id === id);
        let nextIndex: number;
        switch (event.key) {
            case 'ArrowDown':
                nextIndex = Math.min(items.length - 1, currentIndex + 1);
                break;
            case 'ArrowUp':
                nextIndex = Math.max(0, currentIndex - 1);
                break;
            case 'Home':
                nextIndex = 0;
                break;
            case 'End':
                nextIndex = items.length - 1;
                break;
            default:
                return;
        }
        event.preventDefault();
        const next = items[nextIndex];
        if (next) {
            onSelectedIdChange(next.id);
            document.getElementById(optionId(next.id))?.focus();
        }
    };

    return (
        <div className={cn('flex flex-col gap-4 md:flex-row', className)}>
            <div className="flex flex-col gap-2 md:w-64 md:shrink-0">
                <p className="text-sm text-muted-foreground">
                    <Trans>Select an item, then click the drawing to place its hotspot.</Trans>
                </p>
                <ul
                    role="listbox"
                    aria-label={t`Items`}
                    className="flex flex-col gap-1 rounded-md border p-1"
                >
                    {items.map((item, index) => {
                        const isSelected = item.id === selectedId;
                        const isPlaced = !!positions[item.id];
                        return (
                            <li
                                key={item.id}
                                id={optionId(item.id)}
                                role="option"
                                aria-selected={isSelected}
                                tabIndex={isSelected || (!selectedId && index === 0) ? 0 : -1}
                                onClick={() => onSelectedIdChange(item.id)}
                                onKeyDown={event => handleOptionKeyDown(event, item.id)}
                                className={cn(
                                    'flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                                    isSelected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50',
                                )}
                            >
                                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-medium text-primary-foreground">
                                    {item.marker ?? index + 1}
                                </span>
                                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                                {!isPlaced && (
                                    <span className="text-xs text-muted-foreground">
                                        <Trans>Not placed</Trans>
                                    </span>
                                )}
                            </li>
                        );
                    })}
                </ul>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!selectedPosition}
                    onClick={() => selectedId && onPositionChange(selectedId, null)}
                >
                    <Trash2 />
                    <Trans>Remove hotspot</Trans>
                </Button>
            </div>
            <div className="min-w-0 flex-1">
                <HotspotCanvas
                    items={items}
                    positions={positions}
                    selectedId={selectedId}
                    onSelectedIdChange={onSelectedIdChange}
                    onPositionChange={onPositionChange}
                    className="w-full overflow-hidden rounded-md border"
                >
                    <img
                        src={asset.source ?? asset.preview}
                        alt={asset.name ?? ''}
                        draggable={false}
                        className="block h-auto w-full select-none"
                    />
                </HotspotCanvas>
            </div>
        </div>
    );
}

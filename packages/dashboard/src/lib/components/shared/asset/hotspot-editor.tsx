import { Button } from '@/vdb/components/ui/button.js';
import { cn } from '@/vdb/lib/utils.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Trash2 } from 'lucide-react';
import { useId, useRef } from 'react';

/**
 * @description
 * A position on the drawing, in percent (0 to 100) of the image width (`x`) and height (`y`),
 * measured from the top-left corner.
 *
 * @docsCategory components
 * @docsPage HotspotEditor
 * @since 4.0.0
 */
export interface HotspotPosition {
    x: number;
    y: number;
}

/**
 * @description
 * An item that gets one hotspot on the drawing.
 *
 * @docsCategory components
 * @docsPage HotspotEditor
 * @since 4.0.0
 */
export interface HotspotEditorItem {
    id: string;
    /**
     * @description
     * The text shown in the selection list.
     */
    label: string;
    /**
     * @description
     * The text shown on the hotspot, for example a position number. Defaults to the
     * 1-based index of the item in the `items` list.
     */
    marker?: string;
}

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

const KEYBOARD_STEP = 1;
const KEYBOARD_STEP_LARGE = 10;

function clampPercent(value: number) {
    return Math.round(Math.max(0, Math.min(100, value)) * 100) / 100;
}

/**
 * @description
 * Shows a drawing and lets the user place, move and remove one hotspot for each item of a list,
 * for example the parts shown on a product image or a technical drawing. The component is
 * controlled: it keeps no state, and the parent applies the changes it reports.
 *
 * To place a hotspot, select an item in the list and click the drawing. Drag a hotspot to move it.
 * The arrow keys move a focused hotspot by 1%, or by 10% with Shift. The list supports the
 * arrow keys, Home and End to select an item, and Delete to remove its hotspot.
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
    const drawingRef = useRef<HTMLDivElement>(null);
    const draggingId = useRef<string | null>(null);

    const optionId = (id: string) => `${baseId}-${id}`;
    const selectedPosition = selectedId ? positions[selectedId] : undefined;

    const positionFromPointer = (event: {
        clientX: number;
        clientY: number;
    }): HotspotPosition | undefined => {
        const rect = drawingRef.current?.getBoundingClientRect();
        if (!rect || rect.width === 0 || rect.height === 0) {
            return undefined;
        }
        return {
            x: clampPercent(((event.clientX - rect.left) / rect.width) * 100),
            y: clampPercent(((event.clientY - rect.top) / rect.height) * 100),
        };
    };

    const handleDrawingClick = (event: React.MouseEvent) => {
        if (!selectedId) {
            return;
        }
        const position = positionFromPointer(event);
        if (position) {
            onPositionChange(selectedId, position);
        }
    };

    const handleListKeyDown = (event: React.KeyboardEvent) => {
        if (event.key === 'Delete' || event.key === 'Backspace') {
            if (selectedId && selectedPosition) {
                event.preventDefault();
                onPositionChange(selectedId, null);
            }
            return;
        }
        const currentIndex = items.findIndex(item => item.id === selectedId);
        let nextIndex: number;
        switch (event.key) {
            case 'ArrowDown':
                nextIndex = Math.min(items.length - 1, currentIndex + 1);
                break;
            case 'ArrowUp':
                nextIndex = currentIndex < 0 ? 0 : Math.max(0, currentIndex - 1);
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
        if (items[nextIndex]) {
            onSelectedIdChange(items[nextIndex].id);
        }
    };

    const handleMarkerPointerDown = (event: React.PointerEvent<HTMLButtonElement>, id: string) => {
        if (event.button !== 0) {
            return;
        }
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        draggingId.current = id;
        onSelectedIdChange(id);
    };

    const handleMarkerPointerMove = (event: React.PointerEvent<HTMLButtonElement>, id: string) => {
        if (draggingId.current !== id) {
            return;
        }
        const position = positionFromPointer(event);
        if (position) {
            onPositionChange(id, position);
        }
    };

    const handleMarkerPointerEnd = (event: React.PointerEvent<HTMLButtonElement>) => {
        draggingId.current = null;
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
    };

    const handleMarkerKeyDown = (
        event: React.KeyboardEvent<HTMLButtonElement>,
        id: string,
        position: HotspotPosition,
    ) => {
        const step = event.shiftKey ? KEYBOARD_STEP_LARGE : KEYBOARD_STEP;
        const offsets: Record<string, [number, number]> = {
            ArrowLeft: [-step, 0],
            ArrowRight: [step, 0],
            ArrowUp: [0, -step],
            ArrowDown: [0, step],
        };
        if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            onPositionChange(id, null);
            return;
        }
        const offset = offsets[event.key];
        if (offset) {
            event.preventDefault();
            onPositionChange(id, {
                x: clampPercent(position.x + offset[0]),
                y: clampPercent(position.y + offset[1]),
            });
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
                    tabIndex={0}
                    aria-label={t`Items`}
                    aria-activedescendant={selectedId ? optionId(selectedId) : undefined}
                    onKeyDown={handleListKeyDown}
                    className="flex flex-col gap-1 rounded-md border p-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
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
                                onClick={() => onSelectedIdChange(item.id)}
                                className={cn(
                                    'flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm',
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
                {/* The click handler places a hotspot with the pointer. The list and the hotspots
                    offer the same actions with the keyboard. */}
                <div
                    ref={drawingRef}
                    onClick={handleDrawingClick}
                    className={cn(
                        'relative w-full overflow-hidden rounded-md border',
                        selectedId && 'cursor-crosshair',
                    )}
                >
                    <img
                        src={asset.source ?? asset.preview}
                        alt={asset.name ?? ''}
                        draggable={false}
                        className="block h-auto w-full select-none"
                    />
                    {items.map((item, index) => {
                        const position = positions[item.id];
                        if (!position) {
                            return null;
                        }
                        const isSelected = item.id === selectedId;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                aria-label={t`Hotspot: ${item.label}`}
                                aria-pressed={isSelected}
                                data-hotspot-id={item.id}
                                onClick={event => event.stopPropagation()}
                                onPointerDown={event => handleMarkerPointerDown(event, item.id)}
                                onPointerMove={event => handleMarkerPointerMove(event, item.id)}
                                onPointerUp={handleMarkerPointerEnd}
                                onPointerCancel={handleMarkerPointerEnd}
                                onKeyDown={event => handleMarkerKeyDown(event, item.id, position)}
                                style={{ left: `${position.x}%`, top: `${position.y}%` }}
                                className={cn(
                                    '-translate-x-1/2 -translate-y-1/2 absolute flex size-6 cursor-grab touch-none items-center justify-center rounded-full border-2 border-background bg-primary text-xs font-medium text-primary-foreground shadow-md active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                                    isSelected && 'z-10 ring-2 ring-ring',
                                )}
                            >
                                {item.marker ?? index + 1}
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}

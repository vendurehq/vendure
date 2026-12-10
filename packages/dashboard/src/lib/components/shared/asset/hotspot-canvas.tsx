import { cn } from '@/vdb/lib/utils.js';
import { useLingui } from '@lingui/react/macro';
import { useRef } from 'react';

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
     * The text shown in the selection list, and the accessible name of the hotspot.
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
 * The props for the {@link HotspotCanvas} component.
 *
 * @docsCategory components
 * @docsPage HotspotCanvas
 * @docsWeight 1
 * @since 4.0.0
 */
export interface HotspotCanvasProps {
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
     * The ID of the selected item, or `null` for none. Clicking the canvas places or moves the
     * hotspot of the selected item.
     */
    selectedId: string | null;
    /**
     * @description
     * Called when the user presses a hotspot.
     */
    onSelectedIdChange: (id: string) => void;
    /**
     * @description
     * Called when the user places or moves a hotspot (with the new position) or removes it
     * (with `null`).
     */
    onPositionChange: (id: string, position: HotspotPosition | null) => void;
    /**
     * @description
     * Extra classes for the hotspots, for example to change their size or colour.
     */
    markerClassName?: string;
    className?: string;
    style?: React.CSSProperties;
    /**
     * @description
     * The drawing. The canvas takes the position of the drawing's box as the 0 to 100 range, so
     * the box must have the size of the drawing.
     */
    children: React.ReactNode;
}

const KEYBOARD_STEP = 1;
const KEYBOARD_STEP_LARGE = 10;

function clampPercent(value: number) {
    return Math.round(Math.max(0, Math.min(100, value)) * 100) / 100;
}

/**
 * @description
 * Draws a hotspot for each item on top of a drawing, and reports when the user places, moves or
 * removes one. {@link HotspotEditor} adds a selection list to it. Use the canvas directly when the
 * rest of the editor needs another layout.
 *
 * Click the canvas to place the hotspot of the selected item, and drag a hotspot to move it. With
 * the keyboard, press Enter or Space on the canvas to place an unplaced hotspot in the centre. The
 * arrow keys move a focused hotspot by 1%, or by 10% with Shift, and Delete removes it.
 *
 * @docsCategory components
 * @docsPage HotspotCanvas
 * @since 4.0.0
 */
export function HotspotCanvas({
    items,
    positions,
    selectedId,
    onSelectedIdChange,
    onPositionChange,
    markerClassName,
    className,
    style,
    children,
}: Readonly<HotspotCanvasProps>) {
    const { t } = useLingui();
    const canvasRef = useRef<HTMLDivElement>(null);
    const draggingId = useRef<string | null>(null);

    const positionFromPointer = (event: {
        clientX: number;
        clientY: number;
    }): HotspotPosition | undefined => {
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect || rect.width === 0 || rect.height === 0) {
            return undefined;
        }
        return {
            x: clampPercent(((event.clientX - rect.left) / rect.width) * 100),
            y: clampPercent(((event.clientY - rect.top) / rect.height) * 100),
        };
    };

    const handlePlaceClick = (event: React.MouseEvent) => {
        if (!selectedId) {
            return;
        }
        // A click that the keyboard started (Enter or Space) has no pointer position, and places
        // an unplaced hotspot in the centre. The arrow keys then move it.
        if (event.detail === 0) {
            if (!positions[selectedId]) {
                onPositionChange(selectedId, { x: 50, y: 50 });
            }
            return;
        }
        const position = positionFromPointer(event);
        if (position) {
            onPositionChange(selectedId, position);
        }
    };

    const handleMarkerPointerDown = (event: React.PointerEvent<HTMLButtonElement>, id: string) => {
        if (event.button !== 0) {
            return;
        }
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
        <div ref={canvasRef} style={style} className={cn('relative', className)}>
            {children}
            {/* eslint-disable-next-line raw-button/no-restricted-syntax -- a transparent layer over the image that takes the click to place a hotspot */}
            <button
                type="button"
                aria-label={t`Place hotspot`}
                disabled={!selectedId}
                onClick={handlePlaceClick}
                className="absolute inset-0 size-full cursor-crosshair focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:pointer-events-none"
            />
            {items.map((item, index) => {
                const position = positions[item.id];
                if (!position) {
                    return null;
                }
                const isSelected = item.id === selectedId;
                return (
                    // eslint-disable-next-line raw-button/no-restricted-syntax -- a draggable marker placed by percent over the image
                    <button
                        key={item.id}
                        type="button"
                        aria-label={t`Hotspot: ${item.label}`}
                        aria-pressed={isSelected}
                        data-hotspot-id={item.id}
                        onPointerDown={event => handleMarkerPointerDown(event, item.id)}
                        onPointerMove={event => handleMarkerPointerMove(event, item.id)}
                        onPointerUp={handleMarkerPointerEnd}
                        onPointerCancel={handleMarkerPointerEnd}
                        onKeyDown={event => handleMarkerKeyDown(event, item.id, position)}
                        style={{ left: `${position.x}%`, top: `${position.y}%` }}
                        className={cn(
                            '-translate-x-1/2 -translate-y-1/2 absolute flex size-6 cursor-grab touch-none items-center justify-center rounded-full border-2 border-background bg-primary text-xs font-medium text-primary-foreground shadow-control active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                            isSelected && 'z-10 ring-2 ring-ring',
                            markerClassName,
                        )}
                    >
                        {item.marker ?? index + 1}
                    </button>
                );
            })}
        </div>
    );
}

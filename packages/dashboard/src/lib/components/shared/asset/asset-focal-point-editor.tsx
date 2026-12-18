import { Button } from '@/vdb/components/ui/button.js';
import { cn } from '@/vdb/lib/utils.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Crosshair, X } from 'lucide-react';
import { useState } from 'react';

import { HotspotCanvas, HotspotPosition } from './hotspot-canvas.js';

export interface AssetFocalPointEditorProps {
    settingFocalPoint: boolean;
    focalPoint: Point | undefined;
    width: number;
    height: number;
    onFocalPointChange: (point: Point) => void;
    onCancel: () => void;
    children?: React.ReactNode;
}

export interface Point {
    x: number;
    y: number;
}

const FOCAL_POINT_ID = 'focal-point';
const DEFAULT_FOCAL_POINT: Point = { x: 0.5, y: 0.5 };

// A focal point is stored as a fraction (0 to 1) of the image size, a hotspot as a percentage.
const toHotspot = (point: Point): HotspotPosition => ({ x: point.x * 100, y: point.y * 100 });
const fromHotspot = (position: HotspotPosition): Point => ({
    x: Math.round(position.x * 100) / 10000,
    y: Math.round(position.y * 100) / 10000,
});

// The only hotspot of the canvas. The label is its accessible name, and the marker shows no text.
const focalPointItem = (label: string) => [{ id: FOCAL_POINT_ID, label, marker: '' }];

// border-white is intentional: the focal-point marker sits over arbitrary user
// image content and needs a fixed high-contrast ring, not a theme-relative slot.
// eslint-disable-next-line @vendure-io/design/no-raw-colors
const markerClassName = 'size-8 border-4 border-white bg-brand/20 shadow-overlay cursor-move ring-0';

/**
 * The focal point is the single-hotspot case of the {@link HotspotCanvas}: one marker that the
 * user places or drags, and that the parent confirms or cancels.
 */
export function AssetFocalPointEditor({
    settingFocalPoint,
    focalPoint,
    width,
    height,
    onFocalPointChange,
    onCancel,
    children,
}: AssetFocalPointEditorProps) {
    const { t } = useLingui();
    const [focalPointCurrent, setFocalPointCurrent] = useState<Point>(focalPoint ?? DEFAULT_FOCAL_POINT);

    return (
        <div
            className={cn(
                'relative',
                'flex items-center justify-center',
                settingFocalPoint && 'cursor-crosshair',
            )}
        >
            <HotspotCanvas
                items={focalPointItem(t`Focal Point`)}
                positions={settingFocalPoint ? { [FOCAL_POINT_ID]: toHotspot(focalPointCurrent) } : {}}
                selectedId={settingFocalPoint ? FOCAL_POINT_ID : null}
                onSelectedIdChange={() => {}}
                // Removing is not possible: an asset keeps its focal point until the user sets another.
                onPositionChange={(_id, position) => position && setFocalPointCurrent(fromHotspot(position))}
                markerClassName={markerClassName}
                style={{ width: `${width}px`, height: `${height}px` }}
            >
                {children}
            </HotspotCanvas>

            {settingFocalPoint && (
                <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex gap-2">
                    <Button type="button" variant="secondary" onClick={onCancel}>
                        <X className="mr-2 h-4 w-4" />
                        <Trans>Cancel</Trans>
                    </Button>
                    <Button
                        type="button"
                        data-testid="asset-focal-point-editor-confirm"
                        onClick={() => {
                            onFocalPointChange(focalPointCurrent);
                        }}
                    >
                        <Crosshair className="mr-2 h-4 w-4" />
                        <Trans>Set Focal Point</Trans>
                    </Button>
                </div>
            )}
        </div>
    );
}

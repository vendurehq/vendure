import { Button } from '@/vdb/components/ui/button.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { AssetFragment } from '@/vdb/graphql/fragments.js';
import { cn } from '@/vdb/lib/utils.js';
import {
    closestCenter,
    DndContext,
    DragEndEvent,
    KeyboardSensor,
    type KeyboardSensorOptions,
    PointerSensor,
    type PointerSensorOptions,
    type SensorProps,
    useSensor,
    useSensors,
} from '@dnd-kit/core';
import {
    arrayMove,
    horizontalListSortingStrategy,
    rectSortingStrategy,
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Trans, useLingui } from '@lingui/react/macro';
import { EllipsisIcon, ImageIcon, PaperclipIcon, PlusIcon } from 'lucide-react';
import {
    type ComponentProps,
    type FocusEvent,
    type MouseEvent as ReactMouseEvent,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
    type RefObject,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from 'react';

import { AssetPickerDialog } from './asset/asset-picker-dialog.js';
import { AssetPreviewDialog } from './asset/asset-preview-dialog.js';
import { VendureImage } from './vendure-image.js';

type Asset = AssetFragment;

// dnd-kit has no function to cancel a drag. These sensors put one in a ref while a drag is active.
// The pointer sensor also records the pointer that starts a drag, so that the component can take
// the click that follows its release. The keyboard sensor gets the compact list of this instance,
// whose padding it must scroll in. The activators of dnd-kit's sensors take their own options, so
// these include them.
type CancellableSensorOptions = KeyboardSensorOptions &
    PointerSensorOptions & {
        cancelDragRef: RefObject<(() => void) | null>;
        dragPointerRef: RefObject<number | null>;
        compactListRef: RefObject<HTMLDivElement | null>;
    };

// Starts the listeners of one drag. They all go at once when the drag ends or is cancelled, also
// when the update permission is lost or the component unmounts.
function startDrag({ cancelDragRef }: CancellableSensorOptions, onCancel: () => void) {
    const listeners = new AbortController();
    const { signal } = listeners;
    const finish = (callback: () => void) => {
        if (!signal.aborted) {
            listeners.abort();
            cancelDragRef.current = null;
            callback();
        }
    };
    const cancel = () => finish(onCancel);
    cancelDragRef.current = cancel;
    window.addEventListener('resize', cancel, { signal });
    window.addEventListener('visibilitychange', cancel, { signal });
    return { signal, finish, cancel };
}

// dnd-kit's PointerSensor keeps its listeners until the pointer is released, and until then stops
// every click and text selection on the page. This one follows the pointer that started the drag.
// The click of that pointer's release is taken by the component, not here (see pointerClickHandlers).
class CancellablePointerSensor {
    static readonly activators = PointerSensor.activators;
    autoScrollEnabled = true;

    constructor({ event, options, onStart, onMove, onEnd, onCancel }: SensorProps<CancellableSensorOptions>) {
        const { pointerId, clientX, clientY } = event as PointerEvent;
        const { signal, finish, cancel } = startDrag(options, onCancel);
        options.dragPointerRef.current = pointerId;
        const isSamePointer = (pointer: PointerEvent) => pointer.pointerId === pointerId;
        const clearSelection = () => document.getSelection()?.removeAllRanges();

        document.addEventListener(
            'pointermove',
            pointer => {
                if (isSamePointer(pointer)) {
                    pointer.preventDefault();
                    onMove({ x: pointer.clientX, y: pointer.clientY });
                }
            },
            { signal, passive: false },
        );
        document.addEventListener('pointerup', pointer => isSamePointer(pointer) && finish(onEnd), {
            signal,
        });
        document.addEventListener('pointercancel', pointer => isSamePointer(pointer) && cancel(), {
            signal,
        });
        document.addEventListener('keydown', key => key.key === 'Escape' && cancel(), { signal });
        document.addEventListener('selectionchange', clearSelection, { signal });
        for (const type of ['dragstart', 'contextmenu']) {
            window.addEventListener(type, browserEvent => browserEvent.preventDefault(), { signal });
        }
        clearSelection();
        onStart({ x: clientX, y: clientY });
    }
}

// The part of a scroll area that a tile must reach. In the compact list of this instance that is the
// part inside the padding, which holds the focus rings of the first and last rows, so a tile that
// the keys move there scrolls in with it.
function scrollBounds(area: Element, compactList: Element | null) {
    if (area === document.scrollingElement) {
        return new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    }
    const rect = area.getBoundingClientRect();
    if (area !== compactList) {
        return rect;
    }
    const { paddingTop, paddingBottom } = getComputedStyle(area);
    const top = rect.top + Number.parseFloat(paddingTop);
    return new DOMRect(rect.left, top, rect.width, rect.bottom - Number.parseFloat(paddingBottom) - top);
}

// dnd-kit's KeyboardSensor holds its document listener until a key ends the drag, so after a cancel
// it would take the next key. This one removes all its listeners at once.
class CancellableKeyboardSensor {
    static readonly activators = KeyboardSensor.activators;
    autoScrollEnabled = false;

    constructor({
        active,
        activeNode,
        context,
        event: pickUpEvent,
        options,
        onStart,
        onMove,
        onEnd,
        onCancel,
    }: SensorProps<CancellableSensorOptions>) {
        const { signal, finish } = startDrag(options, onCancel);
        let start: { x: number; y: number } | undefined;

        const handleKeyDown = (event: KeyboardEvent) => {
            // The key that picks the asset up still has to reach the document.
            if (event === pickUpEvent) {
                return;
            }
            if (['Space', 'Enter', 'Tab', 'Escape'].includes(event.code)) {
                event.preventDefault();
                finish(event.code === 'Escape' ? onCancel : onEnd);
                return;
            }
            const { collisionRect, scrollableAncestors } = context.current;
            const current = { x: collisionRect?.left ?? 0, y: collisionRect?.top ?? 0 };
            start ??= current;
            const target = sortableKeyboardCoordinates(event, {
                active,
                context: context.current,
                currentCoordinates: current,
            });
            if (!target) {
                return;
            }
            event.preventDefault();
            // Scroll each scroll area that the target is outside of, from the list out to the page.
            // The target moves by the distance scrolled, and so does the asset.
            const position = { ...target };
            const scrolled = { x: 0, y: 0 };
            for (const area of scrollableAncestors) {
                const view = scrollBounds(area, options.compactListRef.current);
                const overflow = (from: number, size: number, min: number, max: number) =>
                    Math.min(from - min, 0) || Math.max(from + size - max, 0);
                const { scrollLeft, scrollTop } = area;
                area.scrollBy({
                    left: overflow(position.x, collisionRect?.width ?? 0, view.left, view.right),
                    top: overflow(position.y, collisionRect?.height ?? 0, view.top, view.bottom),
                    behavior: 'instant',
                });
                position.x -= area.scrollLeft - scrollLeft;
                position.y -= area.scrollTop - scrollTop;
                scrolled.x += area.scrollLeft - scrollLeft;
                scrolled.y += area.scrollTop - scrollTop;
            }
            onMove({ x: target.x - start.x - scrolled.x, y: target.y - start.y - scrolled.y });
        };

        activeNode.node.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        onStart({ x: 0, y: 0 });
        document.addEventListener('keydown', handleKeyDown, { signal });
    }
}

export interface EntityAssetValue {
    assetIds?: string[] | null;
    featuredAssetId?: string | null;
}

interface EntityAssetsProps {
    assets?: Asset[];
    featuredAsset?: Asset | null;
    compact?: boolean;
    updatePermissions?: boolean;
    multiSelect?: boolean;
    value?: EntityAssetValue;
    onBlur?: () => void;
    onChange?: (change: EntityAssetValue) => void;
}

// The featured image, as a button that opens its preview
function FeaturedImageButton({
    asset,
    className,
    imageClassName,
    ...props
}: Omit<ComponentProps<typeof Button>, 'className'> & {
    asset: Asset;
    className: string;
    imageClassName: string;
}) {
    const { t } = useLingui();
    return (
        <Button
            variant="link"
            // eslint-disable-next-line vendure/button-repaint-syntax -- OSS-1775: the design system has no pressable image tile
            className={cn('p-0 active:scale-none', className)}
            aria-label={t`Preview of ${asset.name}`}
            // Focus can arrive here while a key is still held down. Only a new press opens the preview.
            onKeyDown={event => {
                if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                }
            }}
            {...props}
        >
            <VendureImage asset={asset} mode="crop" preset="small" className={imageClassName} />
        </Button>
    );
}

// FeaturedAsset component
interface FeaturedAssetProps {
    featuredAsset?: Asset | null;
    compact?: boolean;
    updatePermissions: boolean;
    onSelectAssets: () => void;
    onPreviewAsset: (asset: Asset) => void;
    previewButtonRef: RefObject<HTMLButtonElement | null>;
}

function FeaturedAsset({
    featuredAsset,
    compact = false,
    updatePermissions,
    onSelectAssets,
    onPreviewAsset,
    previewButtonRef,
}: FeaturedAssetProps) {
    const { t } = useLingui();
    const placeholder = updatePermissions ? (
        <Button variant="ghost" size="icon-lg" aria-label={t`Add asset`} onClick={onSelectAssets}>
            <ImageIcon className="size-10 text-muted-foreground" />
        </Button>
    ) : (
        <div className="flex flex-col items-center justify-center text-muted-foreground">
            <ImageIcon className={compact ? 'h-10 w-10' : 'h-16 w-16'} />
            {!compact && (
                <div className="mt-2">
                    <Trans>No featured asset</Trans>
                </div>
            )}
        </div>
    );
    return (
        <div
            data-testid="entity-assets-featured"
            className={`flex items-center justify-center ${compact ? 'h-40' : 'h-64'} border border-dashed rounded-md`}
        >
            {featuredAsset ? (
                <FeaturedImageButton
                    ref={previewButtonRef}
                    asset={featuredAsset}
                    onClick={() => onPreviewAsset(featuredAsset)}
                    className="h-full max-w-full rounded-sm border-0"
                    imageClassName="max-w-full max-h-full object-contain"
                />
            ) : (
                placeholder
            )}
        </div>
    );
}

// Sortable asset item component
function SortableAsset({
    asset,
    compact,
    isFeatured,
    updatePermissions,
    onPreview,
    onSetAsFeatured,
    onRemove,
}: {
    asset: Asset;
    compact: boolean;
    isFeatured: boolean;
    updatePermissions: boolean;
    onPreview: (asset: Asset) => void;
    onSetAsFeatured: (asset: Asset) => void;
    onRemove: (asset: Asset) => void;
}) {
    const { t } = useLingui();
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: asset.id,
        disabled: !updatePermissions,
    });
    // True until the menu has closed, so the trigger stays visible until focus returns to it.
    const [isMenuVisible, setIsMenuVisible] = useState(false);

    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
    };

    return (
        // Above the next thumbnail, which would cover part of the focus ring of the menu trigger.
        <div ref={setNodeRef} style={style} className="relative group has-focus-visible:z-1">
            {/* Draggable Image Area. The attributes make it the tab stop, so they stay with the
                listeners: a key press does not reach the listeners from a parent element.
                Without update permission this is a plain image, named by its alt text. */}
            <div
                {...(updatePermissions && {
                    ...attributes,
                    ...listeners,
                    'aria-label': t`Reorder ${asset.name}`,
                })}
                className={`
                    flex items-center justify-center
                    ${compact ? 'w-12 h-12' : 'w-16 h-16'}
                    border rounded-md overflow-hidden bg-muted
                    ${isFeatured ? 'border-primary ring-1 ring-primary/30' : 'border-border'}
                    ${updatePermissions ? 'cursor-grab hover:border-muted-foreground' : ''}
                    ${isDragging ? 'opacity-50 cursor-grabbing' : ''}
                `}
            >
                {/* A fixed size: an image that fails to load would otherwise grow to fit its alt text. */}
                <VendureImage
                    asset={asset}
                    mode="crop"
                    preset="tiny"
                    className={compact ? undefined : 'size-full object-cover'}
                />
            </div>

            {/* Menu Trigger. It lies on a photo, so it takes the variant with an opaque fill. */}
            {updatePermissions && (
                <div
                    className={cn(
                        'absolute -top-2 -right-2 opacity-0 group-hover:opacity-100 has-focus-visible:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity has-focus-visible:transition-none',
                        isMenuVisible && 'opacity-100',
                    )}
                >
                    <DropdownMenu
                        onOpenChange={open => open && setIsMenuVisible(true)}
                        onOpenChangeComplete={open => !open && setIsMenuVisible(false)}
                    >
                        <DropdownMenuTrigger
                            render={
                                <Button
                                    variant="outline"
                                    size="icon-xs"
                                    data-hit-area="visual"
                                    // The focus ring sits inside the button, as in Tabs, on its
                                    // opaque fill. So the photo below cannot lower its contrast.
                                    className="rounded-full focus-visible:-outline-offset-2"
                                    aria-label={t`Actions for ${asset.name}`}
                                />
                            }
                        >
                            <EllipsisIcon className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                            <DropdownMenuItem onClick={() => onPreview(asset)}>
                                <Trans>Preview</Trans>
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={isFeatured} onClick={() => onSetAsFeatured(asset)}>
                                <Trans>Set as featured asset</Trans>
                            </DropdownMenuItem>
                            <DropdownMenuItem className="text-destructive" onClick={() => onRemove(asset)}>
                                <Trans>Remove asset</Trans>
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            )}
        </div>
    );
}

export function EntityAssets({
    assets: initialAssets = [],
    featuredAsset: initialFeaturedAsset,
    compact = false,
    updatePermissions = true,
    multiSelect = true,
    onChange,
}: EntityAssetsProps) {
    const previewButtonRef = useRef<HTMLButtonElement>(null);
    const focusedControlRef = useRef<HTMLElement | null>(null);
    const [assets, setAssets] = useState<Asset[]>([...initialAssets]);
    const [featuredAsset, setFeaturedAsset] = useState<Asset | undefined | null>(initialFeaturedAsset);
    const [isPickerOpen, setIsPickerOpen] = useState(false);
    const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
    const [addAssetElement, setAddAssetElement] = useState<HTMLButtonElement | null>(null);
    const [shouldFocusAddAsset, setShouldFocusAddAsset] = useState(false);

    // A field that becomes read-only closes the picker, and it stays closed when editing is allowed again.
    if (isPickerOpen && !updatePermissions) {
        setIsPickerOpen(false);
    }

    // A pick replaces the compact empty slot with the image, so the picker cannot return focus to it.
    useEffect(() => {
        if (shouldFocusAddAsset) {
            setShouldFocusAddAsset(false);
            if (document.activeElement === document.body) {
                addAssetElement?.focus();
            }
        }
    }, [shouldFocusAddAsset, addAssetElement]);

    // Setup sensors for drag and drop
    // True from the loss of the update permission to the next drag. A drop can arrive after the
    // permission is back, so the current permission is not enough to accept it.
    const isDragRevokedRef = useRef(false);

    const cancelDragRef = useRef<(() => void) | null>(null);
    // The pointer of the last pointer drag, until its release click arrives or a new press starts.
    const dragPointerRef = useRef<number | null>(null);
    const compactListRef = useRef<HTMLDivElement>(null);
    const sensorOptions = useMemo<CancellableSensorOptions>(
        () => ({ cancelDragRef, dragPointerRef, compactListRef }),
        [],
    );
    const sensors = useSensors(
        useSensor(CancellablePointerSensor, sensorOptions),
        useSensor(CancellableKeyboardSensor, sensorOptions),
    );

    // Update internal state when props change
    useEffect(() => {
        if (initialAssets.length) {
            setAssets([...initialAssets]);
        }
    }, [initialAssets]);

    useEffect(() => {
        setFeaturedAsset(initialFeaturedAsset);
    }, [initialFeaturedAsset]);

    useLayoutEffect(() => {
        if (updatePermissions) {
            return;
        }
        isDragRevokedRef.current = true;
        cancelDragRef.current?.();
        // The release of a revoked drag is an ordinary click, as it is with dnd-kit's own sensor.
        dragPointerRef.current = null;

        // The focused control is removed, or is now a plain image. Keep the keyboard user here,
        // unless focus is already somewhere else.
        const control = focusedControlRef.current;
        const isControlLost = control && (!control.isConnected || control.tabIndex < 0);
        if (isControlLost && [document.body, control].includes(document.activeElement as HTMLElement)) {
            previewButtonRef.current?.focus();
        }
    }, [updatePermissions]);

    // dnd-kit leaves the listeners of a drag in place when its context unmounts.
    useLayoutEffect(() => () => cancelDragRef.current?.(), []);

    // React does not call onBlur for an element that it removes, so the ref still has that element
    // in the effect above. The dialogs are outside the elements with these handlers.
    const focusHandlers = {
        onFocus: (event: FocusEvent<HTMLElement>) => {
            focusedControlRef.current = event.target;
        },
        onBlur: () => {
            focusedControlRef.current = null;
        },
    };

    // The browser fires a click after the release of a pointer drag, also after Escape cancelled it.
    // It must not reach the controls under the pointer or the page, so the component takes it. Only a
    // click from the pointer of the drag counts: keyboard and assistive clicks have another pointer
    // id. A click needs a press inside the component, so a new press of that pointer clears what an
    // earlier drag left, for example when its release gave no click here.
    const pointerClickHandlers = {
        onPointerDownCapture: (event: ReactPointerEvent<HTMLElement>) => {
            if (event.pointerId === dragPointerRef.current) {
                dragPointerRef.current = null;
            }
        },
        onClickCapture: (event: ReactMouseEvent<HTMLElement>) => {
            const { pointerId } = event.nativeEvent as PointerEvent;
            if (dragPointerRef.current !== null && pointerId === dragPointerRef.current) {
                dragPointerRef.current = null;
                event.stopPropagation();
            }
        },
    };

    const handleDragStart = useCallback(() => {
        isDragRevokedRef.current = false;
    }, []);

    const emitChange = useCallback(
        (newAssets: Asset[], newFeaturedAsset: Asset | undefined | null) => {
            onChange?.({
                assetIds: newAssets.map(a => a.id),
                featuredAssetId: newFeaturedAsset?.id ?? undefined,
            });
        },
        [onChange],
    );

    const handleSelectAssets = useCallback(() => {
        setIsPickerOpen(true);
    }, []);

    const handleAssetsPicked = useCallback(
        (selectedAssets: Asset[]) => {
            if (selectedAssets.length) {
                // Remove duplicates
                const uniqueAssets = multiSelect
                    ? [...new Map([...assets, ...selectedAssets].map(item => [item.id, item])).values()]
                    : selectedAssets;

                const newFeaturedAsset = !featuredAsset || !multiSelect ? selectedAssets[0] : featuredAsset;

                setAssets(uniqueAssets);
                setFeaturedAsset(newFeaturedAsset);
                setShouldFocusAddAsset(compact && !featuredAsset);
                emitChange(uniqueAssets, newFeaturedAsset);
            }
            setIsPickerOpen(false);
        },
        [assets, compact, featuredAsset, multiSelect, emitChange],
    );

    const handleSetAsFeatured = useCallback(
        (asset: Asset) => {
            setFeaturedAsset(asset);
            emitChange(assets, asset);
        },
        [assets, emitChange],
    );

    const handleRemoveAsset = useCallback(
        (asset: Asset) => {
            const newAssets = assets.filter(a => a.id !== asset.id);
            let newFeaturedAsset = featuredAsset;

            if (featuredAsset && featuredAsset.id === asset.id) {
                newFeaturedAsset = newAssets.length > 0 ? newAssets[0] : undefined;
            }

            setAssets(newAssets);
            setFeaturedAsset(newFeaturedAsset);
            emitChange(newAssets, newFeaturedAsset);
        },
        [assets, featuredAsset, emitChange],
    );

    const handleDragEnd = useCallback(
        (event: DragEndEvent) => {
            if (isDragRevokedRef.current) {
                return;
            }
            const { active, over } = event;
            const oldIndex = assets.findIndex(item => item.id === active.id);
            const newIndex = assets.findIndex(item => item.id === over?.id);

            if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) {
                return;
            }
            const newAssets = arrayMove(assets, oldIndex, newIndex);
            setAssets(newAssets);
            emitChange(newAssets, featuredAsset);
        },
        [assets, featuredAsset, emitChange],
    );

    const isFeatured = useCallback(
        (asset: Asset) => {
            return !!featuredAsset && featuredAsset.id === asset.id;
        },
        [featuredAsset],
    );
    // An element, not a component defined here: a new component on each render would remount the
    // button, and the asset picker could not return focus to it when it closes.
    const empty = assets.length === 0;
    // An element, not a component defined here: a new component on each render would remount the
    // button, and the asset picker could not return focus to it when it closes. For the same reason
    // the empty tile and the small tile are one button that changes size.
    const addAssetButton =
        updatePermissions &&
        (compact ? (
            <Button
                ref={setAddAssetElement}
                variant="outline"
                size="sm"
                className="w-full"
                onClick={handleSelectAssets}
            >
                <PaperclipIcon className="mr-2 h-4 w-4" />
                <Trans>Add asset</Trans>
            </Button>
        ) : (
            <Button
                variant="outline"
                // eslint-disable-next-line vendure/button-repaint-syntax -- OSS-1775: the Button sizes have no square tile size
                className={empty ? 'size-34 flex-col gap-2' : 'size-16'}
                onClick={handleSelectAssets}
            >
                <PlusIcon />
                <span className={empty ? undefined : 'sr-only'}>
                    <Trans>Add asset</Trans>
                </span>
            </Button>
        ));

    // From 6 assets the block takes the full width of the card, and the thumbnails wrap.
    // Below that, they wrap beside the featured asset in rows of up to three. The `max-w-52` cap
    // (208px) sets the three: three `w-16` (64px) thumbnails and two `gap-2` (8px) gaps.
    const many = assets.length >= 6;

    return (
        <>
            {compact ? (
                <div className="flex flex-col gap-3" {...focusHandlers} {...pointerClickHandlers}>
                    <FeaturedAsset
                        featuredAsset={featuredAsset}
                        compact={compact}
                        updatePermissions={updatePermissions}
                        onSelectAssets={handleSelectAssets}
                        onPreviewAsset={setPreviewAsset}
                        previewButtonRef={previewButtonRef}
                    />
                    <AssetList
                        assets={assets}
                        compact={compact}
                        sensors={sensors}
                        listRef={compactListRef}
                        updatePermissions={updatePermissions}
                        isFeatured={isFeatured}
                        onPreview={setPreviewAsset}
                        onSetAsFeatured={handleSetAsFeatured}
                        onRemove={handleRemoveAsset}
                        onDragStart={handleDragStart}
                        onDragEnd={handleDragEnd}
                    />
                    {addAssetButton}
                </div>
            ) : (
                <div
                    data-asset-count={many ? 'many' : 'few'}
                    className="flex items-start gap-2"
                    {...focusHandlers}
                    {...pointerClickHandlers}
                >
                    {featuredAsset && (
                        // Two thumbnail rows and the gap between them.
                        <FeaturedImageButton
                            ref={previewButtonRef}
                            data-testid="entity-assets-featured"
                            asset={featuredAsset}
                            onClick={() => setPreviewAsset(featuredAsset)}
                            className="size-34 cursor-zoom-in overflow-hidden rounded-md border-border bg-muted bg-clip-border"
                            imageClassName="size-full object-cover"
                        />
                    )}
                    <AssetList
                        assets={assets}
                        compact={compact}
                        wrap={many}
                        sensors={sensors}
                        updatePermissions={updatePermissions}
                        isFeatured={isFeatured}
                        onPreview={setPreviewAsset}
                        onSetAsFeatured={handleSetAsFeatured}
                        onRemove={handleRemoveAsset}
                        onDragStart={handleDragStart}
                        onDragEnd={handleDragEnd}
                        trailing={addAssetButton}
                    />
                    {empty && !updatePermissions && (
                        // The height of the block with assets, so the page does not move when it loads.
                        <p className="flex h-34 items-center text-muted-foreground text-sm">
                            <Trans>No assets</Trans>
                        </p>
                    )}
                </div>
            )}

            {/* Dialogs - moved outside conditional rendering */}
            {isPickerOpen && (
                <AssetPickerDialog
                    multiSelect={multiSelect}
                    onSelect={handleAssetsPicked}
                    onClose={() => setIsPickerOpen(false)}
                    open={isPickerOpen}
                />
            )}

            {previewAsset && (
                <AssetPreviewDialog
                    asset={previewAsset}
                    assets={assets}
                    onOpenChange={() => setPreviewAsset(null)}
                    open={!!previewAsset}
                    onAssetUpdated={updated => {
                        // Sync local state so a re-opened preview or cropped thumbnail
                        // reflects the new value without waiting for a parent refetch.
                        setAssets(prev =>
                            prev.map(a =>
                                a.id === updated.id ? { ...a, focalPoint: updated.focalPoint } : a,
                            ),
                        );
                        setFeaturedAsset(prev =>
                            prev && prev.id === updated.id
                                ? { ...prev, focalPoint: updated.focalPoint }
                                : prev,
                        );
                        setPreviewAsset(prev =>
                            prev && prev.id === updated.id
                                ? { ...prev, focalPoint: updated.focalPoint }
                                : prev,
                        );
                    }}
                />
            )}
        </>
    );
}

// AssetList component
interface AssetListProps {
    assets: Asset[];
    compact: boolean;
    wrap?: boolean;
    trailing?: ReactNode;
    sensors: ReturnType<typeof useSensors>;
    listRef?: RefObject<HTMLDivElement | null>;
    updatePermissions: boolean;
    isFeatured: (asset: Asset) => boolean;
    onPreview: (asset: Asset) => void;
    onSetAsFeatured: (asset: Asset) => void;
    onRemove: (asset: Asset) => void;
    onDragStart: () => void;
    onDragEnd: (event: DragEndEvent) => void;
}

function AssetList({
    assets,
    compact,
    wrap,
    trailing,
    sensors,
    listRef,
    updatePermissions,
    isFeatured,
    onPreview,
    onSetAsFeatured,
    onRemove,
    onDragStart,
    onDragEnd,
}: AssetListProps) {
    const items = assets.map(asset => (
        <SortableAsset
            key={asset.id}
            asset={asset}
            compact={compact}
            isFeatured={isFeatured(asset)}
            updatePermissions={updatePermissions}
            onPreview={onPreview}
            onSetAsFeatured={onSetAsFeatured}
            onRemove={onRemove}
        />
    ));
    return (
        <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
        >
            <SortableContext
                items={assets.map(asset => asset.id)}
                strategy={compact ? horizontalListSortingStrategy : rectSortingStrategy}
            >
                {compact ? (
                    // The padding keeps the focus ring of the menu trigger inside the scroll area.
                    // The negative margin takes it back, so the thumbnails line up with the block.
                    <div ref={listRef} className="-m-2 max-h-36 overflow-auto p-3">
                        <div className="flex flex-wrap gap-2">{items}</div>
                    </div>
                ) : (
                    <div
                        className={
                            wrap
                                ? 'flex min-w-0 flex-1 flex-wrap gap-2'
                                : 'flex min-w-0 max-w-52 flex-wrap gap-2'
                        }
                    >
                        {items}
                        {trailing}
                    </div>
                )}
            </SortableContext>
        </DndContext>
    );
}
